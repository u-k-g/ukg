#!/usr/bin/env node
// Node 24 ESM tests for THE HOA game-core.wasm ABI (WEB-ARCHITECTURE.md section 1).
// Pure Node built-ins, zero dependencies. Run with:
//   node apps/hoa/tests/wasm-core.test.mjs --wasm <path> --layouts-dir <dir>

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  "hoa_load_layouts",
  "hoa_tick",
  "hoa_on_message",
  "hoa_add_player",
  "hoa_remove_player",
  "hoa_lobby_json",
  "hoa_view_json",
  "hoa_snapshot_json",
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
  assert.equal(
    Object.keys(bundle).length,
    15,
    `expected 15 layout JSON files in ${OPTS.layoutsDir}`,
  );
  return bundle;
}

const layoutBundle = loadLayoutBundle();

function setupMatch(seed, room = "TEST") {
  const h = createGame(seed);
  configureGame(h, { room, publicOrigin: "https://hoa.ukg.one", lanOrigin: "https://hoa.ukg.one" });
  const loaded = loadLayouts(h, layoutBundle);
  assert.equal(loaded, 15, `hoa_load_layouts returned ${loaded}`);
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
      assert.equal(lobby.layouts.teamA, "split-level");
      assert.equal(lobby.layouts.teamB, "mansion");
      assert.equal(lobby.layouts.central, "driveway-ramp");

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

console.log("PASS wasm-core tests");
for (const line of summary) console.log(`  ${line}`);
console.log(
  `  total ${[...timings.values()].reduce((a, b) => a + b, 0).toFixed(0)}ms; memory ${ex.memory.buffer.byteLength} bytes`,
);
