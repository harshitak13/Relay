// Runs Caddy, the API server and Next.js in one container (Render's free plan allows one
// service). If any of them exits, the others are stopped and the container exits too, so Render
// restarts the whole thing instead of leaving a half-working app. SIGTERM (a deploy) is passed on
// to all three, so the API server still shuts down gracefully and hands its leases back.
import { spawn } from "node:child_process";

// The free instance has 512 MB. Two Node processes must not each assume they can use all of it.
const processes = [
  {
    name: "api",
    command: "node",
    args: ["--max-old-space-size=192", "--import", "tsx", "src/index.ts"],
    cwd: "/app/apps/server",
    env: { SERVER_PORT: "4000" },
  },
  {
    name: "web",
    command: "node",
    args: [
      "--max-old-space-size=160",
      "/app/node_modules/next/dist/bin/next",
      "start",
      "--port",
      "3000",
      "--hostname",
      "127.0.0.1",
    ],
    cwd: "/app/apps/web",
    env: {},
  },
  {
    name: "proxy",
    command: "caddy",
    args: ["run", "--config", "/app/infra/render/Caddyfile", "--adapter", "caddyfile"],
    cwd: "/app",
    env: {},
  },
];

let stopping = false;
const children = processes.map(({ name, command, args, cwd, env }) => {
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" });
  child.on("exit", (code, signal) => {
    if (stopping) return;
    console.error(`[start] ${name} exited (${signal ?? code}); stopping the container`);
    stop(1);
  });
  return child;
});

function stop(exitCode) {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
  // The API server allows itself 8 s to shut down; give it a little more.
  setTimeout(() => process.exit(exitCode), 10_000).unref();
  Promise.all(
    children.map((c) => (c.exitCode !== null ? null : new Promise((r) => c.once("exit", r)))),
  ).then(() => process.exit(exitCode));
}

process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));
