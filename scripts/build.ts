import { prepare, run } from "./prepare.ts";
import { buildResume } from "./build-resume.ts";

function main(): void {
  prepare();
  buildResume();
  run("blood", ["run", "ukg.site.main"]);
  console.log("built dist/index.html, dist/resume.pdf, and hashed assets");
}

main();
