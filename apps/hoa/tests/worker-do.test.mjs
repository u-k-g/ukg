// HoaRoom Durable Object unit tests with mock sockets, plus a real workerd
// runtime test over loopback WebSockets.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect as netConnect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function makeTempDir(prefix) {
  const base = "/var/tmp/opencode/hoa-w4-worker";
  try {
    mkdirSync(base, { recursive: true });
    return mkdtempSync(join(base, prefix));
  } catch {
    return mkdtempSync(join(tmpdir(), prefix));
  }
}

const root = join(import.meta.dirname, "..");
const bundleDir = makeTempDir("do-bundle-");
const bundleOut = join(bundleDir, "worker.mjs");
const bundleRes = await Bun.build({
  entrypoints: [join(root, "worker", "index.ts")],
  outdir: bundleDir,
  naming: "worker.mjs",
  format: "esm",
  target: "browser",
});
if (!bundleRes.success) {
  throw new AggregateError(bundleRes.logs, "Failed to bundle worker/index.ts");
}
const { HoaRoom } = await import(pathToFileURL(bundleOut).href);

after(() => {
  rmSync(bundleDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Mock Durable Object socket plumbing for unit tests
// ---------------------------------------------------------------------------

import {
  OP_HOST_OFFLINE,
  OP_INIT,
  OP_PEER_JOIN,
  OP_PEER_LEAVE,
  OP_PING,
  OP_PONG,
  OP_REHELLO,
  OP_RELAY_FROM,
  OP_REPLACED,
  OP_WAITING_HOST,
  decodeClientMsg,
  decodeDoInit,
  decodePeerEvent,
  decodeRelayWithId,
  decodeServerMsg,
  encodeClientMsg,
  encodePing,
  encodeRelayAll,
  encodeRelayTo,
  encodeServerMsg,
  toBytes,
} from "../src/wire.ts";

function decodeDoFrame(raw) {
  const bytes = toBytes(raw);
  if (bytes.byteLength < 1) return null;
  const op = bytes[0];
  if (op === OP_REPLACED) return { t: "__replaced" };
  if (op === OP_REHELLO) return { t: "__rehello" };
  if (op === OP_WAITING_HOST) return { t: "__waiting_host" };
  if (op === OP_HOST_OFFLINE) return { t: "__host_offline" };
  if (op === OP_PEER_JOIN) return { t: "__peer_join", id: decodePeerEvent(bytes) };
  if (op === OP_PEER_LEAVE) return { t: "__peer_leave", id: decodePeerEvent(bytes) };
  if (op === OP_INIT) {
    const init = decodeDoInit(bytes);
    return init ? { t: "__init", controllers: init.controllers, room: init.room } : null;
  }
  if (op === OP_RELAY_FROM) {
    const rel = decodeRelayWithId(bytes);
    if (!rel) return null;
    const data = decodeClientMsg(rel.inner);
    return { t: "__from", id: rel.id, data };
  }
  if (op === OP_PONG) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { t: "pong", ts: dv.getFloat64(1, true) };
  }
  return decodeServerMsg(bytes) ?? decodeClientMsg(bytes);
}

function encodeDoInput(msg) {
  if (msg.t === "__to") {
    const inner = encodeServerMsg(msg.data);
    if (msg.to === "*") return encodeRelayAll(inner);
    return encodeRelayTo(String(msg.to), inner);
  }
  if (msg.t === "ping") return encodePing(OP_PING, Number(msg.ts ?? 0));
  return encodeClientMsg(msg);
}

class MockWebSocket {
  constructor() {
    this.readyState = 1;
    this.sent = [];
    this.closeCalls = [];
    this.attachment = undefined;
  }
  send(data) {
    if (this.readyState !== 1) throw new Error("socket not open");
    const u8 = toBytes(data).slice();
    this.sent.push(u8);
  }
  close(code, reason) {
    this.closeCalls.push([code, reason]);
    this.readyState = 3;
  }
  serializeAttachment(value) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return this.attachment === undefined ? null : structuredClone(this.attachment);
  }
  messages() {
    return this.sent.map((b) => decodeDoFrame(b));
  }
  clear() {
    this.sent = [];
    this.closeCalls = [];
  }
}

class MockWebSocketPair {
  constructor() {
    this[0] = new MockWebSocket();
    this[1] = new MockWebSocket();
  }
}

class MockContext {
  constructor() {
    this.sockets = [];
    this.accepted = [];
  }
  acceptWebSocket(ws) {
    this.accepted.push(ws);
    this.sockets.push(ws);
  }
  getWebSockets() {
    return [...this.sockets];
  }
}

class MockResponse {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init.status ?? 200;
    this.headers = new Headers(init.headers);
    this.webSocket = init.webSocket;
  }
  async json() {
    return JSON.parse(this.body);
  }
  async text() {
    return String(this.body);
  }
}

globalThis.WebSocketPair = MockWebSocketPair;

async function doFetch(room, roomName, role) {
  const OrigResponse = globalThis.Response;
  globalThis.Response = MockResponse;
  try {
    const req = new Request(
      `https://hoa.ukg.one/api/ws?room=${encodeURIComponent(roomName)}` +
        (role === undefined ? "" : `&role=${encodeURIComponent(role)}`),
      { headers: { upgrade: "websocket" } },
    );
    return await room.fetch(req);
  } finally {
    globalThis.Response = OrigResponse;
  }
}

function makeRoom() {
  const ctx = new MockContext();
  const room = new HoaRoom(ctx, {});
  return { ctx, room };
}

async function openSocket(ctx, room, roomName, role) {
  const res = await doFetch(room, roomName, role);
  assert.equal(res.status, 101);
  const server = ctx.accepted.at(-1);
  return { client: res.webSocket, server };
}

function send(room, ws, msg) {
  room.webSocketMessage(ws, encodeDoInput(msg));
}

// ---------------------------------------------------------------------------
// HoaRoom unit tests
// ---------------------------------------------------------------------------

test("fetch attaches ids/role/room and sends waiting_host or init", async () => {
  const { ctx, room } = makeRoom();

  const controller = await openSocket(ctx, room, "test", "controller");
  assert.equal(controller.client.readyState, 1);
  assert.equal(controller.server.attachment.role, "controller");
  assert.match(controller.server.attachment.id, /^c_[0-9a-f]{12}$/);
  assert.equal(controller.server.attachment.room, "TEST");
  assert.equal(controller.server.attachment.count, 0);
  assert.equal(typeof controller.server.attachment.winStart, "number");
  assert.deepEqual(controller.server.messages(), [{ t: "__waiting_host" }]);

  const look = makeRoom();
  const screen = await openSocket(look.ctx, look.room, "look", "screen");
  assert.equal(screen.server.attachment.role, "screen");
  assert.match(screen.server.attachment.id, /^s_[0-9a-f]{12}$/);
  assert.equal(screen.server.attachment.room, "LOOK");
  assert.deepEqual(screen.server.messages(), [{ t: "__init", controllers: [], room: "LOOK" }]);

  // A controller joining after a screen gets no waiting_host; the screen hears peer_join.
  screen.server.clear();
  const late = await openSocket(look.ctx, look.room, "LOOK", "controller");
  assert.deepEqual(late.server.messages(), []);
  assert.deepEqual(screen.server.messages(), [{ t: "__peer_join", id: late.server.attachment.id }]);
});

test("controller ping gets direct pong; other controller messages route to all screens", async () => {
  const { ctx, room } = makeRoom();
  const screen = await openSocket(ctx, room, "TEST", "screen");
  const c1 = await openSocket(ctx, room, "TEST", "controller");
  const c2 = await openSocket(ctx, room, "TEST", "controller");
  screen.server.clear();
  c1.server.clear();
  c2.server.clear();

  const c1Id = c1.server.attachment.id;
  const c2Id = c2.server.attachment.id;

  send(room, c1.server, { t: "ping", ts: 1234 });
  assert.deepEqual(c1.server.messages(), [{ t: "pong", ts: 1234 }]);
  assert.deepEqual(screen.server.messages(), []);
  assert.deepEqual(c2.server.messages(), []);

  c1.server.clear();
  send(room, c1.server, { t: "hello", role: "controller", name: "Alice" });
  assert.deepEqual(screen.server.messages(), [
    {
      t: "__from",
      id: c1Id,
      data: { t: "hello", role: "controller", name: "Alice" },
    },
  ]);
  assert.deepEqual(c1.server.messages(), []);
  assert.deepEqual(c2.server.messages(), []);

  screen.server.clear();
  send(room, c2.server, { t: "aim", distance: 0.5, degree: 30 });
  assert.deepEqual(screen.server.messages(), [
    {
      t: "__from",
      id: c2Id,
      data: { t: "aim", distance: 0.5, degree: 30, touch: false, cancelled: false },
    },
  ]);
  assert.deepEqual(c1.server.messages(), []);
});

test("screen __to routes to one controller by id or broadcasts to *", async () => {
  const { ctx, room } = makeRoom();
  const screen = await openSocket(ctx, room, "TEST", "screen");
  const c1 = await openSocket(ctx, room, "TEST", "controller");
  const c2 = await openSocket(ctx, room, "TEST", "controller");
  const c1Id = c1.server.attachment.id;
  screen.server.clear();
  c1.server.clear();
  c2.server.clear();

  send(room, screen.server, {
    t: "__to",
    to: c1Id,
    data: { t: "welcome", id: c1Id, role: "controller", room: "TEST", master: true },
  });
  assert.deepEqual(c1.server.messages(), [
    { t: "welcome", id: c1Id, role: "controller", room: "TEST", master: true },
  ]);
  assert.deepEqual(c2.server.messages(), []);
  assert.deepEqual(screen.server.messages(), []);

  c1.server.clear();
  send(room, screen.server, {
    t: "__to",
    to: "*",
    data: {
      t: "lobby",
      phase: "lobby",
      room: "TEST",
      mode: "bo5",
      mirror: false,
      tutorial: false,
      masterId: c1Id,
      players: [],
      weapons: [],
      layouts: { teamA: "random", teamB: "random", central: "random" },
      previewSlot: null,
      canStart: false,
      scoreA: 0,
      scoreB: 0,
      publicOrigin: "",
      lanOrigin: "",
      joinPath: "/play?room=TEST",
      paused: false,
      passPlay: false,
      bloodMode: false,
    },
  });
  assert.equal(c1.server.messages()[0].t, "lobby");
  assert.equal(c1.server.messages()[0].room, "TEST");
  assert.equal(c2.server.messages()[0].t, "lobby");
  assert.equal(c2.server.messages()[0].room, "TEST");
  assert.deepEqual(screen.server.messages(), []);

  c1.server.clear();
  c2.server.clear();
  send(room, screen.server, { t: "__to", to: "c_missing", data: { t: "view", view: "lobby" } });
  room.webSocketMessage(screen.server, new Uint8Array([0x99]));
  assert.deepEqual(c1.server.messages(), []);
  assert.deepEqual(c2.server.messages(), []);
  assert.deepEqual(screen.server.messages(), []);
});

test("non-binary and empty payloads are ignored", async () => {
  const { ctx, room } = makeRoom();
  const screen = await openSocket(ctx, room, "TEST", "screen");
  const c1 = await openSocket(ctx, room, "TEST", "controller");
  screen.server.clear();
  c1.server.clear();

  for (const raw of ["not json", "{", "null", "true", "42", '"hi"', "[1,2]"]) {
    room.webSocketMessage(c1.server, raw);
    room.webSocketMessage(screen.server, raw);
  }
  room.webSocketMessage(c1.server, new Uint8Array(0));
  room.webSocketMessage(c1.server, null);
  room.webSocketMessage(c1.server, { t: "ping" });

  assert.deepEqual(c1.server.messages(), []);
  assert.deepEqual(screen.server.messages(), []);
  assert.deepEqual(c1.server.closeCalls, []);
  assert.equal(c1.server.attachment.count, 0);
});

test("second screen replaces the first without spurious __host_offline", async () => {
  const { ctx, room } = makeRoom();
  const screen1 = await openSocket(ctx, room, "TEST", "screen");
  const c1 = await openSocket(ctx, room, "TEST", "controller");
  const c2 = await openSocket(ctx, room, "TEST", "controller");
  const c1Id = c1.server.attachment.id;
  const c2Id = c2.server.attachment.id;
  screen1.server.clear();
  c1.server.clear();
  c2.server.clear();

  const screen2 = await openSocket(ctx, room, "TEST", "screen");
  assert.deepEqual(screen1.server.messages(), [{ t: "__replaced" }]);
  assert.deepEqual(screen1.server.closeCalls, [[4001, "replaced"]]);
  assert.equal(screen1.server.readyState, 3);
  assert.deepEqual(screen2.server.messages(), [
    { t: "__init", controllers: [c1Id, c2Id], room: "TEST" },
  ]);
  assert.deepEqual(c1.server.messages(), [{ t: "__rehello" }]);
  assert.deepEqual(c2.server.messages(), [{ t: "__rehello" }]);
  assert.ok(
    !c1.server.messages().some((m) => m.t === "__host_offline") &&
      !c2.server.messages().some((m) => m.t === "__host_offline"),
  );

  // The replaced screen's close callback fires after the new screen is active.
  room.webSocketClose(screen1.server, 4001, "replaced", true);
  assert.deepEqual(c1.server.messages(), [{ t: "__rehello" }]);
  assert.deepEqual(c2.server.messages(), [{ t: "__rehello" }]);

  // Closing the only remaining screen notifies controllers once.
  room.webSocketClose(screen2.server, 1000, "normal", true);
  assert.deepEqual(c1.server.messages(), [{ t: "__rehello" }, { t: "__host_offline" }]);
  assert.deepEqual(c2.server.messages(), [{ t: "__rehello" }, { t: "__host_offline" }]);

  // Duplicate close notifications do not re-broadcast.
  room.webSocketClose(screen2.server, 1000, "normal", true);
  assert.equal(c1.server.messages().filter((m) => m.t === "__host_offline").length, 1);
});

test("closing controllers sends __peer_leave and webSocketError closes with 1011", async () => {
  const { ctx, room } = makeRoom();
  const screen = await openSocket(ctx, room, "TEST", "screen");
  const c1 = await openSocket(ctx, room, "TEST", "controller");
  const c2 = await openSocket(ctx, room, "TEST", "controller");
  screen.server.clear();
  screen.server.clear();
  const c1Id = c1.server.attachment.id;
  const c2Id = c2.server.attachment.id;

  room.webSocketClose(c1.server, 1001, "going away", true);
  assert.deepEqual(screen.server.messages(), [{ t: "__peer_leave", id: c1Id }]);
  assert.deepEqual(c1.server.closeCalls, [[1001, "going away"]]);
  assert.equal(c1.server.readyState, 3);

  room.webSocketClose(c1.server, 1000, "dup", true);
  assert.deepEqual(screen.server.messages(), [{ t: "__peer_leave", id: c1Id }]);

  room.webSocketError(c2.server, new Error("boom"));
  assert.deepEqual(screen.server.messages(), [
    { t: "__peer_leave", id: c1Id },
    { t: "__peer_leave", id: c2Id },
  ]);
  assert.deepEqual(c2.server.closeCalls, [[1011, "error"]]);

  // Closing a controller with no screen open is harmless.
  const empty = makeRoom();
  const lonely = await openSocket(empty.ctx, empty.room, "TEST", "controller");
  lonely.server.clear();
  empty.room.webSocketClose(lonely.server, 1000, "bye", true);
  assert.deepEqual(lonely.server.messages(), []);
});

test("attachments survive a fresh HoaRoom instance after hibernation", async () => {
  const { ctx, room } = makeRoom();
  const screen = await openSocket(ctx, room, "TEST", "screen");
  const c1 = await openSocket(ctx, room, "TEST", "controller");
  const c1Id = c1.server.attachment.id;
  screen.server.clear();
  c1.server.clear();

  // Simulate waking a brand new DO object over the same sockets.
  const woke = new HoaRoom(ctx, {});

  send(woke, c1.server, { t: "hello", role: "controller", name: "Bob" });
  assert.deepEqual(screen.server.messages(), [
    { t: "__from", id: c1Id, data: { t: "hello", role: "controller", name: "Bob" } },
  ]);

  screen.server.clear();
  send(woke, screen.server, {
    t: "__to",
    to: c1Id,
    data: { t: "welcome", id: c1Id, role: "controller", room: "TEST", master: false },
  });
  assert.equal(c1.server.messages()[0].t, "welcome");
  assert.equal(c1.server.attachment.count, 1);
  assert.equal(screen.server.attachment.count, 1);

  c1.server.clear();
  woke.webSocketClose(c1.server, 1000, "gone", true);
  assert.deepEqual(screen.server.messages(), [{ t: "__peer_leave", id: c1Id }]);
});

test("rate limit closes a flooding socket with 1008 and resets after the window", async () => {
  const { ctx, room } = makeRoom();
  const c1 = await openSocket(ctx, room, "TEST", "controller");
  c1.server.clear();

  for (let i = 0; i < 250; i++) {
    send(room, c1.server, { t: "hello", n: i });
  }
  assert.deepEqual(c1.server.closeCalls, []);
  assert.equal(c1.server.attachment.count, 250);

  send(room, c1.server, { t: "hello", n: 250 });
  assert.deepEqual(c1.server.closeCalls, [[1008, "rate limit"]]);
  assert.equal(c1.server.readyState, 3);

  // A stale window resets the counter instead of closing.
  const c2 = await openSocket(ctx, room, "TEST", "controller");
  c2.server.clear();
  const fresh = c2.server.deserializeAttachment();
  c2.server.serializeAttachment({ ...fresh, winStart: Date.now() - 5000, count: 250 });
  send(room, c2.server, { t: "hello", n: 1 });
  assert.deepEqual(c2.server.closeCalls, []);
  assert.equal(c2.server.attachment.count, 1);
});

test("DO fetch rejects an invalid room code with 400 JSON", async () => {
  const { ctx, room } = makeRoom();
  const res = await doFetch(room, "BAD!", "screen");
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error.length > 0);
  assert.equal(ctx.accepted.length, 0);
});

// ---------------------------------------------------------------------------
// Real workerd runtime integration test
// ---------------------------------------------------------------------------

function findWorkerdBinary() {
  const pnpmDir = resolve(root, "..", "..", "node_modules", ".pnpm");
  const entries = readdirSync(pnpmDir)
    .filter((name) => name.startsWith("workerd@"))
    .sort()
    .reverse();
  for (const entry of entries) {
    const bin = join(pnpmDir, entry, "node_modules", "workerd", "bin", "workerd");
    if (existsSync(bin)) return bin;
  }
  throw new Error("workerd binary not found under " + pnpmDir);
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

function canConnect(port) {
  return new Promise((resolveConnect) => {
    const sock = netConnect({ host: "127.0.0.1", port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolveConnect(ok);
    };
    sock.setTimeout(400, () => finish(false));
    sock.once("connect", () => finish(true));
    sock.once("error", () => finish(false));
  });
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function connectWs(url) {
  return new Promise((resolveConnect, rejectConnect) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const queue = [];
    const waiters = [];
    const closeWaiters = [];
    let closeInfo = null;
    let opened = false;

    const api = {
      url,
      ws,
      send(obj) {
        ws.send(encodeDoInput(obj));
      },
      sendRaw(raw) {
        ws.send(raw);
      },
      close(code = 1000, reason = "") {
        try {
          ws.close(code, reason);
        } catch {
          // already closing
        }
      },
      waitFor(pred, timeout = 4000) {
        const idx = queue.findIndex(pred);
        if (idx >= 0) return Promise.resolve(queue.splice(idx, 1)[0]);
        return new Promise((resolveMsg, rejectMsg) => {
          const waiter = {
            pred,
            timer: setTimeout(() => {
              const i = waiters.indexOf(waiter);
              if (i >= 0) waiters.splice(i, 1);
              rejectMsg(
                new Error(
                  "timeout waiting for WS message on " + url + "; queue=" + JSON.stringify(queue),
                ),
              );
            }, timeout),
            resolve: (msg) => {
              clearTimeout(waiter.timer);
              resolveMsg(msg);
            },
            reject: (err) => {
              clearTimeout(waiter.timer);
              rejectMsg(err);
            },
          };
          waiters.push(waiter);
        });
      },
      expectNo(pred, ms = 200) {
        return new Promise((resolveNo, rejectNo) => {
          const found = queue.find(pred);
          if (found) {
            rejectNo(new Error("unexpected WS message on " + url + ": " + JSON.stringify(found)));
            return;
          }
          let waiter;
          const timer = setTimeout(() => {
            const i = waiters.indexOf(waiter);
            if (i >= 0) waiters.splice(i, 1);
            resolveNo();
          }, ms);
          waiter = {
            pred,
            resolve: (msg) => {
              clearTimeout(timer);
              rejectNo(new Error("unexpected WS message on " + url + ": " + JSON.stringify(msg)));
            },
            reject: (err) => {
              clearTimeout(timer);
              rejectNo(err);
            },
            timer,
          };
          waiters.push(waiter);
        });
      },
      waitClose(timeout = 4000) {
        if (closeInfo) return Promise.resolve(closeInfo);
        return new Promise((resolveClose, rejectClose) => {
          const timer = setTimeout(() => {
            const i = closeWaiters.indexOf(cb);
            if (i >= 0) closeWaiters.splice(i, 1);
            rejectClose(new Error("timeout waiting for WS close on " + url));
          }, timeout);
          const cb = (info) => {
            clearTimeout(timer);
            resolveClose(info);
          };
          closeWaiters.push(cb);
        });
      },
      get closed() {
        return closeInfo;
      },
    };

    ws.addEventListener("open", () => {
      opened = true;
      resolveConnect(api);
    });
    ws.addEventListener("error", () => {
      if (!opened) {
        rejectConnect(new Error("failed to open WebSocket " + url));
      }
    });
    ws.addEventListener("message", (event) => {
      if (!(event.data instanceof ArrayBuffer) && !ArrayBuffer.isView(event.data)) return;
      const data = decodeDoFrame(event.data);
      if (!data) return;
      for (let i = 0; i < waiters.length; i++) {
        const waiter = waiters[i];
        if (waiter.pred(data)) {
          waiters.splice(i, 1);
          waiter.resolve(data);
          return;
        }
      }
      queue.push(data);
    });
    ws.addEventListener("close", (event) => {
      closeInfo = { code: event.code, reason: event.reason, wasClean: event.wasClean };
      for (const cb of closeWaiters.splice(0)) cb(closeInfo);
    });
  });
}

test("real workerd runtime: Worker routes and HoaRoom relay over WebSockets", async () => {
  const workerdBin = findWorkerdBinary();
  const rtDir = makeTempDir("workerd-rt-");
  const assetsDir = join(rtDir, "assets");
  const cfgFile = join(rtDir, "serve.capnp");
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(assetsDir, "index.html"), "asset-ok");

  const rtBundleRes = await Bun.build({
    entrypoints: [join(root, "worker", "index.ts")],
    outdir: rtDir,
    naming: "worker.mjs",
    format: "esm",
    target: "browser",
  });
  if (!rtBundleRes.success) {
    throw new AggregateError(rtBundleRes.logs, "Failed to bundle worker/index.ts for workerd");
  }

  const port = await getFreePort();
  const cfg = `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    ( name = "main",
      worker = (
        modules = [
          ( name = "worker.mjs", esModule = embed "worker.mjs" )
        ],
        compatibilityDate = "2026-01-01",
        durableObjectStorage = (inMemory = void),
        durableObjectNamespaces = [
          ( className = "HoaRoom",
            uniqueKey = "hoa-room-relay-test-key",
            preventEviction = true )
        ],
        bindings = [
          ( name = "ROOMS", durableObjectNamespace = (className = "HoaRoom") ),
          ( name = "ASSETS", service = "assets" )
        ],
      )
    ),
    ( name = "assets", disk = ( path = ${JSON.stringify(assetsDir)} ) )
  ],
  sockets = [
    ( name = "http", address = "127.0.0.1:${port}", http = (), service = "main" )
  ],
);
`;
  writeFileSync(cfgFile, cfg);

  const logs = [];
  const child = spawn(workerdBin, ["serve", cfgFile], {
    cwd: rtDir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const capture = (buf) => {
    logs.push(buf.toString());
    if (logs.length > 200) logs.shift();
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  let exited = false;
  const exitPromise = new Promise((resolveExit) => {
    child.once("exit", (code, signal) => {
      exited = true;
      resolveExit({ code, signal });
    });
  });
  const onProcessExit = () => {
    try {
      child.kill("SIGKILL");
    } catch {
      // already dead
    }
  };
  process.once("exit", onProcessExit);

  const clients = [];
  const open = async (query) => {
    const client = await connectWs(`ws://127.0.0.1:${port}/api/ws?${query}`);
    clients.push(client);
    return client;
  };

  try {
    // Wait for workerd to accept HTTP requests.
    const deadline = Date.now() + 10000;
    let ready = false;
    let lastError = "";
    while (Date.now() < deadline && !ready) {
      if (exited) throw new Error("workerd exited early:\n" + logs.join(""));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        ready = res.status === 200;
        if (res.body) await res.body.cancel();
      } catch (err) {
        lastError = String(err);
      }
      if (!ready) await delay(50);
    }
    if (!ready) {
      throw new Error("workerd did not become ready: " + lastError + "\n" + logs.join(""));
    }

    // HTTP surface.
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, name: "THE HOA", mode: "cloudflare" });
    const info = await fetch(`http://127.0.0.1:${port}/api/info`);
    assert.equal(info.status, 200);
    assert.deepEqual(await info.json(), { ok: true, name: "THE HOA", mode: "cloudflare" });
    const assetRes = await fetch(`http://127.0.0.1:${port}/index.html`);
    assert.equal(assetRes.status, 200);
    assert.equal(await assetRes.text(), "asset-ok");
    const noUpgrade = await fetch(`http://127.0.0.1:${port}/api/ws?room=RT12`);
    assert.equal(noUpgrade.status, 426);
    assert.deepEqual(await noUpgrade.json(), { error: "Expected WebSocket upgrade" });

    // Screen joins first (lowercase room normalizes to RT12).
    const screen1 = await open("room=rt12&role=screen");
    assert.deepEqual(await screen1.waitFor((m) => m.t === "__init"), {
      t: "__init",
      controllers: [],
      room: "RT12",
    });

    // Controllers join and say hello to the screen.
    const c1 = await open("room=RT12&role=controller");
    const join1 = await screen1.waitFor((m) => m.t === "__peer_join");
    const c1Id = join1.id;
    assert.match(c1Id, /^c_[0-9a-f]{12}$/);

    const c2 = await open("room=RT12&role=controller");
    const join2 = await screen1.waitFor((m) => m.t === "__peer_join" && m.id !== c1Id);
    const c2Id = join2.id;
    assert.match(c2Id, /^c_[0-9a-f]{12}$/);
    assert.notEqual(c1Id, c2Id);

    c1.send({ t: "hello", role: "controller", room: "RT12", name: "Alice" });
    const hello1 = await screen1.waitFor(
      (m) => m.t === "__from" && m.id === c1Id && m.data?.t === "hello",
    );
    assert.equal(hello1.data.name, "Alice");

    c2.send({ t: "hello", role: "controller", room: "RT12", name: "Bob" });
    const hello2 = await screen1.waitFor(
      (m) => m.t === "__from" && m.id === c2Id && m.data?.t === "hello",
    );
    assert.equal(hello2.data.name, "Bob");

    // Direct ping/pong never reaches the screen; malformed JSON is ignored.
    c1.sendRaw("not-json{");
    c1.send({ t: "ping", ts: 777 });
    assert.deepEqual(await c1.waitFor((m) => m.t === "pong"), { t: "pong", ts: 777 });
    await screen1.expectNo((m) => m.t === "__from" && m.data?.t === "ping", 150);

    // Screen unicast and broadcast.
    screen1.send({
      t: "__to",
      to: c1Id,
      data: { t: "welcome", id: c1Id, role: "controller", room: "RT12", master: true },
    });
    assert.deepEqual(await c1.waitFor((m) => m.t === "welcome"), {
      t: "welcome",
      id: c1Id,
      role: "controller",
      room: "RT12",
      master: true,
    });
    await c2.expectNo((m) => m.t === "welcome", 150);

    screen1.send({
      t: "__to",
      to: "*",
      data: {
        t: "lobby",
        phase: "lobby",
        room: "RT12",
        mode: "bo5",
        mirror: false,
        tutorial: false,
        masterId: c1Id,
        players: [],
        weapons: [],
        layouts: { teamA: "random", teamB: "random", central: "random" },
        previewSlot: null,
        canStart: false,
        scoreA: 0,
        scoreB: 0,
        publicOrigin: "",
        lanOrigin: "",
        joinPath: "/play?room=RT12",
        paused: false,
        passPlay: false,
        bloodMode: false,
      },
    });
    assert.equal((await c1.waitFor((m) => m.t === "lobby")).room, "RT12");
    assert.equal((await c2.waitFor((m) => m.t === "lobby")).room, "RT12");
    await screen1.expectNo((m) => m.t === "lobby", 150);

    // Controller aim message reaches the screen with the sender id.
    c2.send({ t: "aim", distance: 0.25, degree: 15 });
    assert.deepEqual(await screen1.waitFor((m) => m.t === "__from" && m.data?.t === "aim"), {
      t: "__from",
      id: c2Id,
      data: { t: "aim", distance: 0.25, degree: 15, touch: false, cancelled: false },
    });

    // Closing a controller sends __peer_leave.
    c1.close(1000, "bye");
    await c1.waitClose();
    assert.deepEqual(await screen1.waitFor((m) => m.t === "__peer_leave"), {
      t: "__peer_leave",
      id: c1Id,
    });

    // A second screen replaces the old one, sends __init and __rehello, and
    // the old screen's close does not emit __host_offline.
    const screen2 = await open("room=RT12&role=screen");
    const init2 = await screen2.waitFor((m) => m.t === "__init");
    assert.deepEqual(init2, { t: "__init", controllers: [c2Id], room: "RT12" });
    assert.deepEqual(await c2.waitFor((m) => m.t === "__rehello"), { t: "__rehello" });
    assert.deepEqual(
      await screen1.waitFor((m) => m.t === "__replaced"),
      { t: "__replaced" },
      "__replaced arrives before the close frame",
    );
    const oldClose = await screen1.waitClose();
    assert.equal(oldClose.code, 4001);
    assert.equal(oldClose.reason, "replaced");
    await c2.expectNo((m) => m.t === "__host_offline", 250);

    // Phone resends hello to the new screen after __rehello.
    c2.send({ t: "hello", role: "controller", room: "RT12", name: "Bob" });
    assert.deepEqual(
      await screen2.waitFor((m) => m.t === "__from" && m.id === c2Id && m.data?.t === "hello"),
      {
        t: "__from",
        id: c2Id,
        data: { t: "hello", role: "controller", room: "RT12", name: "Bob" },
      },
    );
    screen2.send({ t: "__to", to: c2Id, data: { t: "view", view: "yourturn" } });
    assert.equal((await c2.waitFor((m) => m.t === "view")).view, "yourturn");

    // Closing the last screen emits __host_offline once.
    screen2.close(1000, "done");
    await screen2.waitClose();
    assert.deepEqual(await c2.waitFor((m) => m.t === "__host_offline"), {
      t: "__host_offline",
    });
    await c2.expectNo((m) => m.t === "__host_offline", 200);

    // A controller joining with no host gets __waiting_host.
    const c3 = await open("room=RT12&role=controller");
    assert.deepEqual(await c3.waitFor((m) => m.t === "__waiting_host"), {
      t: "__waiting_host",
    });
    c3.close(1000, "done");
    await c3.waitClose();

    // Different rooms are isolated.
    const screenA = await open("room=ROOMA&role=screen");
    assert.deepEqual(await screenA.waitFor((m) => m.t === "__init"), {
      t: "__init",
      controllers: [],
      room: "ROOMA",
    });
    const cA = await open("room=ROOMA&role=controller");
    const joinA = await screenA.waitFor((m) => m.t === "__peer_join");
    const screenB = await open("room=ROOMB&role=screen");
    assert.deepEqual(await screenB.waitFor((m) => m.t === "__init"), {
      t: "__init",
      controllers: [],
      room: "ROOMB",
    });
    cA.send({ t: "hello", role: "controller", name: "RoomA" });
    assert.deepEqual(await screenA.waitFor((m) => m.t === "__from" && m.id === joinA.id), {
      t: "__from",
      id: joinA.id,
      data: { t: "hello", role: "controller", name: "RoomA" },
    });
    await screenB.expectNo((m) => m.t === "__from", 150);

    c2.close(1000, "done");
    await c2.waitClose();
    screenA.close(1000, "done");
    await screenA.waitClose();
    assert.deepEqual(await cA.waitFor((m) => m.t === "__host_offline"), {
      t: "__host_offline",
    });
    cA.close(1000, "done");
    await cA.waitClose();
    screenB.close(1000, "done");
    await screenB.waitClose();
  } catch (err) {
    err.message += "\n--- workerd logs ---\n" + logs.join("");
    throw err;
  } finally {
    for (const client of clients) {
      try {
        client.close(1000, "cleanup");
      } catch {
        // ignore
      }
    }
    process.off("exit", onProcessExit);
    if (!exited) {
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 3000);
      await exitPromise;
      clearTimeout(killTimer);
    }
    assert.ok(exited, "workerd should have exited");
    assert.ok(
      child.exitCode !== null || child.signalCode !== null,
      "workerd process should be reaped",
    );
    // Wait briefly for the loopback socket to close.
    let stillListening = true;
    const closeDeadline = Date.now() + 2000;
    while (Date.now() < closeDeadline) {
      stillListening = await canConnect(port);
      if (!stillListening) break;
      await delay(50);
    }
    rmSync(rtDir, { recursive: true, force: true });
    assert.equal(stillListening, false, "workerd port should be closed");
  }
});
