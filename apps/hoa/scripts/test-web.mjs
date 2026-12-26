// Runs the TypeScript unit tests plus the worker and Durable Object tests with bun test.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const testsDir = join(root, "tests");
const files = readdirSync(testsDir)
  .filter((f) => f.endsWith(".test.ts"))
  .sort()
  .map((f) => join(testsDir, f));

const args = [
  "test",
  "--timeout",
  "30000",
  ...files,
  join(root, "worker", "worker.test.mjs"),
  join(root, "tests", "worker-do.test.mjs"),
];
const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
process.exitCode = result.status ?? 1;
