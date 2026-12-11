import { createServer } from "node:http";
import { createApp } from "./app";
import { config } from "./config";
import { closeDb } from "./db";

const { port } = config(); // throws now, at startup, if .env is incomplete

// We create the http.Server ourselves instead of calling app.listen(): in Phase 2 the
// WebSocket server attaches to this same server, sharing port 4000 with the REST API.
const server = createServer(createApp());

server.listen(port, () => {
  console.log(`Relay server listening on http://localhost:${port}`);
});

// Graceful shutdown: stop accepting connections, let in-flight requests finish, then close
// the DB pool. Matters more from Phase 2 on (open WebSockets) and in the Phase 7 chaos test,
// where we compare a clean shutdown with a hard kill.
function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  server.close(() => {
    void closeDb().then(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
