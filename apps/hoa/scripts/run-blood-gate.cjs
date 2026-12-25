#!/usr/bin/env node
"use strict";

// Blood toolchain gate for THE HOA (called by bump-blood.cjs and deploy.yml):
//   1. generate + validate real layouts (native layout integration tests read them)
//   2. blood check
//   3. blood lint (must have zero warnings)
//   4. blood test --engine native (core + network + integration tests)
//   5. build game-core.wasm via scripts/build-wasm-core.cjs (pinned Blood wasm32)
//   6. run tests/wasm-core.test.mjs against the built wasm + real layouts
// Exits non-zero on any failure. Never modifies blood-version.json.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { deriveEnv } = require("./blood-env.cjs");

const SCRIPT_DIR = __dirname;
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, "..");

function parseArgs(argv) {
  const opts = { root: DEFAULT_ROOT, releaseTest: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root" && argv[i + 1]) {
      opts.root = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--release-test") {
      opts.releaseTest = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const hoaRoot = opts.root;
  const serverDir = path.join(hoaRoot, "blood-server");
  const scriptsDir = path.join(hoaRoot, "scripts");
  const testsDir = path.join(hoaRoot, "tests");
  const dist = path.join(hoaRoot, "dist");
  const layoutsDir = path.join(dist, "layouts");

  const blood = deriveEnv();
  const env = { ...blood.env, BLOOD_TEST_TIMEOUT_MS: "240000", HOA_LAYOUTS_DIR: layoutsDir };
  console.log(
    `gate: root=${hoaRoot} blood=${blood.bloodBin} cc=${blood.ccWrapper} wasm-ld=${blood.wasmLd || "none"}`,
  );

  function step(name, cmd, args, cwd, extraEnv = {}) {
    const started = Date.now();
    console.log(`\n[gate] ${name}: ${cmd} ${args.join(" ")}`);
    const res = spawnSync(cmd, args, {
      cwd,
      env: { ...env, ...extraEnv },
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const out = `${res.stdout || ""}${res.stderr || ""}`;
    if (res.status !== 0) {
      process.stdout.write(out);
      throw new Error(`${name} failed with exit ${res.status}`);
    }
    if (name === "blood test") {
      const m = /failed=(\d+)/.exec(out);
      if (!m || Number(m[1]) !== 0) {
        process.stdout.write(out);
        throw new Error("blood test reported failures");
      }
    }
    if (name === "blood lint") {
      const warnings = out.split(/\r?\n/).filter((line) => /\b(warning|error)\b/i.test(line));
      if (warnings.length > 0) {
        process.stdout.write(out);
        throw new Error(`blood lint reported ${warnings.length} warning/error line(s)`);
      }
    }
    const last = out.trim().split("\n").slice(-1)[0] || "";
    console.log(
      `[gate] ${name} ok (${((Date.now() - started) / 1000).toFixed(1)}s) ${last.slice(0, 160)}`,
    );
    return out;
  }

  if (blood.bloodSource !== "BLOOD_BIN") {
    console.log("gate: note BLOOD_BIN not supplied; resolved compiler via blood-env.cjs");
  }

  // 1. Layouts.
  const genEnv = { ...env, OUT_DIR: layoutsDir };
  const gen = spawnSync(process.execPath, [path.join(scriptsDir, "gen-layouts.cjs")], {
    cwd: hoaRoot,
    env: genEnv,
    encoding: "utf8",
  });
  if (gen.status !== 0) {
    process.stdout.write(gen.stdout || "");
    process.stdout.write(gen.stderr || "");
    throw new Error("layout generation failed");
  }
  const val = spawnSync(
    process.execPath,
    [path.join(scriptsDir, "validate-layouts.cjs"), layoutsDir],
    { cwd: hoaRoot, env: genEnv, encoding: "utf8" },
  );
  if (val.status !== 0) {
    process.stdout.write(val.stdout || "");
    process.stdout.write(val.stderr || "");
    throw new Error("layout validation failed");
  }
  console.log(
    `[gate] layouts generated + validated (${fs.readdirSync(layoutsDir).filter((f) => f.endsWith(".json")).length} json)`,
  );

  // 1b. Generated client content tables must match Blood data.
  step(
    "content check",
    process.execPath,
    [path.join(scriptsDir, "generate-content.cjs"), "--check"],
    hoaRoot,
  );

  // 2. blood check.
  step("blood check", blood.bloodBin, ["check"], serverDir);

  // 3. blood lint (zero warnings required).
  step("blood lint", blood.bloodBin, ["lint"], serverDir);

  // 4. blood test --engine native.
  step("blood test", blood.bloodBin, ["test", "--engine", "native"], serverDir);
  if (opts.releaseTest) {
    step(
      "blood test --release",
      blood.bloodBin,
      ["test", "--engine", "native", "--release"],
      serverDir,
    );
  }

  // 5. wasm32 build of the pure core via build-wasm-core.cjs.
  const wasmPath = path.join(dist, "game-core.wasm");
  const workDir = path.join(hoaRoot, ".blood-wasm-pkg");
  step(
    "wasm core build",
    process.execPath,
    [path.join(scriptsDir, "build-wasm-core.cjs"), "--out", wasmPath, "--work-dir", workDir],
    hoaRoot,
  );
  const wasmBytes = fs.statSync(wasmPath).size;
  if (wasmBytes < 10000) throw new Error(`game-core.wasm unexpectedly small (${wasmBytes} bytes)`);

  // 6. Node WASM ABI execution tests against the freshly built wasm.
  step(
    "wasm core tests",
    process.execPath,
    [path.join(testsDir, "wasm-core.test.mjs"), "--wasm", wasmPath, "--layouts-dir", layoutsDir],
    hoaRoot,
  );

  // 7. Legacy wasm32 entry check (blood-server core entry) when wasm-ld exists.
  if (blood.wasmLd) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-wasm-"));
    const wasmOut = path.join(tmpDir, "hoa-core.wasm");
    try {
      step(
        "wasm32 core entry build",
        blood.bloodBin,
        ["build", "hoa.wasm_entry", "--target", "wasm32-unknown-unknown", "-o", wasmOut],
        serverDir,
      );
      const bytes = fs.statSync(wasmOut).size;
      if (bytes < 100) throw new Error(`wasm output unexpectedly small (${bytes} bytes)`);
      console.log(`[gate] wasm32 core entry output ${bytes} bytes`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } else {
    console.log("[gate] wasm-ld not found; skipping wasm32 core entry build");
  }

  console.log("\n[gate] BLOOD GATE PASSED");
}

try {
  main();
} catch (err) {
  console.error(`\n[gate] FAILED: ${err.message}`);
  process.exit(1);
}
