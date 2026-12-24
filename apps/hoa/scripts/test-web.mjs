// Bundles the TypeScript unit tests with the esbuild that ships with Vite into
// a temp directory and runs them plus the worker tests with node --test.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
let esbuild;
try {
  esbuild = require("esbuild");
} catch {
  esbuild = createRequire(require.resolve("vite"))("esbuild");
}
const outDir = join(tmpdir(), `hoa-web-tests-${process.pid}-${Date.now()}`);
mkdirSync(outDir, { recursive: true });

const testsDir = join(root, "tests");
const files = readdirSync(testsDir)
  .filter((f) => f.endsWith(".test.ts"))
  .sort();
const bundled = [];
try {
  for (const f of files) {
    const out = join(outDir, f.replace(/\.ts$/, ".mjs"));
    await esbuild.build({
      entryPoints: [join(testsDir, f)],
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      outfile: out,
      logLevel: "warning",
    });
    bundled.push(out);
  }
  const args = [
    "--test",
    ...bundled,
    join(root, "worker", "worker.test.mjs"),
    join(root, "tests", "worker-do.test.mjs"),
  ];
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
