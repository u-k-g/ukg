#!/usr/bin/env node
"use strict";

// Production build for THE HOA (pure browser/WASM + static assets):
//   0. Blood content generator -> src/generated/content.json (before Vite)
//   1. Layout generator -> dist/layouts + layouts.bin + hashed dist/assets/layouts-<hash>.bin
//   2. Blood core compiled to WebAssembly -> dist/game-core.wasm + hashed dist/assets/game-core-<hash>.wasm
//   3. Vite build of index.html + play.html + hashed assets into dist/ (emptyOutDir: false)
//   4. Blood SFX generator -> dist/audio (61 WAVs) + verify-audio

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HOA_ROOT = __dirname;

function sha256Short(filePath, len = 10) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex").slice(0, len);
}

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

const MATERIAL_IDS = [
  "thatch",
  "shrub",
  "furniture",
  "lumber",
  "brick",
  "concrete",
  "pumice",
  "granite",
  "foundation",
];
const KIND_CODE = { team: 0, neutral: 1, special: 2 };

class BinPacker {
  constructor(initial = 4096) {
    this.buf = Buffer.allocUnsafe(initial);
    this.pos = 0;
  }
  ensure(n) {
    const need = this.pos + n;
    if (need <= this.buf.length) return;
    let cap = this.buf.length || 4096;
    while (cap < need) cap *= 2;
    const next = Buffer.allocUnsafe(cap);
    this.buf.copy(next, 0, 0, this.pos);
    this.buf = next;
  }
  u8(v) {
    this.ensure(1);
    this.buf.writeUInt8(v & 0xff, this.pos);
    this.pos += 1;
  }
  u16(v) {
    this.ensure(2);
    this.buf.writeUInt16LE(v & 0xffff, this.pos);
    this.pos += 2;
  }
  u32(v) {
    this.ensure(4);
    this.buf.writeUInt32LE(v >>> 0, this.pos);
    this.pos += 4;
  }
  f32(v) {
    this.ensure(4);
    this.buf.writeFloatLE(Number.isFinite(v) ? v : 0, this.pos);
    this.pos += 4;
  }
  str8(s) {
    const raw = Buffer.from(String(s ?? ""), "utf8");
    const len = Math.min(255, raw.length);
    this.u8(len);
    if (len > 0) {
      this.ensure(len);
      raw.copy(this.buf, this.pos, 0, len);
      this.pos += len;
    }
  }
  finish() {
    return this.buf.subarray(0, this.pos);
  }
}

function writeLayoutsBin(layoutsDir, outFile) {
  const index = JSON.parse(fs.readFileSync(path.join(layoutsDir, "index.json"), "utf8"));
  const orderedIds = [
    ...(Array.isArray(index.team) ? index.team : []),
    ...(Array.isArray(index.neutral) ? index.neutral : []),
    ...(Array.isArray(index.special) ? index.special : []),
  ];
  const seen = new Set();
  const ids = [];
  for (const id of orderedIds) {
    if (typeof id === "string" && id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  // Measure raw JSON total size for build summary comparison.
  let rawJsonBytes = fs.statSync(path.join(layoutsDir, "index.json")).size;
  const p = new BinPacker(32768);
  // Header: magic "HOAL", version=1, layoutCount, reserved=0
  p.u8(0x48);
  p.u8(0x4f);
  p.u8(0x41);
  p.u8(0x4c);
  p.u16(1);
  p.u16(ids.length);
  p.u32(0);

  for (const id of ids) {
    const file = path.join(layoutsDir, `${id}.json`);
    const text = fs.readFileSync(file, "utf8");
    rawJsonBytes += Buffer.byteLength(text, "utf8");
    const L = JSON.parse(text);
    const kind = Object.prototype.hasOwnProperty.call(KIND_CODE, L.kind) ? KIND_CODE[L.kind] : 0;
    const blocks = Array.isArray(L.blocks) ? L.blocks : [];
    const spawns = Array.isArray(L.spawnPoints) ? L.spawnPoints : [];
    const shields = Array.isArray(L.shieldAnchors) ? L.shieldAnchors : [];
    const tramp =
      L.trampolinePath && typeof L.trampolinePath === "object" ? L.trampolinePath : null;
    const crates = Array.isArray(L.crateSpawns) ? L.crateSpawns : [];
    const rig = L.rig && typeof L.rig === "object" ? L.rig : null;
    const flags = (tramp ? 1 : 0) | (rig ? 2 : 0);

    p.str8(L.id || id);
    p.str8(L.name || id);
    p.u8(kind);
    p.u16(Number(L.blockCount ?? blocks.length));
    p.u8(flags);
    p.u16(blocks.length);
    for (const b of blocks) {
      const mi = MATERIAL_IDS.indexOf(b.mat);
      p.u8(mi >= 0 ? mi : 0);
      p.u8(b.fixedToGround ? 1 : 0);
      p.u16(Number(b.collideGroup ?? 0));
      p.f32(Number(b.x ?? 0));
      p.f32(Number(b.y ?? 0));
      p.f32(Number(b.w ?? 1));
      p.f32(Number(b.h ?? 1));
      p.f32(Number(b.angle ?? 0));
    }
    p.u8(spawns.length);
    for (const sp of spawns) {
      p.f32(Number(sp.x ?? 0));
      p.f32(Number(sp.y ?? 0));
      const chars = Array.isArray(sp.chars) ? sp.chars : [];
      p.u8(chars.length);
      for (const ch of chars) p.str8(ch);
    }
    p.u8(shields.length);
    for (const sh of shields) {
      p.f32(Number(sh.x ?? 0));
      p.f32(Number(sh.y ?? 0));
      p.f32(Number(sh.angle ?? 0));
    }
    if (tramp) {
      p.f32(Number(tramp.ax ?? 0));
      p.f32(Number(tramp.ay ?? 0));
      p.f32(Number(tramp.bx ?? 0));
      p.f32(Number(tramp.by ?? 0));
    }
    p.u8(crates.length);
    for (const cr of crates) {
      p.f32(Number(cr.x ?? 0));
      p.f32(Number(cr.y ?? 0));
      const loot = Array.isArray(cr.loot) ? cr.loot : [];
      p.u8(loot.length);
      for (const li of loot) p.str8(li);
    }
    if (rig) {
      p.f32(Number(rig.minX ?? -12.27));
      p.f32(Number(rig.maxX ?? 12.27));
      p.f32(Number(rig.railY ?? 8.0));
    }
  }

  const out = p.finish();
  fs.writeFileSync(outFile, out);
  return { count: ids.length, bytes: out.length, rawJsonBytes };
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
  const assetsDir = path.join(dist, "assets");
  const audioDir = path.join(dist, "audio");
  const fontsDir = path.join(dist, "fonts");
  const layoutsDir = path.join(dist, "layouts");

  // Clear dist/ once up front so pre-built WASM and layout artifacts survive Vite (emptyOutDir: false).
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  // 0. Canonical content tables from Blood data -> src/generated/content.json.
  //    Must run before Vite because the client imports the generated JSON.
  runNode("scripts/generate-content.cjs");

  // 1. Deterministic layouts + validation + single binary bundle + content-hashed asset copy.
  runNode("scripts/gen-layouts.cjs", [], { ...process.env, OUT_DIR: layoutsDir });
  runNode("scripts/validate-layouts.cjs", [layoutsDir], { ...process.env, OUT_DIR: layoutsDir });
  const layoutsBinPath = path.join(dist, "layouts.bin");
  const layoutStats = writeLayoutsBin(layoutsDir, layoutsBinPath);
  const layoutsHash = sha256Short(layoutsBinPath, 10);
  const hashedLayoutsName = `layouts-${layoutsHash}.bin`;
  const hashedLayoutsPath = path.join(assetsDir, hashedLayoutsName);
  const layoutsUrl = `/assets/${hashedLayoutsName}`;
  fs.copyFileSync(layoutsBinPath, hashedLayoutsPath);
  console.log(
    `build: layouts.bin -> ${layoutStats.count} layouts (${layoutStats.bytes} bytes, vs ${layoutStats.rawJsonBytes} bytes JSON) -> ${layoutsUrl}`,
  );

  // 2. Pure Blood game core -> WebAssembly + content-hashed asset copy.
  const wasmPath = path.join(dist, "game-core.wasm");
  runNode("scripts/build-wasm-core.cjs", [
    "--out",
    wasmPath,
    "--work-dir",
    path.join(HOA_ROOT, ".blood-wasm-pkg"),
  ]);
  const wasmHash = sha256Short(wasmPath, 10);
  const hashedWasmName = `game-core-${wasmHash}.wasm`;
  const hashedWasmPath = path.join(assetsDir, hashedWasmName);
  const wasmUrl = `/assets/${hashedWasmName}`;
  fs.copyFileSync(wasmPath, hashedWasmPath);
  console.log(`build: game-core.wasm -> ${wasmUrl}`);

  // 3. Vite client build with content-hashed WASM and layouts URLs baked in.
  //    emptyOutDir is false because dist/ was cleared once at the top of main().
  const { build } = await import("vite");
  await build({
    configFile: path.join(HOA_ROOT, "vite.config.ts"),
    root: HOA_ROOT,
    build: { emptyOutDir: false },
    define: {
      __HOA_WASM_URL__: JSON.stringify(wasmUrl),
      __HOA_LAYOUTS_URL__: JSON.stringify(layoutsUrl),
    },
  });
  console.log("build: vite client -> dist/index.html + dist/play.html");

  // 4. SFX audio (61 WAVs, no music/ambience) + verification.
  runNode("scripts/generate-audio.cjs");
  runNode("scripts/verify-audio.cjs");

  if (!fs.existsSync(hashedWasmPath)) {
    throw new Error(`missing hashed wasm asset after Vite build: ${hashedWasmPath}`);
  }
  if (!fs.existsSync(hashedLayoutsPath)) {
    throw new Error(`missing hashed layouts asset after Vite build: ${hashedLayoutsPath}`);
  }

  assertNoNativeBinaries(dist);

  console.log("\nbuild summary:");
  console.log(
    `  dist/index.html        ${fs.existsSync(path.join(dist, "index.html")) ? "ok" : "MISSING"}`,
  );
  console.log(
    `  dist/play.html         ${fs.existsSync(path.join(dist, "play.html")) ? "ok" : "MISSING"}`,
  );
  console.log(
    `  dist/_headers          ${fs.existsSync(path.join(dist, "_headers")) ? "ok" : "MISSING"}`,
  );
  console.log(`  dist/assets            ${mib(dirSize(assetsDir))}`);
  console.log(`  dist/fonts             ${mib(dirSize(fontsDir))}`);
  console.log(
    `  dist/audio             ${mib(dirSize(audioDir))} (${fs.readdirSync(audioDir).filter((f) => f.endsWith(".wav")).length} wavs)`,
  );
  console.log(
    `  dist/layouts.bin       ${fs.statSync(layoutsBinPath).size} bytes (${layoutStats.count} layouts) -> ${layoutsUrl}`,
  );
  console.log(
    `  dist/game-core.wasm    ${mib(fs.statSync(wasmPath).size)} (${fs.statSync(wasmPath).size} bytes) -> ${wasmUrl}`,
  );
  console.log(`  total build time       ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error(`build: ${err.message}`);
  process.exit(1);
});
