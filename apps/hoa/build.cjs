#!/usr/bin/env node
"use strict";

// Production build for THE HOA (pure browser/WASM + static assets):
//   0. Blood content generator -> src/generated/content.json (before Vite)
//   1. Vite build of index.html + play.html + hashed assets into dist/ (clears dist)
//   2. Blood SFX generator -> dist/audio (61 WAVs) + verify-audio
//   3. Layout generator -> dist/layouts + validate-layouts + layouts-bundle.json
//   4. Blood core compiled to WebAssembly -> dist/game-core.wasm

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HOA_ROOT = __dirname;

function runNode(script, args = [], env = process.env) {
  const res = spawnSync(process.execPath, [path.join(HOA_ROOT, script), ...args], {
    cwd: HOA_ROOT,
    env,
    stdio: "inherit",
  });
  if (res.status !== 0) throw new Error(`${script} failed with exit ${res.status}`);
}

function dirSize(dir) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(p);
    else if (entry.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

function mib(bytes) {
  return `${(bytes / 1048576).toFixed(2)} MiB`;
}

function writeLayoutsBundle(layoutsDir, outFile) {
  const bundle = {};
  const files = fs
    .readdirSync(layoutsDir)
    .filter((f) => f.endsWith(".json") && f !== "index.json")
    .sort();
  for (const file of files) {
    const text = fs.readFileSync(path.join(layoutsDir, file), "utf8");
    let id = file.slice(0, -5);
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.id === "string" && parsed.id) id = parsed.id;
    } catch {
      // validate-layouts already checked JSON syntax; keep filename stem.
    }
    bundle[id] = text;
  }
  fs.writeFileSync(outFile, JSON.stringify(bundle));
  return Object.keys(bundle).length;
}

// Reject any native executable that might slip into dist (ELF/Mach-O/PE).
function assertNoNativeBinaries(dir) {
  const bad = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(p);
        continue;
      }
      if (!entry.isFile()) continue;
      const fd = fs.openSync(p, "r");
      let head = Buffer.alloc(0);
      try {
        head = Buffer.alloc(4);
        fs.readSync(fd, head, 0, 4, 0);
      } finally {
        fs.closeSync(fd);
      }
      const isElf = head.length >= 4 && head.readUInt32BE(0) === 0x7f454c46;
      const isMachO =
        head.length >= 4 &&
        [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(head.readUInt32BE(0));
      const isPe = head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a;
      if (isElf || isMachO || isPe) bad.push(p);
    }
  };
  walk(dir);
  if (bad.length > 0) {
    throw new Error(`native binaries found in dist: ${bad.join(", ")}`);
  }
}

async function main() {
  const started = Date.now();
  const dist = path.join(HOA_ROOT, "dist");

  // 0. Canonical content tables from Blood data -> src/generated/content.json.
  //    Must run before Vite because the client imports the generated JSON.
  runNode("scripts/generate-content.cjs");

  // 1. Vite client build first so emptyOutDir cannot wipe generated assets.
  const { build } = await import("vite");
  await build({ configFile: path.join(HOA_ROOT, "vite.config.ts"), root: HOA_ROOT });
  console.log("build: vite client -> dist/index.html + dist/play.html");

  // 2. SFX audio (61 WAVs, no music/ambience) + verification.
  runNode("scripts/generate-audio.cjs");
  runNode("scripts/verify-audio.cjs");

  // 3. Deterministic layouts + validation + core bundle manifest.
  const layoutsDir = path.join(dist, "layouts");
  runNode("scripts/gen-layouts.cjs", [], { ...process.env, OUT_DIR: layoutsDir });
  runNode("scripts/validate-layouts.cjs", [layoutsDir], { ...process.env, OUT_DIR: layoutsDir });
  const layoutsBundlePath = path.join(dist, "layouts-bundle.json");
  const layoutCount = writeLayoutsBundle(layoutsDir, layoutsBundlePath);
  console.log(
    `build: layouts-bundle.json -> ${layoutCount} layouts (${mib(fs.statSync(layoutsBundlePath).size)})`,
  );

  // 4. Pure Blood game core -> WebAssembly.
  const wasmPath = path.join(dist, "game-core.wasm");
  runNode("scripts/build-wasm-core.cjs", [
    "--out",
    wasmPath,
    "--work-dir",
    path.join(HOA_ROOT, ".blood-wasm-pkg"),
  ]);

  assertNoNativeBinaries(dist);

  const audioDir = path.join(dist, "audio");
  const fontsDir = path.join(dist, "fonts");
  const assetsDir = path.join(dist, "assets");
  console.log("\nbuild summary:");
  console.log(
    `  dist/index.html        ${fs.existsSync(path.join(dist, "index.html")) ? "ok" : "MISSING"}`,
  );
  console.log(
    `  dist/play.html         ${fs.existsSync(path.join(dist, "play.html")) ? "ok" : "MISSING"}`,
  );
  console.log(`  dist/assets            ${mib(dirSize(assetsDir))}`);
  console.log(`  dist/fonts             ${mib(dirSize(fontsDir))}`);
  console.log(
    `  dist/audio             ${mib(dirSize(audioDir))} (${fs.readdirSync(audioDir).filter((f) => f.endsWith(".wav")).length} wavs)`,
  );
  console.log(
    `  dist/layouts           ${mib(dirSize(layoutsDir))} (${fs.readdirSync(layoutsDir).filter((f) => f.endsWith(".json")).length} json)`,
  );
  console.log(
    `  dist/game-core.wasm    ${mib(fs.statSync(wasmPath).size)} (${fs.statSync(wasmPath).size} bytes)`,
  );
  console.log(`  total build time       ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error(`build: ${err.message}`);
  process.exit(1);
});
