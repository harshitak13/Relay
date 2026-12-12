// Starts and stops everything in the right order. Separate from index.ts so tests can do it too.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./app";
import { joinCluster, leaveCluster } from "./cluster/membership";
import { startRouter, stopRouter } from "./cluster/router";
import { closeDb } from "./db";
import { enqueue, startJobs, stopJobs } from "./insights/queue";
import { migrate } from "./migrate";
import { startHub, stopHub } from "./realtime/hub";
import { closeRedis } from "./redis";

export async function startServer(port: number) {
  await migrate(); // safe with many servers starting at once: see the advisory lock
  startJobs();
  await startRouter({
    onClosed: (eventId) => {
      enqueue("playbook", eventId).catch((err: Error) =>
        console.error("Could not queue playbook:", err.message),
      );
    },
  });
  // Only now tell the others we exist: they may send us ops from this moment on.
  await joinCluster();

  // REST and WebSocket share one http.Server, and therefore one port.
  const server = createServer(createApp());
  await startHub(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, resolve);
  });

  return {
    port: (server.address() as AddressInfo).port,
    async stop() {
      await leaveCluster(); // no new events for us
      await stopHub(); // send people elsewhere
      await stopRouter(); // finish what's queued, hand over our events
      await stopJobs();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await closeRedis();
      await closeDb();
    },
  };
}
