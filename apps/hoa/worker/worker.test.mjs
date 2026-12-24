// Worker routing unit tests. Bundles worker/index.ts with the esbuild that
// ships with Vite into an isolated temp file, then runs node:test against it.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
let esbuild;
try {
  esbuild = require("esbuild");
} catch {
  const viteEntry = require.resolve("vite");
  esbuild = createRequire(viteEntry)("esbuild");
}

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
const dir = makeTempDir("worker-test-");
const outFile = join(dir, "worker.mjs");
await esbuild.build({
  entryPoints: [join(root, "worker", "index.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  outfile: outFile,
  logLevel: "silent",
});
const mod = await import(pathToFileURL(outFile).href);
const { handleRequest, HoaRoom, default: workerDefault } = mod;

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

function makeEnv() {
  const calls = { assets: [], idFromName: [], get: [], fetch: [] };
  const namespace = {
    idFromName(name) {
      calls.idFromName.push(name);
      return { name };
    },
    get(id) {
      calls.get.push(id);
      return {
        async fetch(request) {
          calls.fetch.push(request);
          return new Response("ws-stub", {
            status: 200,
            headers: { "x-stub": "yes" },
          });
        },
      };
    },
  };
  const env = {
    ROOMS: namespace,
    ASSETS: {
      async fetch(request) {
        calls.assets.push(request);
        return new Response("asset:" + new URL(request.url).pathname, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    },
  };
  return { env, calls };
}

test("exports: default fetch and named HoaRoom class", () => {
  assert.equal(typeof workerDefault.fetch, "function");
  assert.equal(typeof handleRequest, "function");
  assert.equal(typeof HoaRoom, "function");
  assert.equal(HoaRoom.name, "HoaRoom");
});

test("/api/health and /api/info return the cloudflare mode envelope", async () => {
  for (const path of ["/api/health", "/api/info"]) {
    const { env, calls } = makeEnv();
    const res = await handleRequest(new Request("https://hoa.ukg.one" + path), env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /application\/json/);
    assert.deepEqual(await res.json(), { ok: true, name: "THE HOA", mode: "cloudflare" });
    assert.equal(calls.assets.length, 0);
    assert.equal(calls.idFromName.length, 0);
    assert.equal(calls.get.length, 0);
    assert.equal(calls.fetch.length, 0);
  }
});

test("/api/ws without a websocket upgrade returns 426 JSON", async () => {
  const { env, calls } = makeEnv();
  const res = await handleRequest(new Request("https://hoa.ukg.one/api/ws?room=HOME"), env);
  assert.equal(res.status, 426);
  assert.deepEqual(await res.json(), { error: "Expected WebSocket upgrade" });
  assert.equal(calls.idFromName.length, 0);
  assert.equal(calls.fetch.length, 0);
  assert.equal(calls.assets.length, 0);
});

test("invalid room codes return 400 JSON before touching ROOMS or ASSETS", async () => {
  for (const room of ["ABC", "BAD!ROOM", "TOOLONGROOM123", "A B CD", ""]) {
    const { env, calls } = makeEnv();
    const res = await handleRequest(
      new Request(`https://hoa.ukg.one/api/ws?room=${encodeURIComponent(room)}&role=screen`, {
        headers: { upgrade: "websocket" },
      }),
      env,
    );
    assert.equal(res.status, 400, `room ${JSON.stringify(room)}`);
    assert.equal((await res.json()).error.length > 0, true);
    assert.equal(calls.idFromName.length, 0);
    assert.equal(calls.get.length, 0);
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.assets.length, 0);
  }
});

test("/api/ws forwards to the room Durable Object stub with normalized room id", async () => {
  const { env, calls } = makeEnv();
  const req = new Request("https://hoa.ukg.one/api/ws?room=room1&role=screen", {
    headers: { upgrade: "WebSocket" },
  });
  const res = await handleRequest(req, env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-stub"), "yes");
  assert.equal(await res.text(), "ws-stub");
  assert.deepEqual(calls.idFromName, ["ROOM1"]);
  assert.deepEqual(calls.get, [{ name: "ROOM1" }]);
  assert.equal(calls.fetch.length, 1);
  assert.equal(calls.fetch[0], req);
  assert.equal(calls.assets.length, 0);
});

test("/api/ws defaults to room HOME and keeps role/query on forwarded request", async () => {
  const { env, calls } = makeEnv();
  const req = new Request("https://hoa.ukg.one/api/ws", {
    headers: { upgrade: "websocket" },
  });
  const res = await handleRequest(req, env);
  assert.equal(res.status, 200);
  assert.deepEqual(calls.idFromName, ["HOME"]);
  assert.equal(calls.fetch[0], req);
  assert.equal(new URL(calls.fetch[0].url).searchParams.get("room"), null);
});

test("/api/ws accepts a 12 character room code and uppercases it", async () => {
  const { env, calls } = makeEnv();
  const req = new Request("https://hoa.ukg.one/api/ws?room=abcdefghijkl&role=controller", {
    headers: { upgrade: "websocket" },
  });
  const res = await handleRequest(req, env);
  assert.equal(res.status, 200);
  assert.deepEqual(calls.idFromName, ["ABCDEFGHIJKL"]);
  assert.equal(calls.fetch.length, 1);
});

test("non-/api requests delegate to env.ASSETS.fetch unchanged", async () => {
  const { env, calls } = makeEnv();
  for (const url of [
    "https://hoa.ukg.one/",
    "https://hoa.ukg.one/play?room=HOME",
    "https://hoa.ukg.one/assets/app.js",
  ]) {
    const req = new Request(url);
    const res = await handleRequest(req, env);
    assert.equal(calls.assets.at(-1), req);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "asset:" + new URL(url).pathname);
  }
  assert.equal(calls.assets.length, 3);
  assert.equal(calls.idFromName.length, 0);
});

test("unknown /api routes return 404 JSON without hitting ASSETS or ROOMS", async () => {
  const { env, calls } = makeEnv();
  const res = await handleRequest(new Request("https://hoa.ukg.one/api/nope"), env);
  assert.equal(res.status, 404);
  assert.ok((await res.json()).error.length > 0);
  assert.equal(calls.assets.length, 0);
  assert.equal(calls.idFromName.length, 0);
  assert.equal(calls.fetch.length, 0);
});
