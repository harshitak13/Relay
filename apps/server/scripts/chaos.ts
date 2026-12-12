// THE demo: kill the server that owns an event while 50 people are editing it, and prove that
// not one edit was lost or applied twice.
//
//   npm run chaos              3 server processes on this machine (only needs Postgres + Redis)
//   npm run chaos -- --docker  against the full setup from `npm run scale:up`, through Nginx
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { Redis } from "ioredis";
import pg from "pg";
import { emptyState, MemoryStorage, replay, type Op, type SyncClient } from "@relay/shared";
import { Bot, createClubWithEvent, createTask, updateTask } from "./bot";

const BOTS = Number(process.env.BOTS ?? 50);
const EDIT_FOR_MS = 20_000;
const KILL_AT_MS = 5_000;
const RESTART_AT_MS = 13_000;

const docker = process.argv.includes("--docker");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const compose = (...args: string[]) =>
  execFileSync("docker", ["compose", "--profile", "scale", ...args], {
    cwd: new URL("../../..", import.meta.url),
    stdio: "pipe",
  });

const databaseUrl = new URL(process.env.DATABASE_URL!);
const prefix = docker ? "relay-scale" : "relay-chaos";
if (!docker) {
  const admin = new pg.Client({ connectionString: databaseUrl.href });
  await admin.connect();
  await admin.query("DROP DATABASE IF EXISTS relay_chaos WITH (FORCE)");
  await admin.query("CREATE DATABASE relay_chaos");
  await admin.end();
}
databaseUrl.pathname = docker ? "/relay_scale" : "/relay_chaos";

// ---- the cluster ------------------------------------------------------------------------
const names = ["server1", "server2", "server3"];
const processes = new Map<string, ChildProcess>();
const portOf = (name: string) => 4101 + names.indexOf(name);

function startNode(name: string): void {
  if (docker) return void compose("start", name);
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl.href,
      REDIS_PREFIX: prefix,
      SERVER_PORT: String(portOf(name)),
      NODE_NAME: name,
      ANTHROPIC_API_KEY: "",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  processes.set(name, child);
}
/** SIGKILL: no goodbye, no cleanup. Like pulling the plug. */
function killNode(name: string): void {
  if (docker) compose("kill", name);
  else processes.get(name)!.kill("SIGKILL");
}
async function healthy(url: string): Promise<boolean> {
  return fetch(`${url}/health`, { signal: AbortSignal.timeout(1_000) }).then(
    (r) => r.ok,
    () => false,
  );
}

/** Bot i starts on server i % 3. If that one is down it tries the next, like Nginx would. */
const down = new Set<string>();
const urlFor = (i: number) => () => {
  if (docker) return "http://127.0.0.1:8080/api";
  const up = names.filter((n) => !down.has(n));
  return `http://127.0.0.1:${portOf(up[i % up.length]!)}`;
};

/** Remembers every edit that was ever made, so we can look for each one in the log. */
class RecordingStorage extends MemoryStorage {
  readonly made: string[] = [];
  override async addPending(op: Op) {
    this.made.push(op.opId);
    await super.addPending(op);
  }
}

let failed = false;
const check = (ok: boolean, what: string) => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) failed = true;
};

const redis = new Redis(process.env.REDIS_URL!);
const database = new pg.Pool({ connectionString: databaseUrl.href });
const clients: SyncClient[] = [];
try {
  if (!docker) names.forEach(startNode);
  for (const url of docker ? [urlFor(0)()] : names.map((n) => `http://127.0.0.1:${portOf(n)}`)) {
    for (let i = 0; !(await healthy(url)); i++) {
      if (i > 60) throw new Error(`${url} did not start`);
      await sleep(500);
    }
  }
  console.log(`3 servers are up${docker ? " behind Nginx" : ""}. Signing up ${BOTS} bots...`);

  const bots: Bot[] = [];
  while (bots.length < BOTS) {
    const batch = Array.from({ length: Math.min(6, BOTS - bots.length) }, (_, i) => {
      const n = bots.length + i;
      return Bot.signUp(`Bot${n}`, urlFor(n));
    });
    bots.push(...(await Promise.all(batch)));
  }
  const { club, eventId, design } = await createClubWithEvent(bots[0]!);
  for (const bot of bots.slice(1)) {
    await bot.api("POST", `/invites/${club.inviteToken}`);
    await bots[0]!.api("PUT", `/clubs/${club.id}/domains/${design}/members/${bot.user.id}`, {
      isLead: false,
    });
  }

  const storages = bots.map(() => new RecordingStorage());
  const rejected: string[] = [];
  for (const [i, bot] of bots.entries()) {
    clients.push(
      await bot.open(eventId, {
        storage: storages[i],
        onRejected: (reason) => rejected.push(reason),
      }),
    );
  }
  while (clients.some((c) => c.status !== "online")) await sleep(50);

  console.log(`Everyone is online. Editing for ${EDIT_FOR_MS / 1000}s...`);
  const taskIds = bots.map(() => crypto.randomUUID());
  clients.forEach((c, i) => c.dispatch(createTask(design, `Task of bot ${i}`, taskIds[i])));
  const start = performance.now();
  const elapsed = () => performance.now() - start;

  // How long is the event read-only during failover? Watch the log's end from the outside.
  let lastSeq = 0;
  let lastProgress = performance.now();
  let longestPause = 0;
  const monitor = setInterval(() => {
    const seq = Math.max(...clients.map((c) => c.confirmedSeq));
    if (seq > lastSeq) {
      longestPause = Math.max(longestPause, performance.now() - lastProgress);
      lastProgress = performance.now();
      lastSeq = seq;
    }
  }, 20);

  let killed: string | null = null;
  const chaos = (async () => {
    await sleep(KILL_AT_MS);
    const owner = await redis.get(`${prefix}:lease:${eventId}`);
    killed = owner!.split("-")[0]!;
    console.log(`  ${(elapsed() / 1000).toFixed(1)}s  KILLING ${owner}, the owner of this event`);
    killNode(killed);
    down.add(killed);
    while (elapsed() < RESTART_AT_MS) await sleep(50);
    console.log(
      `  ${(elapsed() / 1000).toFixed(1)}s  new owner: ${await redis.get(`${prefix}:lease:${eventId}`)}; starting ${killed} again`,
    );
    startNode(killed);
    if (!docker) while (!(await healthy(`http://127.0.0.1:${portOf(killed)}`))) await sleep(200);
    down.delete(killed);
  })();

  await Promise.all([
    chaos,
    ...clients.map(async (client, i) => {
      for (let n = 0; elapsed() < EDIT_FOR_MS; n++) {
        // Half the edits hit the bot's own task, half hit someone else's (real conflicts).
        const target = taskIds[n % 2 ? i : Math.floor(Math.random() * BOTS)]!;
        client.dispatch(updateTask(target, { title: `Bot ${i}, edit ${n}` }));
        await sleep(200 + Math.random() * 200);
      }
    }),
  ]);

  console.log("Editing stopped. Waiting for every queue to empty...");
  const deadline = performance.now() + 60_000;
  const made = storages.flatMap((s) => s.made);
  while (
    performance.now() < deadline &&
    (clients.some((c) => c.pendingCount > 0) ||
      new Set(clients.map((c) => c.confirmedSeq)).size > 1)
  ) {
    await sleep(100);
  }
  clearInterval(monitor);

  // ---- the verdict ------------------------------------------------------------------------
  const { rows } = await database.query<{
    seq: string;
    op_id: string;
    type: string;
    payload: object;
    hlc: string;
    actor_id: string;
    event_id: string;
  }>("SELECT * FROM operations WHERE event_id = $1 ORDER BY seq", [eventId]);
  const stored = new Map<string, number>();
  for (const r of rows) stored.set(r.op_id, (stored.get(r.op_id) ?? 0) + 1);
  const lost = made.filter((id) => !stored.has(id));
  const fromLog = replay(
    emptyState(),
    rows.map(
      (r) =>
        ({
          opId: r.op_id,
          eventId: r.event_id,
          actorId: r.actor_id,
          type: r.type,
          payload: r.payload,
          hlc: r.hlc,
          seq: Number(r.seq),
        }) as Op & { seq: number },
    ),
  );

  console.log(`\n${made.length} edits by ${BOTS} bots, ${rows.length} in the log`);
  check(lost.length === 0 && rejected.length === 0, `no edit was lost (${lost.length} missing)`);
  check(
    rows.length === made.length && stored.size === rows.length,
    "no edit was stored twice, and nothing unexpected is in the log",
  );
  check(
    rows.every((r, i) => Number(r.seq) === i + 1),
    "the order has no gaps",
  );
  check(
    clients.every((c) => isDeepStrictEqual(c.view, fromLog)),
    `all ${BOTS} bots see exactly what the log says`,
  );
  check(killed !== null, "a server really was killed");
  console.log(`  Longest pause for writes: ${(longestPause / 1000).toFixed(1)}s\n`);
} finally {
  clients.forEach((c) => c.stop());
  processes.forEach((p) => p.kill("SIGKILL"));
  redis.disconnect();
  await database.end();
}
console.log(failed ? "CHAOS TEST FAILED" : "CHAOS TEST PASSED");
process.exit(failed ? 1 : 0);
