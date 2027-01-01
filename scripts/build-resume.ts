import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appRoot, run } from "./prepare.ts";

export function buildResume(output = "target/resume.pdf"): void {
  const target = path.resolve(appRoot, output);
  mkdirSync(path.dirname(target), { recursive: true });
  run(
    "typst",
    [
      "compile",
      "--ignore-system-fonts",
      "--font-path",
      "fonts",
      "--root",
      appRoot,
      "--creation-timestamp",
      "0",
      "resume/resume.typ",
      target,
    ],
    appRoot,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildResume(process.argv[2] ?? "resume.pdf");
}
