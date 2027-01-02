import { prepare, compileBridge, tsrsArgs, run } from "./prepare.ts";

function main(): void {
  prepare();
  compileBridge(false);
  tsrsArgs(["-p", "tsconfig.json", "--noEmit"]);
  run("blood", ["check"]);
}

main();
