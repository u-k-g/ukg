#!/usr/bin/env node
"use strict";

// Builds the Blood content generator in apps/hoa/content-gen against the
// canonical data tables in blood-server/data.blood + math.blood and writes
// src/generated/content.json (or verifies it with --check). Zero npm deps.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { deriveEnv } = require("./blood-env.cjs");

const HOA_ROOT = path.resolve(__dirname, "..");
const CONTENT_SRC = path.join(HOA_ROOT, "content-gen");
const BLOOD_SERVER = path.join(HOA_ROOT, "blood-server");
const OUT_FILE = path.join(HOA_ROOT, "src", "generated", "content.json");
const GENERATOR_FILES = ["package.blood", "main.blood"];
const DATA_FILES = ["data.blood", "math.blood"];

function run(cmd, args, opts) {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (res.status !== 0) {
    process.stderr.write(res.stdout || "");
    process.stderr.write(res.stderr || "");
    throw new Error(`${cmd} ${args.join(" ")} failed with exit ${res.status}`);
  }
  return res;
}

function generate() {
  const started = Date.now();
  const blood = deriveEnv();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-content-"));
  const pkgDir = path.join(tmpRoot, "pkg");
  const binPath = path.join(tmpRoot, "hoa-content-gen");
  const outPath = path.join(tmpRoot, "content.json");
  fs.mkdirSync(pkgDir, { recursive: true });
  try {
    for (const file of GENERATOR_FILES) {
      fs.copyFileSync(path.join(CONTENT_SRC, file), path.join(pkgDir, file));
    }
    for (const file of DATA_FILES) {
      fs.copyFileSync(path.join(BLOOD_SERVER, file), path.join(pkgDir, file));
    }
    run(blood.bloodBin, ["build", "-o", binPath], { cwd: pkgDir, env: blood.env });
    run(binPath, [], {
      cwd: pkgDir,
      env: { ...blood.env, HOA_CONTENT_OUT: outPath },
    });
    const raw = fs.readFileSync(outPath, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`generator emitted invalid JSON: ${err.message}`);
    }
    const text = JSON.stringify(parsed, null, 2) + "\n";
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    return { text, elapsed };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function firstDiffLine(a, b) {
  const al = a.split("\n");
  const bl = b.split("\n");
  const n = Math.max(al.length, bl.length);
  for (let i = 0; i < n; i += 1) {
    if (al[i] !== bl[i]) return i + 1;
  }
  return 0;
}

function main() {
  const args = process.argv.slice(2);
  for (const arg of args) {
    if (arg !== "--check") throw new Error(`Unknown argument: ${arg}`);
  }
  const check = args.includes("--check");
  const { text, elapsed } = generate();
  if (check) {
    if (!fs.existsSync(OUT_FILE)) {
      throw new Error(
        `missing ${path.relative(HOA_ROOT, OUT_FILE)}; run node scripts/generate-content.cjs`,
      );
    }
    const current = fs.readFileSync(OUT_FILE, "utf8");
    if (current !== text) {
      const line = firstDiffLine(current, text);
      throw new Error(
        `${path.relative(HOA_ROOT, OUT_FILE)} is stale (first difference at line ${line}); run node scripts/generate-content.cjs`,
      );
    }
    console.log(
      `generate-content: --check ok (${path.relative(HOA_ROOT, OUT_FILE)} matches Blood in ${elapsed}s)`,
    );
    return;
  }
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, text);
  console.log(
    `generate-content: wrote ${path.relative(HOA_ROOT, OUT_FILE)} (${text.length} bytes) in ${elapsed}s`,
  );
}

try {
  main();
} catch (err) {
  console.error(`generate-content: ${err.message}`);
  process.exit(1);
}
