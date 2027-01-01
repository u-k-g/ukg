import { rmSync } from "node:fs";
import { prepare, compileBridge, run } from "./prepare.ts";

function main(): void {
  prepare();
  compileBridge(true);
  rmSync("target/uniden-app.wasm", { force: true });
  rmSync("worker/gen/uniden-worker.wasm", { force: true });
  run("blood", [
    "build",
    "uniden.app.bw_call",
    "-o",
    "target/uniden-app.wasm",
    "--emit",
    "cdylib",
    "--target",
    "wasm32-unknown-unknown",
    "--opt",
    "z",
    "--lto",
    "full",
  ]);
  run("blood", ["run", "uniden.site.main"]);
  run("blood", [
    "build",
    "uniden.worker.bw_worker_call",
    "-o",
    "worker/gen/uniden-worker.wasm",
    "--emit",
    "cdylib",
    "--target",
    "wasm32-unknown-unknown",
    "--opt",
    "z",
    "--lto",
    "full",
  ]);
  console.log("built apps/uniden-r/dist and worker/gen");
}

main();
