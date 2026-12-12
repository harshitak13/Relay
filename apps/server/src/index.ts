import { config } from "./config";
import { startServer } from "./server";

const { port, nodeId } = config(); // throws now, at startup, if .env is incomplete

const server = await startServer(port);
console.log(`Relay server ${nodeId} listening on http://localhost:${server.port}`);

// Graceful shutdown (Ctrl+C, deploys). A crash (kill -9) skips all of this, and that must be
// fine too: leases and presence simply expire. `npm run chaos` proves it.
let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, shutting down`);
  setTimeout(() => process.exit(1), 8_000).unref();
  server.stop().then(
    () => process.exit(0),
    (err: unknown) => {
      console.error(err);
      process.exit(1);
    },
  );
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
