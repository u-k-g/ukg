import { appRoot, compileBridge, prepare, run } from "./prepare.ts";

function main(): void {
  prepare();
  compileBridge(true);
  run("blood", ["test", "--engine", "native", "ttp.core"]);
  run("blood", ["test", "--engine", "vm", "ttp.app"]);
  run("bun", ["test", "bridge/bridge.test.mjs"], appRoot);
}

main();
