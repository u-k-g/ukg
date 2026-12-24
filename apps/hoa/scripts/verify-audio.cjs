#!/usr/bin/env node
"use strict";

// Pure Node verifier for THE HOA SFX set: exactly the 61 canonical SFX WAVs,
// mono 16-bit PCM at 24000 Hz, non-silent but not clipped, and zero
// music_*.wav / ambience.wav files. No Python dependency.

const fs = require("node:fs");
const path = require("node:path");

const HOA_ROOT = path.resolve(__dirname, "..");
const AUDIO_DIR = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(HOA_ROOT, "dist", "audio");

const SFX_IDS = [
  "ui_click",
  "ui_pop",
  "turn_change",
  "countdown_beep",
  "countdown_tick",
  "powerup_get",
  "fence_up",
  "fence_break",
  "boing",
  "crowd_cheer",
  "round_win",
  "alarm",
  "flamingo_aim",
  "flamingo_fire",
  "flamingo_bounce",
  "flamingo_boom",
  "leafblower_aim",
  "leafblower_fire",
  "leafblower_boom",
  "boulder_aim",
  "boulder_fire",
  "boulder_hit",
  "citation_aim",
  "citation_fire",
  "citation_hit",
  "skyrocket_aim",
  "skyrocket_fire",
  "skyrocket_loop",
  "skyrocket_boom",
  "triples_aim",
  "triples_fire",
  "triples_split",
  "triples_hit",
  "granola_aim",
  "granola_fire",
  "granola_split",
  "granola_mini_boom",
  "granola_boom",
  "squirrel_aim",
  "squirrel_fire",
  "squirrel_hop",
  "squirrel_boom",
  "drone_aim",
  "drone_fire",
  "drone_drop",
  "drone_boom",
  "lawnchair_aim",
  "lawnchair_fire",
  "lawnchair_boom",
  "hail_impact",
  "demolition_boom",
  "break_thatch",
  "break_shrub",
  "break_wood",
  "break_brick",
  "break_concrete",
  "break_foam",
  "break_furniture",
  "neighbor_yell",
  "neighbor_happy",
  "neighbor_panic",
];

function fail(msg) {
  console.error(`verify-audio: FAIL: ${msg}`);
  process.exit(1);
}

function parseWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 44) return { error: "file too short" };
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return { error: "not RIFF/WAVE" };
  }
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (body + size > buf.length) return { error: `chunk ${id} overruns file` };
    if (id === "fmt ") {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      data = buf.subarray(body, body + size);
    }
    pos = body + size + (size & 1);
  }
  if (!fmt || !data) return { error: "missing fmt or data chunk" };
  if (fmt.format !== 1) return { error: `format ${fmt.format} not PCM` };
  if (fmt.channels !== 1) return { error: `channels ${fmt.channels} != 1` };
  if (fmt.sampleRate !== 24000) return { error: `sampleRate ${fmt.sampleRate} != 24000` };
  if (fmt.bitsPerSample !== 16) return { error: `bitsPerSample ${fmt.bitsPerSample} != 16` };
  const n = data.length / 2;
  if (n === 0) return { error: "no samples" };
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const s = data.readInt16LE(i * 2);
    const a = Math.abs(s);
    if (a > peak) peak = a;
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / n) / 32768;
  return { n, peak: peak / 32768, rms, seconds: n / 24000 };
}

function main() {
  if (!fs.existsSync(AUDIO_DIR)) fail(`missing audio directory ${AUDIO_DIR}`);
  const all = fs.readdirSync(AUDIO_DIR);
  const wavs = all.filter((f) => f.endsWith(".wav")).sort();
  const music = all.filter(
    (f) => f.startsWith("music_") || f === "ambience.wav" || f.startsWith("ambience."),
  );
  if (music.length) fail(`forbidden music/ambience files present: ${music.join(", ")}`);
  const expected = new Set(SFX_IDS.map((id) => `${id}.wav`));
  if (new Set(SFX_IDS).size !== 61) fail("internal SFX id list is not 61 unique ids");
  if (wavs.length !== 61) fail(`expected 61 wav files, found ${wavs.length}`);
  for (const f of wavs) {
    if (!expected.has(f)) fail(`unexpected wav ${f}`);
  }
  let minRms = Infinity;
  let maxPeak = 0;
  let totalBytes = 0;
  for (const id of SFX_IDS) {
    const file = path.join(AUDIO_DIR, `${id}.wav`);
    if (!fs.existsSync(file)) fail(`missing ${id}.wav`);
    totalBytes += fs.statSync(file).size;
    const info = parseWav(file);
    if (info.error) fail(`${id}.wav: ${info.error}`);
    if (info.peak > 0.95) fail(`${id}.wav: peak ${info.peak.toFixed(4)} > 0.95`);
    if (info.peak <= 0) fail(`${id}.wav: completely silent`);
    if (info.rms <= 0.005) fail(`${id}.wav: rms ${info.rms.toFixed(4)} <= 0.005`);
    if (info.rms < minRms) minRms = info.rms;
    if (info.peak > maxPeak) maxPeak = info.peak;
  }
  console.log(
    `verify-audio: PASS 61 SFX WAVs, 24000 Hz mono PCM16, rms min ${minRms.toFixed(4)}, peak max ${maxPeak.toFixed(4)}, ${(totalBytes / 1048576).toFixed(2)} MiB, zero music/ambience`,
  );
}

try {
  main();
} catch (err) {
  fail(err.message);
}
