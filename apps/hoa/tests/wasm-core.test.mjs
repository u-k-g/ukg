#!/usr/bin/env node
// Node 24 ESM tests for THE HOA game-core.wasm ABI (WEB-ARCHITECTURE.md section 1).
// Pure Node built-ins, zero dependencies. Run with:
//   node apps/hoa/tests/wasm-core.test.mjs --wasm <path> --layouts-dir <dir>

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OP_START_GAME,
  decodeLobbyBin,
  decodeMetaBin,
  decodeViewBin,
  encodeClientMsg,
  encodeConfigureBin,
} from "../src/wire.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOA_ROOT = path.resolve(TEST_DIR, "..");

function parseArgs(argv) {
  const opts = {
    wasm: path.join(HOA_ROOT, "dist", "game-core.wasm"),
    layoutsDir: path.join(HOA_ROOT, "dist", "layouts"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--wasm" && argv[i + 1]) {
      opts.wasm = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--wasm=")) {
      opts.wasm = path.resolve(process.cwd(), arg.slice("--wasm=".length));
    } else if (arg === "--layouts-dir" && argv[i + 1]) {
      opts.layoutsDir = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--layouts-dir=")) {
      opts.layoutsDir = path.resolve(process.cwd(), arg.slice("--layouts-dir=".length));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

const OPTS = parseArgs(process.argv.slice(2));

const wasmBytes = fs.readFileSync(OPTS.wasm);
const { module, instance } = await WebAssembly.instantiate(wasmBytes, {});
const imports = WebAssembly.Module.imports(module);
assert.equal(
  imports.length,
  0,
  `game-core.wasm must need zero imports, found: ${JSON.stringify(imports)}`,
);
const ex = instance.exports;
ex.__wasm_call_ctors?.();

const REQUIRED_EXPORTS = [
  "memory",
  "blood_alloc",
  "blood_free",
  "hoa_create",
  "hoa_destroy",
  "hoa_configure",
  "hoa_configure_bin",
  "hoa_load_layouts",
  "hoa_load_layouts_bin",
  "hoa_tick",
  "hoa_on_message",
  "hoa_on_msg_bin",
  "hoa_add_player",
  "hoa_remove_player",
  "hoa_lobby_json",
  "hoa_lobby_bin",
  "hoa_view_json",
  "hoa_view_bin",
  "hoa_snapshot_json",
  "hoa_frame_bin",
  "hoa_meta_json",
  "hoa_meta_bin",
  "hoa_out_ptr",
  "hoa_out_len",
];
for (const name of REQUIRED_EXPORTS) {
  if (name === "memory") {
    assert.ok(ex.memory instanceof WebAssembly.Memory, "missing wasm export: memory");
  } else {
    assert.equal(typeof ex[name], "function", `missing wasm export: ${name}`);
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// --- JS wrapper helpers mirroring WasmGameCore (src/wasm-core.ts) -----------

function withEncoded(text, fn) {
  const bytes = encoder.encode(text);
  const allocSize = Math.max(1, bytes.length);
  const ptr = Math.trunc(Number(ex.blood_alloc(allocSize, 1)));
  if (!Number.isFinite(ptr) || ptr <= 0) throw new Error("blood_alloc failed");
  try {
    if (bytes.length > 0) {
      new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
    }
    return fn(ptr, bytes.length);
  } finally {
    ex.blood_free(ptr, allocSize, 1);
  }
}

function withEncodedPair(first, second, fn) {
  const aBytes = encoder.encode(first);
  const bBytes = encoder.encode(second);
  const aSize = Math.max(1, aBytes.length);
  const bSize = Math.max(1, bBytes.length);
  const aPtr = Math.trunc(Number(ex.blood_alloc(aSize, 1)));
  if (!Number.isFinite(aPtr) || aPtr <= 0) throw new Error("blood_alloc failed");
  let bPtr = 0;
  try {
    bPtr = Math.trunc(Number(ex.blood_alloc(bSize, 1)));
    if (!Number.isFinite(bPtr) || bPtr <= 0) throw new Error("blood_alloc failed");
    if (aBytes.length > 0) {
      new Uint8Array(ex.memory.buffer, aPtr, aBytes.length).set(aBytes);
    }
    if (bBytes.length > 0) {
      new Uint8Array(ex.memory.buffer, bPtr, bBytes.length).set(bBytes);
    }
    return fn(aPtr, aBytes.length, bPtr, bBytes.length);
  } finally {
    if (bPtr > 0) ex.blood_free(bPtr, bSize, 1);
    ex.blood_free(aPtr, aSize, 1);
  }
}

// Must be called synchronously right after the wasm call, before any other wasm call.
function readOut(resultLen) {
  const len = Math.trunc(Number(resultLen));
  if (!Number.isFinite(len) || len <= 0) return "";
  const ptr = Math.trunc(Number(ex.hoa_out_ptr()));
  const outLen = Math.trunc(Number(ex.hoa_out_len()));
  if (!Number.isFinite(ptr) || ptr < 0) return "";
  const usable = Number.isFinite(outLen) && outLen > 0 ? Math.min(len, outLen) : len;
  if (usable <= 0) return "";
  return decoder.decode(new Uint8Array(ex.memory.buffer, ptr, usable));
}

function createGame(seed) {
  const h = Math.trunc(Number(ex.hoa_create(seed)));
  assert.ok(Number.isFinite(h) && h > 0, `hoa_create(${seed}) returned ${h}`);
  return h;
}

function destroyGame(h) {
  const ok = Number(ex.hoa_destroy(h));
  assert.equal(ok, 1, `hoa_destroy(${h}) returned ${ok}`);
}

function configureGame(h, cfg) {
  const ok = Number(withEncoded(JSON.stringify(cfg), (ptr, len) => ex.hoa_configure(h, ptr, len)));
  assert.equal(ok, 1, "hoa_configure failed");
}

function loadLayouts(h, bundle) {
  return Number(
    withEncoded(JSON.stringify(bundle), (ptr, len) => ex.hoa_load_layouts(h, ptr, len)),
  );
}

function tickGame(h, steps) {
  ex.hoa_tick(h, steps);
}

function onMessage(h, playerId, msg) {
  let out = "";
  withEncodedPair(playerId, JSON.stringify(msg), (pidPtr, pidLen, msgPtr, msgLen) => {
    const n = Number(ex.hoa_on_message(h, pidPtr, pidLen, msgPtr, msgLen));
    out = readOut(n);
    return 0;
  });
  return out;
}

function addPlayer(h, id, name) {
  const ok = Number(
    withEncodedPair(id, name, (idPtr, idLen, namePtr, nameLen) =>
      ex.hoa_add_player(h, idPtr, idLen, namePtr, nameLen),
    ),
  );
  assert.equal(ok, 1, `hoa_add_player(${id}) failed`);
}

function removePlayer(h, id) {
  withEncoded(id, (ptr, len) => ex.hoa_remove_player(h, ptr, len));
}

function lobbyJson(h) {
  return readOut(ex.hoa_lobby_json(h));
}

function viewJson(h, playerId) {
  let out = "";
  withEncoded(playerId, (ptr, len) => {
    const n = Number(ex.hoa_view_json(h, ptr, len));
    out = readOut(n);
    return 0;
  });
  return out;
}

function snapshotJson(h) {
  return readOut(ex.hoa_snapshot_json(h));
}

function frameBin(h) {
  const bytes = Math.trunc(Number(ex.hoa_frame_bin(h)));
  if (!Number.isFinite(bytes) || bytes < 4) return new Float32Array(0);
  const ptr = Math.trunc(Number(ex.hoa_out_ptr()));
  if (!Number.isFinite(ptr) || ptr < 0) return new Float32Array(0);
  return new Float32Array(ex.memory.buffer, ptr, bytes >>> 2);
}

function metaJson(h) {
  return readOut(ex.hoa_meta_json(h));
}

// --- Layout bundle -----------------------------------------------------------

function loadLayoutBundle() {
  const entries = fs
    .readdirSync(OPTS.layoutsDir)
    .filter((name) => name.endsWith(".json") && name !== "index.json")
    .sort();
  const bundle = {};
  for (const name of entries) {
    const id = name.slice(0, -".json".length);
    bundle[id] = fs.readFileSync(path.join(OPTS.layoutsDir, name), "utf8");
  }
  assert.equal(Object.keys(bundle).length, 9, `expected 9 layout JSON files in ${OPTS.layoutsDir}`);
  return bundle;
}

const layoutBundle = loadLayoutBundle();

function setupMatch(seed, room = "TEST") {
  const h = createGame(seed);
  configureGame(h, { room, publicOrigin: "https://hoa.ukg.one", lanOrigin: "https://hoa.ukg.one" });
  const loaded = loadLayouts(h, layoutBundle);
  assert.equal(loaded, 9, `hoa_load_layouts returned ${loaded}`);
  addPlayer(h, "p1", "P1");
  addPlayer(h, "p2", "P2");
  assert.equal(onMessage(h, "p1", { t: "join_team", team: 0 }), "");
  assert.equal(onMessage(h, "p2", { t: "join_team", team: 1 }), "");
  assert.equal(onMessage(h, "p1", { t: "start_game" }), "");
  return h;
}

const summary = [];
const timings = new Map();
const starts = new Map();

function timed(name, fn) {
  const start = performance.now();
  starts.set(name, start);
  fn();
  const ms = performance.now() - start;
  timings.set(name, ms);
  return ms;
}

function since(name) {
  return performance.now() - (starts.get(name) ?? performance.now());
}

// ---------------------------------------------------------------------------
// Test 1: basic match, lobby/snapshot/view shape, drain semantics, bad handles
// ---------------------------------------------------------------------------
{
  timed("test1", () => {
    const h = setupMatch(42);
    try {
      // 400 ticks (8s) in chunks of 4 steps with a render (snapshot) step each loop.
      for (let i = 0; i < 100; i += 1) {
        tickGame(h, 4);
        const frameSnap = snapshotJson(h);
        assert.ok(frameSnap.startsWith("{"), "frame snapshot not JSON");
      }

      const lobby = JSON.parse(lobbyJson(h));
      assert.equal(lobby.t, "lobby");
      assert.equal(lobby.phase, "playing");
      assert.equal(lobby.room, "TEST");
      assert.equal(lobby.publicOrigin, "https://hoa.ukg.one");
      assert.equal(lobby.players.length, 2);
      assert.equal(lobby.masterId, "p1");
      assert.equal(lobby.players.find((p) => p.id === "p1")?.team, 0);
      assert.equal(lobby.players.find((p) => p.id === "p2")?.team, 1);
      assert.equal(lobby.layouts.teamA, "random");
      assert.equal(lobby.layouts.teamB, "random");
      assert.equal(lobby.layouts.central, "random");

      const snap = JSON.parse(snapshotJson(h));
      assert.equal(snap.t, "snapshot");
      assert.equal(typeof snap.phase, "string");
      assert.equal(snap.teams.length, 2);
      for (const team of snap.teams) {
        assert.equal(team.chars.length, 6);
      }
      assert.ok(snap.bodies.length > 0, "snapshot bodies empty");
      for (const row of snap.bodies) {
        assert.equal(row.length, 11);
      }

      const viewStr = viewJson(h, "p1");
      const view = JSON.parse(viewStr);
      assert.equal(view.t, "view");
      assert.equal(typeof view.view, "string");
      assert.ok(view.view.length > 0);
      assert.equal(view.nickname, "P1");
      assert.equal(view.team, 0);

      // Second immediate snapshot with no tick must have drained fx and sounds.
      const snapA = JSON.parse(snapshotJson(h));
      const snapB = JSON.parse(snapshotJson(h));
      assert.equal(snapB.fx.length, 0, "fx not drained on second snapshot");
      assert.equal(snapB.sounds.length, 0, "sounds not drained on second snapshot");
      assert.equal(typeof snapA.phase, "string");

      // Invalid handles must return empty/zero without trapping.
      assert.equal(snapshotJson(987654321), "");
      assert.equal(lobbyJson(987654321), "");
      assert.equal(viewJson(987654321, "p1"), "");
      assert.equal(onMessage(987654321, "p1", { t: "ping", ts: 1 }), "");
      assert.equal(Number(ex.hoa_tick(987654321, 1)), 0);
      assert.equal(Number(ex.hoa_destroy(987654321)), 0);

      // Remove player path also works (p2 leaves; core keeps match alive).
      removePlayer(h, "p2");
      const lobbyAfterLeave = JSON.parse(lobbyJson(h));
      assert.equal(lobbyAfterLeave.players.length, 1);
    } finally {
      destroyGame(h);
    }
    assert.equal(lobbyJson(h), "");
  });
  summary.push(`test1 basic match/match-shape/drain ok (${since("test1").toFixed(0)}ms)`);
}

// ---------------------------------------------------------------------------
// Test 2: determinism parity across two concurrent handles
// ---------------------------------------------------------------------------
{
  timed("test2", () => {
    const seed = 9001;
    // Two independent handles with the same seed, configured and started identically.
    // No layout bundle here so 2 x 1500 ticks stay fast (test 1 covers layout loading).
    const hA = createGame(seed);
    const hB = createGame(seed);
    for (const h of [hA, hB]) {
      configureGame(h, {
        room: "PAR1",
        publicOrigin: "https://hoa.ukg.one",
        lanOrigin: "https://hoa.ukg.one",
      });
      addPlayer(h, "p1", "P1");
      addPlayer(h, "p2", "P2");
      assert.equal(onMessage(h, "p1", { t: "join_team", team: 0 }), "");
      assert.equal(onMessage(h, "p2", { t: "join_team", team: 1 }), "");
      assert.equal(onMessage(h, "p1", { t: "start_game" }), "");
    }
    try {
      let firstA = "";
      let firstB = "";
      let lastA = "";
      let lastB = "";
      for (let i = 0; i < 375; i += 1) {
        // Identical message sequence sent to both handles.
        if (i === 50) {
          const touch = { t: "aim", distance: 150, degree: 50, cancelled: false, touch: true };
          assert.equal(onMessage(hA, "p1", touch), "");
          assert.equal(onMessage(hB, "p1", touch), "");
        }
        if (i === 51) {
          const release = {
            t: "aim",
            distance: 150,
            degree: 50,
            cancelled: false,
            touch: false,
          };
          assert.equal(onMessage(hA, "p1", release), "");
          assert.equal(onMessage(hB, "p1", release), "");
        }
        tickGame(hA, 4);
        tickGame(hB, 4);
        // Compare snapshots periodically (and at the final chunk) while both handles
        // stay alive and interleaved in module memory.
        if (i === 0 || i % 5 === 0 || i === 374) {
          const sA = snapshotJson(hA);
          const sB = snapshotJson(hB);
          if (i === 0) {
            firstA = sA;
            firstB = sB;
          }
          if (sA !== sB) {
            throw new Error(`snapshot mismatch between handles at chunk ${i}`);
          }
          if (i === 374) {
            lastA = sA;
            lastB = sB;
          }
        }
      }
      // 1500 ticks total (375 * 4).
      assert.equal(firstA, firstB, "first snapshot strings differ across handles");
      assert.equal(lastA, lastB, "final snapshot strings differ across handles");
      assert.ok(lastA.length > 1000, "determinism snapshot unexpectedly short");
      assert.equal(lobbyJson(hA), lobbyJson(hB), "lobby JSON differs across handles");
      assert.equal(viewJson(hA, "p1"), viewJson(hB, "p1"), "view JSON differs across handles");
      const parsedA = JSON.parse(lastA);
      const parsedB = JSON.parse(lastB);
      assert.deepEqual(Object.keys(parsedA), Object.keys(parsedB));
      assert.equal(parsedA.t, "snapshot");
      assert.equal(parsedA.teams.length, 2);
      summary.push(
        `test2 determinism parity ok (1500 ticks, snapshot ${lastA.length}B, ${since("test2").toFixed(0)}ms)`,
      );
    } finally {
      destroyGame(hA);
      destroyGame(hB);
    }
  });
}

// ---------------------------------------------------------------------------
// Test 3: allocator/memory stability + create/destroy stress
// ---------------------------------------------------------------------------
{
  timed("test3", () => {
    const h = setupMatch(42);
    try {
      for (let i = 0; i < 100; i += 1) {
        tickGame(h, 4);
        snapshotJson(h);
      }
      const samples = [];
      const cycleStart = performance.now();
      const CYCLES = 3000;
      for (let i = 0; i < CYCLES; i += 1) {
        snapshotJson(h);
        lobbyJson(h);
        const view = viewJson(h, "p1");
        if (i === 0) assert.ok(view.startsWith("{"));
        if (i % 300 === 0) {
          samples.push({ cycle: i, bytes: ex.memory.buffer.byteLength });
        }
      }
      const cycleMs = performance.now() - cycleStart;
      samples.push({ cycle: CYCLES, bytes: ex.memory.buffer.byteLength });

      const warmed = samples.filter((s) => s.cycle >= 300 && s.cycle < CYCLES);
      const minBytes = Math.min(...warmed.map((s) => s.bytes));
      const maxBytes = Math.max(...warmed.map((s) => s.bytes));
      assert.ok(minBytes > 0);
      assert.ok(
        maxBytes - minBytes <= 65536,
        `wasm memory grew after warmup: ${JSON.stringify(samples)}`,
      );
      assert.equal(
        samples.at(-1).bytes,
        samples.at(-2).bytes,
        `wasm memory not stable at end: ${JSON.stringify(samples.slice(-3))}`,
      );

      // Fresh handle create/tick/snapshot/destroy stress.
      const beforeStress = ex.memory.buffer.byteLength;
      const handles = new Set();
      for (let n = 0; n < 50; n += 1) {
        const hh = createGame(1000 + n);
        assert.ok(hh > 0);
        assert.ok(!handles.has(hh), `handle collision at cycle ${n}: ${hh}`);
        handles.add(hh);
        ex.hoa_tick(hh, 2);
        const snap = JSON.parse(snapshotJson(hh));
        assert.equal(snap.t, "snapshot");
        assert.equal(snap.phase, "lobby");
        const lobby = JSON.parse(lobbyJson(hh));
        assert.equal(lobby.t, "lobby");
        assert.equal(lobby.players.length, 0);
        destroyGame(hh);
        // Destroyed handles must not work (generation-tagged handles prevent reuse).
        assert.equal(lobbyJson(hh), "");
        assert.equal(snapshotJson(hh), "");
      }
      const afterStress = ex.memory.buffer.byteLength;
      assert.ok(
        afterStress - beforeStress <= 131072,
        `handles stress grew memory: ${beforeStress} -> ${afterStress}`,
      );
      summary.push(
        `test3 memory stable ok (${samples
          .map((s) => `${s.cycle}:${s.bytes}`)
          .join(
            ",",
          )}; 3000 cycles ${cycleMs.toFixed(0)}ms; 50 handle cycles, ${handles.size} unique, memory ${beforeStress}->${afterStress})`,
      );
    } finally {
      destroyGame(h);
    }
  });
}

// ---------------------------------------------------------------------------
// Test 4: phone input through on_message (aim touch update + release fires)
// ---------------------------------------------------------------------------
{
  timed("test4", () => {
    const h = setupMatch(42);
    try {
      let snap = null;
      for (let i = 0; i < 150; i += 1) {
        tickGame(h, 4);
        snap = JSON.parse(snapshotJson(h));
        if (snap.phase === "aim") break;
      }
      assert.ok(snap, "no snapshot captured");
      assert.equal(snap.phase, "aim", `expected aim phase, got ${snap.phase}`);

      const view1 = JSON.parse(viewJson(h, "p1"));
      const view2 = JSON.parse(viewJson(h, "p2"));
      const activePid = view1.view === "yourturn" ? "p1" : view2.view === "yourturn" ? "p2" : null;
      assert.ok(activePid, `no active human (p1=${view1.view}, p2=${view2.view})`);
      assert.equal(snap.activeAim.visible, false, "aim preview hidden before first drag");
      assert.equal(snap.activeAim.angle, 0, "hidden aim reports zero angle");
      assert.equal(snap.traj.length, 0, "no preview dots before first drag");

      const touch = { t: "aim", distance: 150, degree: 50, cancelled: false, touch: true };
      assert.equal(onMessage(h, activePid, touch), "");
      tickGame(h, 1);
      const aimSnap = JSON.parse(snapshotJson(h));
      assert.equal(aimSnap.phase, "aim");
      assert.equal(aimSnap.activeAim.visible, true);
      assert.ok(aimSnap.traj.length > 0, "trajectory dots missing while aiming");
      assert.ok(aimSnap.activeAim.power > 0, "aim power not applied");

      const release = {
        t: "aim",
        distance: 150,
        degree: 50,
        cancelled: false,
        touch: false,
      };
      assert.equal(onMessage(h, activePid, release), "");

      let sawFlight = false;
      let sawBullets = false;
      let firstFrameFxSounds = 0;
      for (let i = 0; i < 120; i += 1) {
        tickGame(h, 1);
        const frame = JSON.parse(snapshotJson(h));
        if (i === 0) {
          firstFrameFxSounds = frame.fx.length + frame.sounds.length;
          // Immediate second snapshot must see drained fx/sounds.
          const drained = JSON.parse(snapshotJson(h));
          assert.equal(drained.fx.length, 0, "fx not drained after firing");
          assert.equal(drained.sounds.length, 0, "sounds not drained after firing");
        }
        if (frame.phase === "flight" || frame.phase === "settle") sawFlight = true;
        if (frame.bullets.length > 0) sawBullets = true;
        if (sawFlight && (i > 2 || sawBullets)) break;
      }
      assert.ok(
        sawFlight || sawBullets,
        "aim release did not enter flight/settle or produce projectiles",
      );
      summary.push(
        `test4 phone aim input ok (active=${activePid}, flight=${sawFlight}, bullets=${sawBullets}, firstFxSounds=${firstFrameFxSounds}, ${since("test4").toFixed(0)}ms)`,
      );
    } finally {
      destroyGame(h);
    }
  });
}

// ---------------------------------------------------------------------------
// Test 5: zero-copy hoa_frame_bin + hoa_meta_json parity and memory stability
// ---------------------------------------------------------------------------
{
  timed("test5", () => {
    const PHASE_NAMES = ["countdown", "aim", "flight", "settle", "roundEnd", "matchEnd", "lobby"];
    const CAM_NAMES = ["global", "target", "follow", "blast"];
    const hBin = setupMatch(77);
    const hSnap = setupMatch(77);
    try {
      // Advance identically into aim phase
      for (let i = 0; i < 160; i += 1) {
        tickGame(hBin, 1);
        tickGame(hSnap, 1);
      }
      // Aim so trajectory dots and activeAim are populated
      const view1 = JSON.parse(viewJson(hBin, "p1"));
      const activePid = view1.view === "yourturn" ? "p1" : "p2";
      const aimMsg = { t: "aim", distance: 140, degree: 48, cancelled: false, touch: true };
      onMessage(hBin, activePid, aimMsg);
      onMessage(hSnap, activePid, aimMsg);
      tickGame(hBin, 1);
      tickGame(hSnap, 1);

      const compareFrames = (label) => {
        const snap = JSON.parse(snapshotJson(hSnap));
        // Copy frameBin into local array only for comparison after metaJson overwrites out buffer.
        const rawView = frameBin(hBin);
        assert.ok(rawView.buffer === ex.memory.buffer, `${label}: frameBin must be zero-copy view`);
        const f = new Float32Array(rawView);
        const meta = JSON.parse(metaJson(hBin));

        assert.equal(f[0], 1, `${label}: version`);
        assert.ok(f[1] > 0 && f[2] > 0, `${label}: revs positive`);
        const bodyCount = f[3];
        const charCount = f[4];
        const bulletCount = f[5];
        const fxCount = f[6];
        const trajCount = f[7];
        assert.equal(
          f.length,
          32 + bodyCount * 11 + charCount * 8 + bulletCount * 7 + fxCount * 5 + trajCount * 2,
          `${label}: exact float length`,
        );
        assert.equal(bodyCount, snap.bodies.length, `${label}: bodyCount`);
        assert.equal(charCount, snap.chars.length, `${label}: charCount`);
        assert.equal(bulletCount, snap.bullets.length, `${label}: bulletCount`);
        assert.equal(fxCount, snap.fx.length, `${label}: fxCount`);
        assert.equal(trajCount, snap.traj.length, `${label}: trajCount`);
        assert.equal(PHASE_NAMES[f[10]], snap.phase, `${label}: phase`);
        assert.equal(f[11], snap.activeTeam, `${label}: activeTeam`);
        assert.equal(CAM_NAMES[f[13]], snap.cam.mode, `${label}: cam.mode`);
        assert.ok(Math.abs(f[14] - snap.cam.x) < 0.02, `${label}: cam.x`);
        assert.ok(Math.abs(f[15] - snap.cam.y) < 0.02, `${label}: cam.y`);
        assert.ok(Math.abs(f[16] - snap.cam.zoom) < 0.01, `${label}: cam.zoom`);
        const flags = f[12];
        assert.equal(Boolean(flags & 1), Boolean(snap.paused), `${label}: paused`);
        assert.equal(Boolean(flags & 4), Boolean(snap.sidesFlipped), `${label}: sidesFlipped`);
        assert.equal(Boolean(flags & 8), Boolean(snap.triggerHint), `${label}: triggerHint`);
        assert.equal(Boolean(flags & 16), Boolean(snap.canKamikaze), `${label}: canKamikaze`);
        assert.equal(Boolean(flags & 32), Boolean(snap.cam.pip), `${label}: camPip`);
        assert.equal(Boolean(flags & 64), Boolean(snap.activeAim.visible), `${label}: aimVisible`);
        assert.equal(Boolean(flags & 256), snap.sounds.length > 0, `${label}: hasSoundEvents`);
        assert.equal(f[29], snap.scoreA, `${label}: scoreA`);
        assert.equal(f[30], snap.scoreB, `${label}: scoreB`);
        assert.equal(f[31], snap.round, `${label}: round`);

        // Field-for-field bodies parity
        let off = 32;
        for (let i = 0; i < bodyCount; i += 1) {
          const row = snap.bodies[i];
          for (let j = 0; j < 11; j += 1) {
            assert.ok(
              Math.abs(f[off + j] - row[j]) < 0.02,
              `${label}: body[${i}][${j}] ${f[off + j]} vs ${row[j]}`,
            );
          }
          off += 11;
        }
        // Field-for-field chars parity
        for (let i = 0; i < charCount; i += 1) {
          const row = snap.chars[i];
          for (let j = 0; j < 8; j += 1) {
            assert.ok(
              Math.abs(f[off + j] - row[j]) < 0.02,
              `${label}: char[${i}][${j}] ${f[off + j]} vs ${row[j]}`,
            );
          }
          off += 8;
        }
        // Field-for-field bullets parity
        for (let i = 0; i < bulletCount; i += 1) {
          const row = snap.bullets[i];
          for (let j = 0; j < 7; j += 1) {
            assert.ok(
              Math.abs(f[off + j] - row[j]) < 0.02,
              `${label}: bullet[${i}][${j}] ${f[off + j]} vs ${row[j]}`,
            );
          }
          off += 7;
        }
        // Field-for-field fx parity
        for (let i = 0; i < fxCount; i += 1) {
          const row = snap.fx[i];
          for (let j = 0; j < 5; j += 1) {
            assert.ok(
              Math.abs(f[off + j] - row[j]) < 0.02,
              `${label}: fx[${i}][${j}] ${f[off + j]} vs ${row[j]}`,
            );
          }
          off += 5;
        }
        // Field-for-field traj parity
        for (let i = 0; i < trajCount; i += 1) {
          const pt = snap.traj[i];
          assert.ok(Math.abs(f[off] - pt[0]) < 0.02, `${label}: traj[${i}].x`);
          assert.ok(Math.abs(f[off + 1] - pt[1]) < 0.02, `${label}: traj[${i}].y`);
          off += 2;
        }
        // Meta JSON parity
        assert.equal(meta.t, "meta");
        assert.equal(meta.phase, snap.phase);
        assert.equal(meta.room, snap.room);
        assert.equal(meta.weaponId, snap.weaponId);
        assert.equal(meta.activeCharId, snap.activeCharId);
        assert.deepEqual(meta.banner, snap.banner);
        assert.deepEqual(meta.teams, snap.teams);
        assert.deepEqual(meta.sounds, snap.sounds);
      };

      compareFrames("aim");

      // Fire and compare during active flight with bullets + fx + sounds
      const fireMsg = { t: "aim", distance: 140, degree: 48, cancelled: false, touch: false };
      onMessage(hBin, activePid, fireMsg);
      onMessage(hSnap, activePid, fireMsg);
      tickGame(hBin, 2);
      tickGame(hSnap, 2);
      compareFrames("flight");

      // Invalid handles return empty safely
      assert.equal(frameBin(987654321).length, 0);
      assert.equal(metaJson(987654321), "");

      // 3,000 zero-copy frameBin calls keep WASM linear memory completely flat
      for (let i = 0; i < 100; i += 1) frameBin(hBin);
      const memBefore = ex.memory.buffer.byteLength;
      const t0 = performance.now();
      for (let i = 0; i < 3000; i += 1) {
        const view = frameBin(hBin);
        assert.equal(view[0], 1);
      }
      const binMs = performance.now() - t0;
      const memAfter = ex.memory.buffer.byteLength;
      assert.equal(memAfter, memBefore, `frameBin grew WASM memory: ${memBefore} -> ${memAfter}`);

      summary.push(
        `test5 frameBin+metaJson parity & 3000-frame flat memory ok (${binMs.toFixed(0)}ms, mem=${memAfter}B, ${since("test5").toFixed(0)}ms)`,
      );
    } finally {
      destroyGame(hBin);
      destroyGame(hSnap);
    }
  });

  // -------------------------------------------------------------------------
  // Test 6: Full binary ABI round-trip (layouts.bin, configure_bin, on_msg_bin,
  //         lobby_bin, view_bin, meta_bin) + 3000-cycle flat memory
  // -------------------------------------------------------------------------
  timed("test6", () => {
    const withBytes = (bytes, fn) => {
      const allocSize = Math.max(1, bytes.byteLength);
      const ptr = Math.trunc(Number(ex.blood_alloc(allocSize, 1)));
      assert.ok(ptr > 0, "blood_alloc failed");
      try {
        if (bytes.byteLength > 0) {
          new Uint8Array(ex.memory.buffer, ptr, bytes.byteLength).set(bytes);
        }
        return fn(ptr, bytes.byteLength);
      } finally {
        ex.blood_free(ptr, allocSize, 1);
      }
    };
    const withStrAndBytes = (s, bytes, fn) => {
      const sb = encoder.encode(s);
      const sa = Math.max(1, sb.byteLength);
      const ba = Math.max(1, bytes.byteLength);
      const sp = Math.trunc(Number(ex.blood_alloc(sa, 1)));
      const bp = Math.trunc(Number(ex.blood_alloc(ba, 1)));
      assert.ok(sp > 0 && bp > 0, "blood_alloc failed");
      try {
        if (sb.byteLength > 0) new Uint8Array(ex.memory.buffer, sp, sb.byteLength).set(sb);
        if (bytes.byteLength > 0) new Uint8Array(ex.memory.buffer, bp, bytes.byteLength).set(bytes);
        return fn(sp, sb.byteLength, bp, bytes.byteLength);
      } finally {
        ex.blood_free(bp, ba, 1);
        ex.blood_free(sp, sa, 1);
      }
    };
    const readOutBytes = (n) => {
      const len = Math.trunc(Number(n));
      if (len <= 0) return new Uint8Array(0);
      const ptr = Math.trunc(Number(ex.hoa_out_ptr()));
      return new Uint8Array(ex.memory.buffer, ptr, len).slice();
    };

    const h = createGame(99);
    try {
      const cfgBytes = encodeConfigureBin("BIN1", "https://hoa.ukg.one", "https://hoa.ukg.one");
      assert.equal(
        Number(withBytes(cfgBytes, (p, l) => ex.hoa_configure_bin(h, p, l))),
        1,
        "hoa_configure_bin failed",
      );

      const layoutsBinPath = path.join(path.dirname(OPTS.layoutsDir), "layouts.bin");
      if (fs.existsSync(layoutsBinPath)) {
        const lbytes = new Uint8Array(fs.readFileSync(layoutsBinPath));
        const loaded = Math.trunc(
          Number(withBytes(lbytes, (p, l) => ex.hoa_load_layouts_bin(h, p, l))),
        );
        assert.ok(loaded >= 9, `expected >= 9 layouts from layouts.bin, got ${loaded}`);
      }

      addPlayer(h, "p1", "Alice");
      addPlayer(h, "p2", "Bob");
      assert.equal(
        Number(
          withStrAndBytes("p1", encodeClientMsg({ t: "join_team", team: 0 }), (sp, sl, mp, ml) =>
            ex.hoa_on_msg_bin(h, sp, sl, mp, ml),
          ),
        ),
        1,
      );
      assert.equal(
        Number(
          withStrAndBytes("p2", encodeClientMsg({ t: "join_team", team: 1 }), (sp, sl, mp, ml) =>
            ex.hoa_on_msg_bin(h, sp, sl, mp, ml),
          ),
        ),
        1,
      );

      const lobbyBytes = readOutBytes(ex.hoa_lobby_bin(h));
      const lobby = decodeLobbyBin(lobbyBytes);
      assert.ok(lobby, "decodeLobbyBin failed");
      assert.equal(lobby.room, "BIN1");
      assert.equal(lobby.canStart, true);
      assert.equal(lobby.players.length, 2);

      const viewBytes = readOutBytes(withEncoded("p1", (p, l) => ex.hoa_view_bin(h, p, l)));
      const view = decodeViewBin(viewBytes);
      assert.ok(view, "decodeViewBin failed");
      assert.equal(view.view, "lobby");
      assert.equal(view.team, 0);
      assert.equal(view.nickname, "Alice");

      // Start game via OP_START_GAME (1 byte)
      assert.equal(
        Number(
          withStrAndBytes("p1", new Uint8Array([OP_START_GAME]), (sp, sl, mp, ml) =>
            ex.hoa_on_msg_bin(h, sp, sl, mp, ml),
          ),
        ),
        1,
      );
      for (let i = 0; i < 200; i += 1) tickGame(h, 1);

      const metaBytes = readOutBytes(ex.hoa_meta_bin(h));
      const meta = decodeMetaBin(metaBytes);
      assert.ok(meta, "decodeMetaBin failed");
      assert.equal(meta.room, "BIN1");
      assert.equal(meta.phase, "aim");
      assert.equal(meta.teams.length, 2);

      // 3,000-cycle binary ABI loop: WASM linear memory must stay completely flat
      const warmAim = encodeClientMsg({
        t: "aim",
        degree: 45,
        distance: 110,
        touch: true,
        cancelled: false,
      });
      for (let i = 0; i < 100; i += 1) {
        withStrAndBytes("p1", warmAim, (sp, sl, mp, ml) => ex.hoa_on_msg_bin(h, sp, sl, mp, ml));
        ex.hoa_frame_bin(h);
        ex.hoa_meta_bin(h);
        ex.hoa_lobby_bin(h);
        withEncoded("p1", (p, l) => ex.hoa_view_bin(h, p, l));
      }
      const memBefore = ex.memory.buffer.byteLength;
      const t0 = performance.now();
      for (let i = 0; i < 3000; i += 1) {
        withStrAndBytes("p1", warmAim, (sp, sl, mp, ml) => ex.hoa_on_msg_bin(h, sp, sl, mp, ml));
        assert.ok(Number(ex.hoa_frame_bin(h)) >= 128);
        assert.ok(Number(ex.hoa_meta_bin(h)) >= 19);
        assert.ok(Number(ex.hoa_lobby_bin(h)) >= 10);
        assert.ok(Number(withEncoded("p1", (p, l) => ex.hoa_view_bin(h, p, l))) >= 12);
      }
      const cycleMs = performance.now() - t0;
      const memAfter = ex.memory.buffer.byteLength;
      assert.equal(
        memAfter,
        memBefore,
        `binary ABI 3000-cycle grew WASM memory: ${memBefore} -> ${memAfter}`,
      );

      summary.push(
        `test6 binary ABI round-trip & 3000-cycle flat memory ok (${cycleMs.toFixed(0)}ms, mem=${memAfter}B, lobby=${lobbyBytes.byteLength}B, view=${viewBytes.byteLength}B, meta=${metaBytes.byteLength}B, ${since("test6").toFixed(0)}ms)`,
      );
    } finally {
      destroyGame(h);
    }
  });
}

console.log("PASS wasm-core tests");
for (const line of summary) console.log(`  ${line}`);
console.log(
  `  total ${[...timings.values()].reduce((a, b) => a + b, 0).toFixed(0)}ms; memory ${ex.memory.buffer.byteLength} bytes`,
);
