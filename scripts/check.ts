import { prepare, run } from "./prepare.ts";

function main(): void {
  prepare();
  run("blood", ["check"]);
}

main();
