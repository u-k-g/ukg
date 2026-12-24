#!/usr/bin/env node
"use strict";

// Runs the THE HOA test suite:
//   1. TS unit tests + Worker unit tests + HoaRoom unit/workerd tests
//   2. Node WASM ABI tests against dist/game-core.wasm + dist/layouts
//   3. Full multi-page browser E2E against real workerd (Worker + Durable Objects
//      + static dist/ assets) with real Chromium pages and screenshots.
// Builds the production artifacts once if they are missing.

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HOA_ROOT = path.resolve(__dirname, "..");

function needsBuild() {
  const required = [
    path.join(HOA_ROOT, "dist", "index.html"),
    path.join(HOA_ROOT, "dist", "play.html"),
    path.join(HOA_ROOT, "dist", "game-core.wasm"),
    path.join(HOA_ROOT, "dist", "layouts-bundle.json"),
    path.join(HOA_ROOT, "dist", "audio", "flamingo_boom.wav"),
    path.join(HOA_ROOT, "dist", "layouts", "index.json"),
  ];
  return required.some((p) => !fs.existsSync(p));
}

function run(label, script, args = []) {
  console.log(`\n=== ${label} ===`);
  const res = spawnSync(process.execPath, [path.join(HOA_ROOT, script), ...args], {
    cwd: HOA_ROOT,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    console.error(`FAILED: ${label} (exit ${res.status})`);
    return false;
  }
  return true;
}

function main() {
  if (needsBuild()) {
    console.log("test-all: build artifacts missing, running build.cjs once");
    if (!run("build", "build.cjs")) process.exit(1);
  }
  const steps = [
    ["TS unit + Worker + Durable Object tests", "scripts/test-web.mjs", []],
    [
      "WASM core ABI tests",
      "tests/wasm-core.test.mjs",
      [
        "--wasm",
        path.join(HOA_ROOT, "dist", "game-core.wasm"),
        "--layouts-dir",
        path.join(HOA_ROOT, "dist", "layouts"),
      ],
    ],
    ["cloud browser E2E (workerd + Chromium)", "tests/e2e-cloud.test.cjs", []],
  ];
  let ok = true;
  for (const [label, script, args] of steps) {
    if (!run(label, script, args)) ok = false;
  }
  if (!ok) process.exit(1);
  console.log("\ntest-all: ALL TEST GROUPS PASSED");
}

main();
