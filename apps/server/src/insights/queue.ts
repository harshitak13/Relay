// Background jobs (BullMQ, stored in Redis). An AI call takes seconds and can fail; doing it
// inside a web request would make someone wait and lose the work if the server restarts.
// A job survives restarts, is retried, and can be picked up by ANY server.
import { Queue, Worker } from "bullmq";
import { config } from "../config";
import { writeCatchUp } from "./catchup";
import { writePlaybook } from "./playbook";

type JobName = "catchup" | "playbook";

let queue: Queue | undefined;
let worker: Worker | undefined;

function options() {
  const url = new URL(config().redisUrl);
  return {
    prefix: `${config().redisPrefix}:jobs`,
    connection: {
      host: url.hostname,
      port: Number(url.port || 6379),
      username: url.username || undefined,
      password: decodeURIComponent(url.password) || undefined,
      db: Number(url.pathname.slice(1) || 0),
      tls: url.protocol === "rediss:" ? {} : undefined,
      maxRetriesPerRequest: null, // BullMQ requires this: workers wait for Redis, not give up
    },
  };
}

export function startJobs(): void {
  queue = new Queue("insights", options());
  queue.on("error", (err) => console.error("Job queue:", err.message));
  worker = new Worker(
    "insights",
    async (job) => {
      const { id } = job.data as { id: string };
      if ((job.name as JobName) === "catchup") await writeCatchUp(id);
      else await writePlaybook(id);
    },
    { ...options(), concurrency: 4 },
  );
  worker.on("failed", (job, err) => console.error(`Job ${job?.name} failed:`, err.message));
  worker.on("error", (err) => console.error("Job worker:", err.message));
}

/** The job id makes this idempotent: asking twice for the same thing queues it once. */
export async function enqueue(name: JobName, id: string): Promise<void> {
  await queue?.add(
    name,
    { id },
    {
      jobId: `${name}-${id}`,
      attempts: 5,
      backoff: { type: "exponential", delay: 1_000 },
      removeOnComplete: true,
      removeOnFail: true, // so it can be asked for again later
    },
  );
}

export async function stopJobs(): Promise<void> {
  await Promise.allSettled([worker?.close(), queue?.close()]);
}
