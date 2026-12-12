// The scaled setup uses its own database. Creates it the first time.
import { spawnSync } from "node:child_process";

const result = spawnSync(
  "docker",
  ["compose", "exec", "-T", "postgres", "createdb", "-U", "relay", "relay_scale"],
  { encoding: "utf8" },
);
if (result.status !== 0 && !result.stderr.includes("already exists")) {
  console.error(result.stderr);
  process.exit(1);
}
