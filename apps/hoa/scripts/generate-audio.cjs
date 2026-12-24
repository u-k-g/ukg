#!/usr/bin/env node
"use strict";

// Builds the Blood SFX synthesizer in apps/hoa/audio-gen and writes the 61
// canonical SFX WAVs into dist/audio. Cleans stale WAVs/manifest first so no
// music_*.wav or ambience.wav file can survive a rebuild.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { deriveEnv } = require("./blood-env.cjs");

const HOA_ROOT = path.resolve(__dirname, "..");
const AUDIO_SRC = path.join(HOA_ROOT, "audio-gen");
const OUT_DIR = process.env.OUT_DIR
  ? path.resolve(process.env.OUT_DIR)
  : path.join(HOA_ROOT, "dist", "audio");

function run(cmd, args, opts) {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (res.status !== 0) {
    process.stderr.write(res.stdout || "");
    process.stderr.write(res.stderr || "");
    throw new Error(`${cmd} ${args.join(" ")} failed with exit ${res.status}`);
  }
  return res;
}

function main() {
  const started = Date.now();
  const blood = deriveEnv();
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-audio-"));
  const binPath = path.join(tmpDir, process.platform === "win32" ? "hoa-audio.exe" : "hoa-audio");
  try {
    run(blood.bloodBin, ["build", "-o", binPath], { cwd: AUDIO_SRC, env: blood.env });
    run(binPath, [], { cwd: AUDIO_SRC, env: { ...blood.env, HOA_AUDIO_OUT: OUT_DIR } });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  // The generator also emits manifest.json; dist/audio carries WAVs only.
  fs.rmSync(path.join(OUT_DIR, "manifest.json"), { force: true });
  const wavs = fs.readdirSync(OUT_DIR).filter((f) => f.endsWith(".wav"));
  const total = wavs.reduce((sum, f) => sum + fs.statSync(path.join(OUT_DIR, f)).size, 0);
  console.log(
    `generate-audio: wrote ${wavs.length} wav files (${(total / 1048576).toFixed(2)} MiB) to ${OUT_DIR} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`generate-audio: ${err.message}`);
    process.exit(1);
  }
}
