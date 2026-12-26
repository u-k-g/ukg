import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ROOM_ALPHABET,
  chooseRoomCode,
  generateRoomCode,
  isReplacedClose,
  normalizeClientKey,
  normalizeRoomCode,
  shouldAcceptRtcStart,
  withRoomParam,
} from "../src/host-session";
import {
  CLIENT_KEY_STORAGE,
  RttTracker,
  SEQ_STORAGE,
  SeqCounter,
  chooseOutgoingEnvelope,
  evaluatePong,
  generateClientKey,
  getRtcEnabled,
  loadOrCreateClientKey,
  makeSessionPrefix,
  normalizeRoomCodeParam,
  webRtcAvailable,
} from "../src/net";
import { WasmGameCore, loadWasmGameCore } from "../src/wasm-core";

test("room alphabet is unambiguous and 5-character codes use only it", () => {
  assert.equal(ROOM_ALPHABET, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789");
  assert.equal(new Set(ROOM_ALPHABET).size, ROOM_ALPHABET.length);
  for (const confusing of ["O", "0", "I", "1"]) {
    assert.equal(ROOM_ALPHABET.includes(confusing), false, `excludes ${confusing}`);
  }
  assert.equal(
    generateRoomCode(() => 0),
    "AAAAA",
  );
  assert.equal(
    generateRoomCode(() => 0.999999),
    "99999",
  );
  let seed = 1234567;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let i = 0; i < 50; i++) {
    const code = generateRoomCode(rnd);
    assert.equal(code.length, 5);
    for (const ch of code) assert.ok(ROOM_ALPHABET.includes(ch));
  }
});

test("room code resolution validates 4-12 alnum and uppercases", () => {
  assert.equal(normalizeRoomCode("abcd"), "ABCD");
  assert.equal(normalizeRoomCode("  q7x2  "), "Q7X2");
  assert.equal(normalizeRoomCode("ABCDEFGHIJKL"), "ABCDEFGHIJKL");
  assert.equal(normalizeRoomCode("abc"), null, "too short");
  assert.equal(normalizeRoomCode("ABCDEFGHIJKLM"), null, "too long");
  assert.equal(normalizeRoomCode("AB-CD"), null, "punctuation rejected");
  assert.equal(normalizeRoomCode(""), null);
  assert.equal(normalizeRoomCode(null), null);
  assert.equal(normalizeRoomCode(undefined), null);

  assert.equal(chooseRoomCode("?room=abcd"), "ABCD");
  assert.equal(chooseRoomCode("?foo=1&room=Q7X2"), "Q7X2");
  assert.equal(
    chooseRoomCode("?room=ab", () => 0),
    "AAAAA",
  );
  assert.equal(
    chooseRoomCode("?room=bad-room", () => 0),
    "AAAAA",
  );
  assert.equal(
    chooseRoomCode("?room=ABCDEFGHIJKLM", () => 0),
    "AAAAA",
  );
  assert.equal(
    chooseRoomCode("", () => 0),
    "AAAAA",
  );
});

test("withRoomParam sets room and preserves other query params", () => {
  assert.equal(withRoomParam("", "ABCDE"), "?room=ABCDE");
  assert.equal(withRoomParam("?room=OLD", "NEW2"), "?room=NEW2");
  const built = withRoomParam("?foo=bar&x=1&room=OLD", "Q7X2");
  const params = new URLSearchParams(built);
  assert.equal(params.get("room"), "Q7X2");
  assert.equal(params.get("foo"), "bar");
  assert.equal(params.get("x"), "1");
  assert.equal(params.getAll("room").length, 1);
  assert.equal(withRoomParam("?room=AAA", "BBB").includes("fixture"), false);
});

test("chooseOutgoingEnvelope pure send decisions for ws, aim and ctrl", () => {
  const ping = { t: "ping" as const, ts: 100 };
  assert.deepEqual(chooseOutgoingEnvelope(ping, 1, "s:1", true), {
    transport: "ws",
    message: ping,
  });

  const rtc = { t: "rtc-start" };
  assert.deepEqual(chooseOutgoingEnvelope(rtc, 1, "s:1", true), {
    transport: "ws",
    message: rtc,
  });

  const aim = { t: "aim", distance: 10, degree: 20, cancelled: false, touch: true };
  const aimP2p = chooseOutgoingEnvelope(aim, 7, "s:1", true);
  assert.equal(aimP2p.transport, "aim");
  assert.deepEqual(aimP2p.message, { ...aim, seq: 7 });
  assert.equal("seq" in aim, false, "input is not mutated");
  const aimWs = chooseOutgoingEnvelope(aim, 7, "s:1", false);
  assert.equal(aimWs.transport, "ws");
  assert.deepEqual(aimWs.message, { ...aim, seq: 7 });

  const ctrl = { t: "trigger" };
  const ctrlP2p = chooseOutgoingEnvelope(ctrl, 0, "abc:2", true);
  assert.equal(ctrlP2p.transport, "ctrl");
  assert.deepEqual(ctrlP2p.message, { t: "trigger", msgId: "abc:2" });
  const ctrlWs = chooseOutgoingEnvelope(ctrl, 0, "abc:2", false);
  assert.equal(ctrlWs.transport, "ws");
  assert.deepEqual(ctrlWs.message, { t: "trigger", msgId: "abc:2" });

  // Internal or pre-stamped messages bypass envelope stamping and go WS.
  const stamped = { t: "join_team", team: 0, msgId: "old:1" };
  const stampedOut = chooseOutgoingEnvelope(stamped, 0, "new:2", true);
  assert.equal(stampedOut.transport, "ws");
  assert.equal(stampedOut.message, stamped);
  assert.equal(stampedOut.message.msgId, "old:1");
  const withSeq = { t: "aim", seq: 3 };
  assert.equal(chooseOutgoingEnvelope(withSeq, 9, "s:1", true).transport, "ws");
  const internal = { t: "__internal" };
  assert.equal(chooseOutgoingEnvelope(internal, 0, "s:1", true).transport, "ws");
});

test("net helper flags: rtc=off param and Node runtime guard", () => {
  assert.equal(getRtcEnabled(""), true);
  assert.equal(getRtcEnabled("?room=HOME"), true);
  assert.equal(getRtcEnabled("?rtc=off"), false);
  assert.equal(getRtcEnabled("?room=HOME&rtc=off"), false);
  assert.equal(getRtcEnabled("?rtc=on"), true);

  assert.equal(normalizeRoomCodeParam("abcd"), "ABCD");
  assert.equal(normalizeRoomCodeParam("q7x2"), "Q7X2");
  assert.equal(normalizeRoomCodeParam("ab"), "HOME");
  assert.equal(normalizeRoomCodeParam("bad-room"), "HOME");
  assert.equal(normalizeRoomCodeParam(null), "HOME");

  // In Node there is no window/RTCPeerConnection: capability check is safe.
  assert.equal(webRtcAvailable(), false);

  const prefix = makeSessionPrefix(() => 0);
  assert.equal(prefix, "aaaaaaaa");
  assert.equal(prefix.length, 8);
  const randomPrefix = makeSessionPrefix();
  assert.match(randomPrefix, /^[a-z0-9]{8}$/);
});

function makeFakeWasm() {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const state = {
    ctorCalls: 0,
    createdSeed: -1,
    destroyedHandle: -1,
    handle: 7,
    bump: 32768,
    outPtr: 4096,
    outLen: 0,
    loads: 0,
    tickSteps: 0,
    lastConfigure: "",
    lastMessage: null as { playerId: string; json: string } | null,
    added: [] as Array<[string, string]>,
    removed: [] as string[],
    log: [] as string[],
    allocs: [] as Array<{ ptr: number; size: number; align: number }>,
    frees: [] as Array<{ ptr: number; size: number; align: number }>,
  };
  const readStr = (ptr: number, len: number): string =>
    len > 0 ? decoder.decode(new Uint8Array(memory.buffer, ptr, len)) : "";
  const writeOut = (text: string): number => {
    const bytes = encoder.encode(text);
    if (bytes.length > 0) {
      new Uint8Array(memory.buffer, state.outPtr, bytes.length).set(bytes);
    }
    state.outLen = bytes.length;
    return bytes.length;
  };
  const exports = {
    memory,
    __wasm_call_ctors() {
      state.ctorCalls++;
      state.log.push("ctors");
    },
    blood_alloc(size: number, align: number) {
      state.log.push("alloc");
      const ptr = state.bump;
      state.bump += Math.max(1, size);
      state.allocs.push({ ptr, size, align });
      return ptr;
    },
    blood_free(ptr: number, size: number, align: number) {
      state.log.push("free");
      state.frees.push({ ptr, size, align });
    },
    hoa_create(seed: number) {
      state.log.push("create");
      state.createdSeed = seed;
      return state.handle;
    },
    hoa_destroy(h: number) {
      state.log.push("destroy");
      state.destroyedHandle = h;
      return 1;
    },
    hoa_configure_bin(h: number, ptr: number, len: number) {
      state.log.push("configure_bin");
      const bytes = new Uint8Array(memory.buffer, ptr, len);
      const dec = new TextDecoder();
      let pos = 0;
      const str8 = () => {
        const l = bytes[pos++] ?? 0;
        const s = dec.decode(bytes.subarray(pos, pos + l));
        pos += l;
        return s;
      };
      state.lastConfigure = JSON.stringify({
        room: str8(),
        publicOrigin: str8(),
        lanOrigin: str8(),
      });
      return h === state.handle ? 1 : 0;
    },
    hoa_load_layouts_bin(h: number, ptr: number, len: number) {
      state.log.push("load_layouts_bin");
      void h;
      const bytes = new Uint8Array(memory.buffer, ptr, len);
      state.loads = len >= 8 ? new DataView(bytes.buffer, ptr, len).getUint16(6, true) : 0;
      return state.loads;
    },
    hoa_configure(h: number, ptr: number, len: number) {
      state.log.push("configure");
      state.lastConfigure = readStr(ptr, len);
      return h === state.handle ? 1 : 0;
    },
    hoa_load_layouts(h: number, ptr: number, len: number) {
      state.log.push("load_layouts");
      void h;
      const parsed = JSON.parse(readStr(ptr, len)) as Record<string, string>;
      state.loads = Object.keys(parsed).length;
      return state.loads;
    },
    hoa_tick(h: number, steps: number) {
      state.log.push("tick");
      void h;
      state.tickSteps += steps;
    },
    hoa_on_message(h: number, pidPtr: number, pidLen: number, msgPtr: number, msgLen: number) {
      state.log.push("on_message");
      void h;
      const playerId = readStr(pidPtr, pidLen);
      const json = readStr(msgPtr, msgLen);
      state.lastMessage = { playerId, json };
      if (json.includes('"ping"')) return writeOut(JSON.stringify({ t: "pong", ts: 9 }));
      return 0;
    },
    hoa_add_player(h: number, idPtr: number, idLen: number, namePtr: number, nameLen: number) {
      state.log.push("add_player");
      void h;
      state.added.push([readStr(idPtr, idLen), readStr(namePtr, nameLen)]);
      return 1;
    },
    hoa_remove_player(h: number, idPtr: number, idLen: number) {
      state.log.push("remove_player");
      void h;
      state.removed.push(readStr(idPtr, idLen));
      return 1;
    },
    hoa_lobby_json(h: number) {
      state.log.push("lobby");
      void h;
      return writeOut(JSON.stringify({ t: "lobby", room: "X" }));
    },
    hoa_view_json(h: number, pidPtr: number, pidLen: number) {
      state.log.push("view");
      void h;
      const pid = readStr(pidPtr, pidLen);
      return writeOut(JSON.stringify({ t: "view", view: "lobby", pid }));
    },
    hoa_snapshot_json(h: number) {
      state.log.push("snapshot");
      void h;
      return writeOut(JSON.stringify({ t: "snapshot", fx: [] }));
    },
    hoa_out_ptr() {
      state.log.push("out_ptr");
      return state.outPtr;
    },
    hoa_out_len() {
      state.log.push("out_len");
      return state.outLen;
    },
  };
  const instance = { exports } as unknown as WebAssembly.Instance;
  return { instance, memory, state };
}

test("replaced screen close code/reason detection", () => {
  assert.equal(isReplacedClose(4001, "replaced", false), true);
  assert.equal(isReplacedClose(4000, "replaced", false), true);
  assert.equal(isReplacedClose(1000, "normal", true), true, "sticky replaced flag");
  assert.equal(isReplacedClose(1000, "normal", false), false);
  assert.equal(isReplacedClose(1006, "", false), false);
});

test("shouldAcceptRtcStart ignores open and fresh connecting links, allows stale/failed", () => {
  assert.equal(shouldAcceptRtcStart(undefined, 0), true);
  assert.equal(shouldAcceptRtcStart("new", 0), true);
  assert.equal(shouldAcceptRtcStart("failed", 0), true);
  assert.equal(shouldAcceptRtcStart("closed", 0), true);
  assert.equal(shouldAcceptRtcStart("open", 99999), false);
  assert.equal(shouldAcceptRtcStart("connecting", 2999), false);
  assert.equal(shouldAcceptRtcStart("connecting", 3000), false);
  assert.equal(shouldAcceptRtcStart("connecting", 3001), true);
});

test("client key persists in storage and seq counter stays monotonic across reload", () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
  const key = loadOrCreateClientKey(storage, () => "12345678-aaaa-bbbb-cccc-1234567890ab");
  assert.match(key, /^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(normalizeClientKey(key), key);
  assert.equal(
    loadOrCreateClientKey(storage, () => "different-uuid-value-000000"),
    key,
  );
  assert.equal(map.get(CLIENT_KEY_STORAGE), key);
  assert.equal(normalizeClientKey("bad key!"), null);
  assert.equal(normalizeClientKey("abc"), null, "too short");
  assert.match(generateClientKey(), /^k_/);

  const c1 = new SeqCounter(storage);
  assert.equal(c1.next(), 1);
  assert.equal(c1.next(), 2);
  assert.equal(map.get(SEQ_STORAGE), "2");
  // Simulated page reload / new Net instance reads persisted value.
  const c2 = new SeqCounter(storage);
  assert.equal(c2.next(), 3);
  assert.equal(c2.peek(), 3);
  // No storage available still monotonic in memory.
  const c3 = new SeqCounter(null);
  assert.equal(c3.next(), 1);
  assert.equal(c3.next(), 2);
});

test("WS RTT pong validation rejects outliers and tracker uses median of last 3", () => {
  assert.equal(evaluatePong({ t: "pong", ts: 100 }, 100, 120), 20);
  assert.equal(evaluatePong({ t: "pong", ts: 99 }, 100, 120), null, "mismatched ts ignored");
  assert.equal(evaluatePong({ t: "pong" }, 100, 120), null, "missing ts ignored");
  assert.equal(evaluatePong({ t: "pong", ts: "100" }, 100, 120), null, "non-numeric ts ignored");
  assert.equal(evaluatePong({ t: "pong", ts: 100 }, null, 120), null, "no outstanding ping");
  assert.equal(evaluatePong({ t: "pong", ts: 100 }, 100, 2000), null, "pong older than 1500ms");
  assert.equal(evaluatePong({ t: "pong", ts: 100 }, 100, 50), null, "negative sample ignored");

  const tracker = new RttTracker();
  assert.equal(tracker.current(), null);
  assert.equal(tracker.push(457.9), 457.9);
  assert.equal(tracker.push(22), (22 + 457.9) / 2);
  assert.equal(tracker.push(28), 28, "median of [457.9, 22, 28] rejects the spike");
  assert.equal(tracker.push(24), 24, "median of last 3 [22, 28, 24]");
  assert.equal(tracker.push(2000), 24, "outlier >1500ms ignored");
  assert.equal(tracker.push(-5), 24, "negative ignored");
  tracker.reset();
  assert.equal(tracker.current(), null);
});

test("WasmGameCore passes UTF-8 strings, reads out buffer before free, and closes cleanly", () => {
  const fake = makeFakeWasm();
  const core = new WasmGameCore(fake.instance, { seed: 42 });
  assert.equal(fake.state.ctorCalls, 1);
  assert.equal(fake.state.createdSeed, 42);

  core.configure({
    room: "Q7X2",
    publicOrigin: "https://hoa.test",
    lanOrigin: "http://127.0.0.1:8787",
  });
  assert.deepEqual(JSON.parse(fake.state.lastConfigure), {
    room: "Q7X2",
    publicOrigin: "https://hoa.test",
    lanOrigin: "http://127.0.0.1:8787",
  });
  const fakeLayoutsBin = new Uint8Array([0x48, 0x4f, 0x41, 0x4c, 1, 0, 2, 0, 0, 0, 0, 0]);
  assert.equal(core.loadLayoutsBin(fakeLayoutsBin), 2);
  assert.throws(() => core.loadLayouts({ a: "{}" }), /loadLayoutsBin/);
  core.tick(3);
  assert.equal(fake.state.tickSteps, 3);
  core.tick(0);
  assert.equal(fake.state.tickSteps, 3, "zero steps skipped");
  core.addPlayer("p1", "Alice");
  core.removePlayer("p1");
  assert.deepEqual(fake.state.added, [["p1", "Alice"]]);
  assert.deepEqual(fake.state.removed, ["p1"]);

  // onMessage: two string allocations, result read before freeing both buffers.
  fake.state.log.length = 0;
  const pong = core.onMessage("p1", JSON.stringify({ t: "ping", ts: 9 }));
  assert.equal(pong, JSON.stringify({ t: "pong", ts: 9 }));
  assert.deepEqual(fake.state.lastMessage, { playerId: "p1", json: '{"t":"ping","ts":9}' });
  assert.deepEqual(fake.state.log, [
    "alloc",
    "alloc",
    "on_message",
    "out_ptr",
    "out_len",
    "free",
    "free",
  ]);

  // viewJson: string allocation, result read before free.
  fake.state.log.length = 0;
  const view = core.viewJson("p1");
  assert.equal(view, JSON.stringify({ t: "view", view: "lobby", pid: "p1" }));
  assert.deepEqual(fake.state.log, ["alloc", "view", "out_ptr", "out_len", "free"]);

  // lobby + snapshot read shared out buffer without allocations.
  fake.state.log.length = 0;
  assert.equal(core.lobbyJson(), JSON.stringify({ t: "lobby", room: "X" }));
  assert.deepEqual(fake.state.log, ["lobby", "out_ptr", "out_len"]);
  fake.state.log.length = 0;
  assert.equal(core.snapshotJson(), JSON.stringify({ t: "snapshot", fx: [] }));
  assert.deepEqual(fake.state.log, ["snapshot", "out_ptr", "out_len"]);

  // Empty strings still allocate one byte and free with the same size.
  core.addPlayer("", "");
  assert.deepEqual(fake.state.added.at(-1), ["", ""]);

  // Every allocation was freed exactly once with matching pointer, size, align.
  assert.equal(fake.state.allocs.length, fake.state.frees.length);
  const allocByPtr = new Map(fake.state.allocs.map((a) => [a.ptr, a]));
  assert.equal(new Set(fake.state.frees.map((f) => f.ptr)).size, fake.state.frees.length);
  for (const freed of fake.state.frees) {
    assert.deepEqual(freed, allocByPtr.get(freed.ptr));
  }

  core.close();
  assert.equal(fake.state.destroyedHandle, 7);
  const destroyCount = fake.state.log.filter((x) => x === "destroy").length;
  core.close();
  assert.equal(fake.state.log.filter((x) => x === "destroy").length, destroyCount);
  assert.throws(() => core.lobbyJson(), /closed/);
});

test("loadWasmGameCore supports injected instances, seed, and clear fetch failures", async () => {
  const fake = makeFakeWasm();
  const core = await loadWasmGameCore("/custom/game-core.wasm", {
    instance: fake.instance,
    seed: 99,
  });
  assert.equal(fake.state.createdSeed, 99);
  core.close();

  const badMissingExport = { exports: { memory: new WebAssembly.Memory({ initial: 1 }) } };
  assert.throws(
    () => new WasmGameCore(badMissingExport as unknown as WebAssembly.Instance),
    /missing export: blood_alloc/,
  );

  await assert.rejects(
    () =>
      loadWasmGameCore("/missing.wasm", {
        fetchImpl: (async () =>
          ({ ok: false, status: 404 }) as unknown as Response) as unknown as typeof fetch,
      }),
    /404/,
  );
});
