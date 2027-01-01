import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { build } from "vite";

const root = import.meta.dirname;
const out = path.join(root, "dist");

await build({ root, configFile: path.join(root, "vite.config.ts") });

const files = fs
  .readdirSync(out, { recursive: true, encoding: "utf8" })
  .filter((file) => fs.statSync(path.join(out, file)).isFile())
  .sort();

const hash = createHash("sha256");
for (const file of files) hash.update(file).update(fs.readFileSync(path.join(out, file)));
const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
const revision = hash.update(worker).digest("hex").slice(0, 16);
const urls = ["/", ...files.map((file) => "/" + file.replaceAll(path.sep, "/")), "/sw.js"];
fs.writeFileSync(
  path.join(out, "sw.js"),
  worker
    .replace("jadens-printer-v1", `jadens-printer-${revision}`)
    .replace("/* precache */ []", JSON.stringify(urls)),
);
console.log(`Static assets: ${out}`);
