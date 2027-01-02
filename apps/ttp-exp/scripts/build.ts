import { createHash } from "node:crypto";
import { copyFileSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { appRoot, compileBridge, prepare, run } from "./prepare.ts";

function writeServiceWorker(distDir: string): void {
  const indexHtml = path.join(distDir, "index.html");
  copyFileSync(indexHtml, path.join(distDir, "stake-printer.html"));

  const files = (readdirSync(distDir, { recursive: true }) as string[])
    .filter((file) => statSync(path.join(distDir, file)).isFile())
    .sort();
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file).update(readFileSync(path.join(distDir, file)));
  }
  const template = readFileSync(path.join(appRoot, "sw.js"), "utf8");
  const revision = hash.update(template).digest("hex").slice(0, 16);
  const urls = ["/", ...files.map((file) => "/" + file.replaceAll(path.sep, "/")), "/sw.js"];
  writeFileSync(
    path.join(distDir, "sw.js"),
    template
      .replace("ttp-exp-v1", `ttp-exp-${revision}`)
      .replace("/* precache */ []", JSON.stringify(urls)),
  );
}

function main(): void {
  prepare();
  compileBridge(true);
  rmSync(path.join(appRoot, "target", "ttp-exp-app.wasm"), { force: true });
  run("blood", [
    "build",
    "ttp.app.bw_call",
    "-o",
    "target/ttp-exp-app.wasm",
    "--emit",
    "cdylib",
    "--target",
    "wasm32-unknown-unknown",
    "--opt",
    "z",
    "--lto",
    "full",
  ]);
  run("blood", ["run", "ttp.site.main"]);
  writeServiceWorker(path.join(appRoot, "dist"));
  console.log("built apps/ttp-exp/dist");
}

main();
