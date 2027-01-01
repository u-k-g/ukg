import { prepare, compileBridge, run, appRoot } from "./prepare.ts";

function main(): void {
  prepare();
  compileBridge(true);
  run("bun", ["test", "bridge/bridge.test.mjs"], appRoot);
  run("blood", [
    "test",
    "--engine",
    "native",
    "uniden.core",
    "uniden.fw",
    "uniden.protocol",
    "uniden.worker",
  ]);
  run("blood", ["test", "--engine", "vm", "uniden.app"]);
}

main();
