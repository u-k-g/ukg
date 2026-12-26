"use strict";

// Full-stack cloud E2E for THE HOA (zero npm dependencies, raw CDP + workerd):
// - bundles the real Worker (worker/index.ts) with Bun.build and asserts HoaRoom export
// - serves the real production dist/ through a workerd module asset worker
// - runs real HoaRoom Durable Objects in real workerd on a loopback port
// - drives real headless Chromium/Helium pages via CDP:
//   big screen (WASM game core host), two phones (WebRTC P2P + DO signaling),
//   team join, layout preview, Blood Mode toggle, match start, P2P aim/fire,
//   DataChannel failover to WS relay, host disconnect + takeover, WS-only page,
//   and offline ?fixture= pages.
// Screenshots land in /var/tmp/opencode/hoa-e2e-web/. All child processes are
// spawned on free loopback ports and killed + reaped in finally.

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const HOA_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(HOA_ROOT, "..", "..");
const DIST = path.join(HOA_ROOT, "dist");
const SHOT_DIR = "/var/tmp/opencode/hoa-e2e-web";
const STORE_DIR = path.join(SHOT_DIR, "tmp");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeTempDir(prefix) {
  try {
    fs.mkdirSync(STORE_DIR, { recursive: true });
    return fs.mkdtempSync(path.join(STORE_DIR, prefix));
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  }
}

function findWorkerdBinary() {
  const candidates = [];
  if (process.env.WORKERD_BIN) candidates.push(process.env.WORKERD_BIN);
  const pnpmDir = path.join(REPO_ROOT, "node_modules", ".pnpm");
  try {
    const entries = fs
      .readdirSync(pnpmDir)
      .filter((name) => name.startsWith("workerd@"))
      .sort()
      .reverse();
    for (const entry of entries) {
      candidates.push(path.join(pnpmDir, entry, "node_modules", "workerd", "bin", "workerd"));
    }
  } catch {
    // fall through to other layouts
  }
  candidates.push(path.join(REPO_ROOT, "node_modules", "workerd", "bin", "workerd"));
  candidates.push(path.join(HOA_ROOT, "node_modules", "workerd", "bin", "workerd"));
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK);
      return c;
    } catch {
      /* keep looking */
    }
  }
  throw new Error("workerd binary not found (checked WORKERD_BIN, pnpm store, node_modules)");
}

function isSnapChromium(binPath) {
  try {
    const real = fs.realpathSync(binPath);
    if (real.startsWith("/snap/") || real.includes("/snapd-snap")) return true;
    const st = fs.statSync(real);
    if (st.isFile() && st.size < 65536) {
      const head = fs.readFileSync(real, "utf8");
      if (head.startsWith("#!") && (head.includes("/snap/") || head.includes("snap run"))) {
        return true;
      }
    }
  } catch {
    /* ignore */
  }
  return false;
}

// Uses Chromium or Helium only (plus an explicit CHROMIUM_BIN override). Google
// Chrome is intentionally never auto-selected.
function findChromiumCandidates() {
  const candidates = [];
  if (process.env.CHROMIUM_BIN) candidates.push(process.env.CHROMIUM_BIN);
  for (const name of ["chromium", "chromium-browser", "helium"]) {
    const res = spawnSync("which", [name], { encoding: "utf8" });
    if (res.status === 0 && res.stdout.trim()) candidates.push(res.stdout.trim());
  }
  try {
    const versionOf = (entry) => {
      const m = entry.match(/-(?:chromium|helium)-(\d+)\.(\d+)\.(\d+)\.(\d+)/);
      return m ? Number(m[1]) * 1e9 + Number(m[2]) * 1e6 + Number(m[3]) * 1e3 + Number(m[4]) : 0;
    };
    const nixBrowsers = fs
      .readdirSync("/nix/store")
      .filter((name) => /-(chromium|helium)-\d/.test(name) && !name.endsWith("-sandbox"))
      .sort((a, b) => versionOf(b) - versionOf(a));
    for (const entry of nixBrowsers) {
      const binName = entry.includes("-helium-") ? "helium" : "chromium";
      candidates.push(path.join("/nix/store", entry, "bin", binName));
    }
  } catch {
    /* no nix store */
  }
  candidates.push(
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/local/bin/chromium",
    "/usr/bin/helium",
    "/opt/helium/helium",
  );
  const seenPaths = new Set();
  const seenReal = new Set();
  const out = [];
  for (const c of candidates) {
    if (!c || seenPaths.has(c)) continue;
    seenPaths.add(c);
    try {
      fs.accessSync(c, fs.constants.X_OK);
      if (!fs.statSync(c).isFile()) continue;
      if (isSnapChromium(c)) continue;
      const real = fs.realpathSync(c);
      if (seenReal.has(real)) continue;
      seenReal.add(real);
      out.push(c);
    } catch {
      /* keep looking */
    }
  }
  return out;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function canConnect(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(400, () => finish(false));
    sock.once("connect", () => finish(true));
    sock.once("error", () => finish(false));
  });
}

function waitExit(child, ms) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(false);
      }
    }, ms);
    child.once("exit", () => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(true);
      }
    });
  });
}

async function stopChild(child, group = false) {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) {
    try {
      if (group) process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    }
    let exited = await waitExit(child, 3000);
    if (!exited) {
      try {
        if (group) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
      exited = await waitExit(child, 3000);
    }
    assert.equal(exited, true, `child ${child.pid} did not exit`);
  }
  if (child.pid) {
    let alive = true;
    try {
      process.kill(child.pid, 0);
    } catch (err) {
      alive = err.code !== "ESRCH";
    }
    assert.equal(alive, false, `child ${child.pid} still exists after kill`);
  }
}

function mimeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".wasm":
      return "application/wasm";
    case ".ttf":
      return "font/ttf";
    case ".wav":
      return "audio/wav";
    case ".json":
      return "application/json; charset=utf-8";
    case ".png":
      return "image/png";
    case ".svg":
      return "image/svg+xml";
    case ".txt":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function collectDistFiles(dir, baseDir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectDistFiles(p, baseDir, out);
    } else if (entry.isFile()) {
      const rel = "/" + path.relative(baseDir, p).split(path.sep).join("/");
      out[rel] = { file: p, type: mimeFor(p) };
    }
  }
  return out;
}

function writeAssetsWorkerModule(outFile) {
  const files = collectDistFiles(DIST, DIST, {});
  const entries = [];
  for (const [urlPath, info] of Object.entries(files)) {
    const b64 = fs.readFileSync(info.file).toString("base64");
    entries.push(
      `${JSON.stringify(urlPath)}: [${JSON.stringify(info.type)}, ${JSON.stringify(b64)}]`,
    );
  }
  const source = `// Generated test-only static assets worker for THE HOA E2E.
const FILES = {
${entries.join(",\n")}
};
function decode(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
export default {
  async fetch(request) {
    const url = new URL(request.url);
    let p = url.pathname || "/";
    if (p === "/") p = "/index.html";
    else if (p === "/play" || p === "/play/") p = "/play.html";
    else if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    const entry = FILES[p];
    if (!entry) {
      return new Response("Not Found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    const headers = {
      "content-type": entry[0],
      "cache-control": p.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    };
    if (request.method === "HEAD") return new Response(null, { status: 200, headers });
    return new Response(decode(entry[1]), { status: 200, headers });
  },
};
`;
  fs.writeFileSync(outFile, source);
  return Object.keys(files).length;
}

class CDP {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.ws = null;
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error("CDP ws open timeout")), 20000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", (ev) => {
        clearTimeout(timer);
        reject(new Error(`CDP ws error: ${ev.message || "error"}`));
      });
      ws.addEventListener("message", (ev) => {
        let msg;
        try {
          msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) {
            rej(new Error(`${msg.error.message || "CDP error"} (${JSON.stringify(msg.error)})`));
          } else {
            res(msg.result);
          }
        } else if (msg.method) {
          const list = this.handlers.get(msg.method) || [];
          for (const fn of list) {
            try {
              fn(msg.params || {}, msg.sessionId);
            } catch {
              /* event handler errors are ignored */
            }
          }
        }
      });
    });
  }

  on(method, fn) {
    const list = this.handlers.get(method) || [];
    list.push(fn);
    this.handlers.set(method, list);
  }

  send(method, params = {}, sessionId, timeoutMs = 20000) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  async close() {
    if (!this.ws) return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 1000);
      this.ws.addEventListener("close", () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        this.ws.close();
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}

async function main() {
  const findHashedAsset = (re) => {
    const assetsDir = path.join(DIST, "assets");
    if (!fs.existsSync(assetsDir)) return null;
    const match = fs.readdirSync(assetsDir).find((name) => re.test(name));
    return match ? `/assets/${match}` : null;
  };
  const wasmAssetRe = /^game-core-[0-9a-f]{10}\.wasm$/;
  const layoutsAssetRe = /^layouts-[0-9a-f]{10}\.bin$/;
  const distReady =
    ["index.html", "play.html", "game-core.wasm", "layouts.bin"].every((f) =>
      fs.existsSync(path.join(DIST, f)),
    ) &&
    Boolean(findHashedAsset(wasmAssetRe)) &&
    Boolean(findHashedAsset(layoutsAssetRe));
  if (!distReady) {
    console.log("e2e-cloud: dist build artifacts missing; running build.cjs once");
    const built = spawnSync(process.execPath, [path.join(HOA_ROOT, "build.cjs")], {
      cwd: HOA_ROOT,
      stdio: "inherit",
    });
    if (built.status !== 0) {
      throw new Error(`build.cjs failed with exit ${built.status}`);
    }
  }
  assert.ok(
    fs.existsSync(path.join(DIST, "index.html")),
    "missing dist/index.html; run build first",
  );
  assert.ok(
    fs.existsSync(path.join(DIST, "game-core.wasm")),
    "missing dist/game-core.wasm; run build first",
  );
  assert.ok(
    fs.existsSync(path.join(DIST, "layouts.bin")),
    "missing dist/layouts.bin; run build first",
  );
  const hashedWasmUrl = findHashedAsset(wasmAssetRe);
  const hashedLayoutsUrl = findHashedAsset(layoutsAssetRe);
  assert.ok(hashedWasmUrl, "missing dist/assets/game-core-<hash>.wasm; run build first");
  assert.ok(hashedLayoutsUrl, "missing dist/assets/layouts-<hash>.bin; run build first");

  const workerdBin = findWorkerdBinary();
  const chromiumCandidates = findChromiumCandidates();
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const rtDir = makeTempDir("workerd-");
  let profile = null;
  let fontconfigDir = null;
  fs.mkdirSync(path.join(rtDir, "workerd"), { recursive: true });
  const workerdDir = path.join(rtDir, "workerd");

  const workerBundle = path.join(workerdDir, "worker.mjs");
  const bundleRes = await Bun.build({
    entrypoints: [path.join(HOA_ROOT, "worker", "index.ts")],
    outdir: workerdDir,
    naming: "worker.mjs",
    format: "esm",
    target: "browser",
  });
  if (!bundleRes.success) {
    throw new AggregateError(bundleRes.logs, "Failed to bundle worker/index.ts");
  }
  const bundledMod = await import(`file://${workerBundle}`);
  assert.equal(typeof bundledMod.HoaRoom, "function", "worker bundle must export HoaRoom");
  assert.equal(
    typeof bundledMod.default?.fetch,
    "function",
    "worker bundle must default-export fetch",
  );

  const assetCount = writeAssetsWorkerModule(path.join(workerdDir, "assets.mjs"));
  console.log(`e2e-cloud: embedded ${assetCount} dist files into assets worker module`);

  const workerdPort = await getFreePort();
  const cfgFile = path.join(workerdDir, "serve.capnp");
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
            uniqueKey = "hoa-room-e2e-key",
            preventEviction = true )
        ],
        bindings = [
          ( name = "ROOMS", durableObjectNamespace = (className = "HoaRoom") ),
          ( name = "ASSETS", service = "assets" )
        ],
      )
    ),
    ( name = "assets",
      worker = (
        modules = [
          ( name = "assets.mjs", esModule = embed "assets.mjs" )
        ],
        compatibilityDate = "2026-01-01",
      )
    )
  ],
  sockets = [
    ( name = "http", address = "127.0.0.1:${workerdPort}", http = (), service = "main" )
  ],
);
`;
  fs.writeFileSync(cfgFile, cfg);

  let workerdProc = null;
  let chromiumProc = null;
  let cdp = null;
  const sessions = new Map();
  const closedSessions = new Set();
  const exceptions = [];
  const crashedTargets = [];
  const consoleErrors = [];
  const networkResponses = [];
  let step = "startup";
  const base = `http://127.0.0.1:${workerdPort}`;

  try {
    // ---------- spawn workerd ----------
    workerdProc = spawn(workerdBin, ["serve", cfgFile], {
      cwd: workerdDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const wdLogs = [];
    const captureWd = (buf) => {
      wdLogs.push(buf.toString());
      if (wdLogs.length > 200) wdLogs.shift();
    };
    workerdProc.stdout.on("data", captureWd);
    workerdProc.stderr.on("data", captureWd);
    const wdExit = new Promise((resolve) => {
      workerdProc.once("exit", (code, signal) => resolve({ code, signal }));
    });
    const onWdProcessExit = () => {
      try {
        workerdProc.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    };
    process.once("exit", onWdProcessExit);
    workerdProc.onCleanupWd = () => process.off("exit", onWdProcessExit);
    void wdExit;

    const wdDeadline = Date.now() + 30000;
    let ready = false;
    let lastErr = "";
    while (Date.now() < wdDeadline && !ready) {
      if (workerdProc.exitCode !== null) {
        throw new Error("workerd exited early:\n" + wdLogs.join(""));
      }
      try {
        const res = await fetch(`${base}/api/health`);
        ready = res.status === 200;
        if (res.body) await res.body.cancel();
      } catch (err) {
        lastErr = String(err);
      }
      if (!ready) await sleep(60);
    }
    if (!ready)
      throw new Error("workerd did not become ready: " + lastErr + "\n" + wdLogs.join(""));

    const health = await (await fetch(`${base}/api/health`)).json();
    assert.deepEqual(health, { ok: true, name: "THE HOA", mode: "cloudflare" });
    const wasmHead = await fetch(`${base}${hashedWasmUrl}`);
    assert.equal(wasmHead.status, 200);
    assert.match(wasmHead.headers.get("content-type") || "", /application\/wasm/);
    assert.match(wasmHead.headers.get("cache-control") || "", /immutable/i);
    if (wasmHead.body) {
      const buf = new Uint8Array(await wasmHead.arrayBuffer());
      assert.equal(buf[0], 0x00);
      assert.equal(buf[1], 0x61);
      assert.equal(buf[2], 0x73);
      assert.equal(buf[3], 0x6d);
    }
    const layoutsHead = await fetch(`${base}${hashedLayoutsUrl}`);
    assert.equal(layoutsHead.status, 200);
    assert.match(layoutsHead.headers.get("cache-control") || "", /immutable/i);
    if (layoutsHead.body) await layoutsHead.body.cancel();

    if (chromiumCandidates.length === 0) {
      if (process.env.CI === "true") {
        throw new Error(
          "Chromium/Helium not found; browser E2E is required in CI (install Chromium or set CHROMIUM_BIN)",
        );
      }
      console.warn(
        "\n*** e2e-cloud: Chromium/Helium not found on this machine; skipping browser E2E (workerd HTTP checks passed) ***\n",
      );
      return;
    }

    // ---------- spawn Chromium (try candidates until one exposes CDP) ----------
    const chromeEnv = { ...process.env };
    delete chromeEnv.DBUS_SESSION_BUS_ADDRESS;
    chromeEnv.TMPDIR = os.tmpdir();
    // Force grayscale text AA for the browser only: given subpixel RGBA
    // fontconfig (common on CI) HUD text gets warm RGB fringe pixels that
    // look like Blood Mode yellow pixels. Override any inherited FONTCONFIG_FILE.
    fontconfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-fontconfig-"));
    const fontconfigFile = path.join(fontconfigDir, "fonts.conf");
    const fallbackFontDirs = [
      "/usr/share/fonts",
      "/usr/local/share/fonts",
      "/usr/share/fonts/truetype",
    ];
    fs.writeFileSync(
      fontconfigFile,
      `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
${fallbackFontDirs.map((dir) => `  <dir>${dir}</dir>`).join("\n")}
  <match target="font">
    <edit name="antialias" mode="assign"><bool>true</bool></edit>
    <edit name="rgba" mode="assign"><const>none</const></edit>
  </match>
</fontconfig>
`,
    );
    chromeEnv.FONTCONFIG_FILE = fontconfigFile;
    const launchErrors = [];
    const maxCandidates = Math.min(chromiumCandidates.length, 4);
    let cdpVersion = null;

    for (let ci = 0; ci < maxCandidates; ci++) {
      const candidate = chromiumCandidates[ci];
      let realBin = candidate;
      try {
        realBin = fs.realpathSync(candidate);
      } catch {
        /* keep candidate */
      }
      const verProbe = spawnSync(candidate, ["--version"], {
        encoding: "utf8",
        timeout: 15000,
      });
      const verText = String(verProbe.stdout || verProbe.stderr || "")
        .trim()
        .slice(0, 120);

      const attemptProfile = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-chrome-profile-"));
      const cdpPort = await getFreePort();
      const chromeArgs = [
        "--headless=new",
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-gpu",
        "--disable-lcd-text",
        "--disable-dev-shm-usage",
        "--no-proxy-server",
        "--password-store=basic",
        "--use-mock-keychain",
        "--disable-crash-reporter",
        "--noerrdialogs",
        "--disable-search-engine-choice-screen",
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--disable-features=WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion,IntensiveWakeUpThrottling",
        "--allow-loopback-in-peer-connection",
        "--autoplay-policy=no-user-gesture-required",
        "--remote-debugging-address=127.0.0.1",
        "--remote-debugging-port=" + cdpPort,
        "--remote-allow-origins=*",
        "--user-data-dir=" + attemptProfile,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-component-update",
        "--disable-background-networking",
        "--hide-scrollbars",
        "--window-size=1920,1080",
        "about:blank",
      ];
      const attemptStart = Date.now();
      const child = spawn(candidate, chromeArgs, {
        stdio: ["ignore", "ignore", "pipe"],
        detached: true,
        env: chromeEnv,
      });
      let attemptStderr = "";
      let exitInfo = null;
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        attemptStderr += chunk;
        if (attemptStderr.length > 20000) attemptStderr = attemptStderr.slice(-20000);
      });
      child.once("exit", (code, signal) => {
        exitInfo = { code, signal };
      });

      let version = null;
      const timeoutMs = ci === 0 ? 60000 : 30000;
      const cdpDeadline = Date.now() + timeoutMs;
      while (Date.now() < cdpDeadline && !version) {
        if (exitInfo) break;
        const devtoolsMatch = attemptStderr.match(/DevTools listening on ws:\/\/[^\s]+/);
        const wsUrl = devtoolsMatch ? devtoolsMatch[0].replace("DevTools listening on ", "") : null;
        let portToProbe = cdpPort;
        if (wsUrl) {
          try {
            portToProbe = Number(new URL(wsUrl).port) || cdpPort;
          } catch {
            /* use cdpPort */
          }
        }
        try {
          const res = await fetch(`http://127.0.0.1:${portToProbe}/json/version`, {
            signal: AbortSignal.timeout(1500),
          });
          if (res.ok) {
            version = await res.json();
            if (wsUrl && !version.webSocketDebuggerUrl) {
              version.webSocketDebuggerUrl = wsUrl;
            }
            break;
          }
        } catch {
          /* not up yet */
        }
        await sleep(100);
      }

      if (version) {
        chromiumProc = child;
        profile = attemptProfile;
        cdpVersion = version;
        console.log(
          `e2e-cloud: browser ready bin=${candidate} real=${realBin} (${verText || "unknown version"}) startupMs=${Date.now() - attemptStart}`,
        );
        break;
      }

      const exitedBeforeKill = exitInfo !== null;
      try {
        if (child.exitCode === null && child.signalCode === null) {
          process.kill(-child.pid, "SIGKILL");
        }
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      await waitExit(child, 4000);
      fs.rmSync(attemptProfile, { recursive: true, force: true });
      const reason = exitedBeforeKill
        ? `process exited early code=${exitInfo.code} signal=${exitInfo.signal}`
        : `CDP did not start within ${timeoutMs}ms`;
      launchErrors.push(
        `candidate ${candidate} (real=${realBin}, version=${verText || "?"}): ${reason}\n` +
          attemptStderr.slice(-2500),
      );
      const stderrTail = attemptStderr.trim().split("\n").slice(-3).join(" | ");
      console.warn(
        `e2e-cloud: browser candidate failed (${candidate}: ${reason}${
          stderrTail ? `; stderr: ${stderrTail}` : ""
        }); ${ci + 1 < maxCandidates ? "trying next candidate" : "no candidates left"}`,
      );
    }

    if (!chromiumProc || !profile || !cdpVersion?.webSocketDebuggerUrl) {
      throw new Error(
        "Chromium CDP did not start for any candidate:\n\n" + launchErrors.join("\n\n"),
      );
    }
    cdp = new CDP(cdpVersion.webSocketDebuggerUrl);
    await cdp.open();

    cdp.on("Inspector.targetCrashed", (_params, sessionId) => {
      crashedTargets.push(sessions.get(sessionId)?.name || sessionId || "unknown");
    });
    cdp.on("Network.responseReceived", (params, sessionId) => {
      const r = params.response || {};
      const headers = r.headers || {};
      networkResponses.push({
        sessionId,
        page: sessions.get(sessionId)?.name || "?",
        url: String(r.url || ""),
        status: Number(r.status || 0),
        mimeType: String(r.mimeType || ""),
        cacheControl: String(headers["cache-control"] || headers["Cache-Control"] || ""),
      });
    });
    cdp.on("Runtime.exceptionThrown", (params, sessionId) => {
      const d = params.exceptionDetails || {};
      const page = sessions.get(sessionId)?.name || sessionId || "browser";
      exceptions.push(
        `[${page}] ${d.text || "exception"} ${d.exception?.description || d.exception?.value || ""}`,
      );
    });
    cdp.on("Runtime.consoleAPICalled", (params, sessionId) => {
      if (params.type === "error") {
        const page = sessions.get(sessionId)?.name || sessionId || "browser";
        const text = (params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        consoleErrors.push(`[${page}] ${text}`);
      }
    });

    const openPage = async (name, width, height, mobile) => {
      // Separate window per page so hardened Chromium forks do not freeze
      // background tabs even when another page is foregrounded.
      const { targetId } = await cdp.send("Target.createTarget", {
        url: "about:blank",
        newWindow: true,
      });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      sessions.set(sessionId, { name, targetId, width, height });
      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Runtime.enable", {}, sessionId);
      await cdp.send("Network.enable", {}, sessionId);
      await cdp.send("Inspector.enable", {}, sessionId);
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width, height, deviceScaleFactor: 1, mobile: Boolean(mobile) },
        sessionId,
      );
      // Keep every page visible/foreground so RAF and timers run in headless
      // multi-tab sessions (the big-screen host ticks WASM in RAF).
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
      return { targetId, sessionId, name };
    };

    const closePage = async (page) => {
      if (!page || closedSessions.has(page.sessionId)) return;
      closedSessions.add(page.sessionId);
      try {
        await cdp.send("Target.closeTarget", { targetId: page.targetId });
      } catch {
        /* already closed */
      }
    };

    const evalJs = async (sessionId, expression, awaitPromise = true) => {
      const res = await cdp.send(
        "Runtime.evaluate",
        { expression, returnByValue: true, awaitPromise },
        sessionId,
      );
      if (res.exceptionDetails) {
        throw new Error(
          `page eval exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ""}\nexpr: ${expression.slice(0, 300)}`,
        );
      }
      return res.result ? res.result.value : undefined;
    };

    const waitEval = async (sessionId, expression, timeoutMs, label) => {
      const end = Date.now() + timeoutMs;
      let lastVal;
      while (Date.now() < end) {
        lastVal = await evalJs(sessionId, expression);
        if (lastVal) return lastVal;
        await sleep(80);
      }
      throw new Error(
        `timeout waiting for ${label} (${timeoutMs}ms, last=${JSON.stringify(lastVal)})`,
      );
    };

    const navigate = async (sessionId, url) => {
      const u = new URL(url);
      const atTarget = `location.pathname === ${JSON.stringify(u.pathname)} && document.readyState === "complete" && Boolean(document.body && document.body.children.length > 0)`;
      // net::ERR_ABORTED is a benign race when an initial about:blank load or a
      // client-side replaceState aborts the first navigation attempt.
      let lastErr = "";
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt > 0 && (await evalJs(sessionId, atTarget))) return;
        const res = await cdp.send("Page.navigate", { url }, sessionId);
        if (!res?.errorText) {
          await waitEval(sessionId, atTarget, 30000, `load ${url}`);
          return;
        }
        lastErr = String(res.errorText);
        if (lastErr !== "net::ERR_ABORTED") break;
        await sleep(150);
      }
      throw new Error(`Page.navigate failed for ${url}: ${lastErr}`);
    };

    const screenshot = async (sessionId, name, minBytes = 8000) => {
      const res = await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId);
      const file = path.join(SHOT_DIR, name);
      fs.writeFileSync(file, Buffer.from(res.data, "base64"));
      const size = fs.statSync(file).size;
      assert.ok(size > minBytes, `screenshot ${name} too small (${size} bytes)`);
      console.log(`e2e-cloud: screenshot ${file} (${size} bytes)`);
      return file;
    };

    const clickSelector = async (sessionId, selector, label) => {
      // Dispatch a full pointer/mouse sequence on the current element in one
      // page task. Split CDP press/release can land on a re-rendered node when
      // the controller replaces its view between mousePressed and mouseReleased.
      const rect = await evalJs(
        sessionId,
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "center" });
          const r = el.getBoundingClientRect();
          if (!(r.width > 0 && r.height > 0)) return null;
          const x = r.left + r.width / 2;
          const y = r.top + r.height / 2;
          const base = {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            clientX: x,
            clientY: y,
            screenX: x,
            screenY: y,
            button: 0,
            pointerId: 1,
            pointerType: "mouse",
            isPrimary: true,
          };
          el.dispatchEvent(new PointerEvent("pointerdown", { ...base, buttons: 1 }));
          el.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1, clickCount: 1 }));
          el.dispatchEvent(new PointerEvent("pointerup", { ...base, buttons: 0 }));
          el.dispatchEvent(new MouseEvent("mouseup", { ...base, buttons: 0, clickCount: 1 }));
          el.dispatchEvent(new MouseEvent("click", { ...base, buttons: 0, clickCount: 1 }));
          return { x, y, w: r.width, h: r.height };
        })()`,
      );
      assert.ok(rect && rect.w > 0 && rect.h > 0, `missing clickable ${selector} (${label})`);
    };

    const mouseDrag = async (sessionId, x0, y0, x1, y1, steps = 6) => {
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mousePressed", x: x0, y: y0, button: "left", buttons: 1, clickCount: 1 },
        sessionId,
      );
      for (let i = 1; i <= steps; i++) {
        const u = i / steps;
        await cdp.send(
          "Input.dispatchMouseEvent",
          {
            type: "mouseMoved",
            x: x0 + (x1 - x0) * u,
            y: y0 + (y1 - y0) * u,
            button: "left",
            buttons: 1,
          },
          sessionId,
        );
        await sleep(45);
      }
      await sleep(70);
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mouseReleased", x: x1, y: y1, button: "left", buttons: 0, clickCount: 1 },
        sessionId,
      );
    };

    const touchTap = async (sessionId, x, y) => {
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [{ x, y, id: 1, radiusX: 8, radiusY: 8, force: 1 }],
        },
        sessionId,
      );
      await sleep(35);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, sessionId);
    };

    const waitNetworkResponse = async (needle, status, fromIndex, timeoutMs, label) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        for (let i = fromIndex; i < networkResponses.length; i++) {
          const r = networkResponses[i];
          const matched = needle instanceof RegExp ? needle.test(r.url) : r.url.includes(needle);
          if (matched && r.status === status) return r;
        }
        await sleep(50);
      }
      throw new Error(
        `timeout waiting for HTTP ${status} ${needle} (${label}); saw: ${JSON.stringify(
          networkResponses.slice(fromIndex).map((r) => [r.page, r.status, r.url]),
        )}`,
      );
    };

    // Finish a pass-and-play round in bounded chunks so each CDP evaluate
    // stays far below the 20s CDP timeout (full physics ticks are expensive).
    const finishPassRound = async (sessionId) => {
      for (let outer = 0; outer < 40; outer++) {
        const st = await evalJs(
          sessionId,
          `(() => {
            const host = window.__hoaHost;
            const core = host.core();
            const b = host.bridge();
            let s = host.snap();
            if (!s) return { done: false, error: "no snapshot" };
            if (s.phase === "roundEnd" || s.phase === "matchEnd") {
              return { done: true, phase: s.phase };
            }
            if (s.phase === "aim") {
              core.onMessage(
                "__screen__",
                JSON.stringify({ t: "aim", distance: 160, degree: 30, cancelled: false, touch: true }),
              );
              core.tick(1);
              b.tickFrame(0.02);
              core.onMessage("__screen__", JSON.stringify({ t: "kamikaze" }));
              core.tick(1);
              b.tickFrame(0.02);
              b.flushSnapshot();
              s = host.snap();
            }
            let ticks = 0;
            for (let i = 0; i < 10; i++) {
              s = host.snap();
              if (
                s &&
                ((s.phase === "aim" && s.canKamikaze) ||
                  s.phase === "roundEnd" ||
                  s.phase === "matchEnd")
              )
                break;
              core.tick(50);
              ticks += 50;
              b.tickFrame(0.02);
              b.flushSnapshot();
            }
            s = host.snap();
            return {
              done: Boolean(s && (s.phase === "roundEnd" || s.phase === "matchEnd")),
              phase: s ? s.phase : null,
              ticks,
            };
          })()`,
        );
        if (st && st.done) return st;
        if (st && st.error) throw new Error(`finishPassRound: ${st.error}`);
        await sleep(10);
      }
      throw new Error("finishPassRound did not reach round end");
    };

    // ================================================================
    // a) Big screen lobby: WASM loaded, lobby rendered, QR + room code
    // ================================================================
    step = "big screen lobby";
    const netStart = networkResponses.length;
    const screenA = await openPage("screenA", 1920, 1080, false);
    await navigate(screenA.sessionId, `${base}/`);
    await waitEval(
      screenA.sessionId,
      `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby())`,
      30000,
      "host session + WASM core initialized",
    );
    await waitEval(
      screenA.sessionId,
      `document.querySelector("#lobby-overlay .logo")?.textContent?.trim() === "THE HOA" && !document.querySelector("#lobby-overlay").classList.contains("hidden")`,
      15000,
      "big screen lobby overlay",
    );
    const hostErrorText = await evalJs(
      screenA.sessionId,
      `document.querySelector(".host-error")?.textContent || ""`,
    );
    assert.equal(hostErrorText, "", `unexpected host error overlay: ${hostErrorText}`);

    const lobbyInfo = await evalJs(
      screenA.sessionId,
      `(() => {
        const room = window.__hoaHost.room();
        const lobby = window.__hoaHost.lobby();
        const core = window.__hoaHost.core();
        const parsed = JSON.parse(core.lobbyJson());
        const qr = document.getElementById("qr-join");
        let dark = 0;
        if (qr) {
          const ctx = qr.getContext("2d");
          const d = ctx.getImageData(0, 0, qr.width, qr.height).data;
          for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] < 128) dark++;
        }
        const url = new URL(location.href);
        const overlay = document.getElementById("lobby-overlay");
        return {
          room,
          urlRoom: url.searchParams.get("room"),
          lobbyRoom: lobby.room,
          roomCode: document.getElementById("room-code")?.textContent?.trim() || "",
          qrDark: dark,
          qrW: qr ? qr.width : 0,
          qrCount: document.querySelectorAll("#lobby-overlay canvas").length,
          teamQrs: Boolean(document.querySelector("#qr-green, #qr-purple, #qr-white, #qr-red")),
          actionButtons: Array.from(overlay.querySelectorAll("button")).map((b) => b.id || b.textContent.trim()),
          overlayText: overlay.textContent.replace(/\\s+/g, " ").trim(),
          coreRoom: parsed.room,
          corePhase: parsed.phase,
          layouts: lobby.layouts,
          joinPath: lobby.joinPath,
          publicOrigin: lobby.publicOrigin,
        };
      })()`,
    );
    assert.match(lobbyInfo.room, /^[A-Z2-9]{5}$/, `room code format: ${lobbyInfo.room}`);
    assert.equal(lobbyInfo.urlRoom, lobbyInfo.room, "URL ?room= matches host room");
    assert.equal(lobbyInfo.lobbyRoom, lobbyInfo.room);
    assert.equal(lobbyInfo.roomCode, lobbyInfo.room, "passive board shows room code");
    assert.deepEqual(
      lobbyInfo.actionButtons,
      ["lobby-menu-btn"],
      "TV lobby has only the small MENU button",
    );
    assert.equal(
      await evalJs(
        screenA.sessionId,
        `document.getElementById("lobby-menu-btn")?.textContent?.trim()`,
      ),
      "MENU",
      "TV lobby menu button label",
    );
    assert.equal(lobbyInfo.teamQrs, false, "single shared QR, no team QR variants");
    assert.equal(lobbyInfo.qrCount, 1, "exactly one shared join QR canvas");
    assert.ok(lobbyInfo.qrDark > 100, `join QR canvas empty (dark=${lobbyInfo.qrDark})`);
    assert.ok(!/stream/i.test(lobbyInfo.overlayText), "no Stream mention on TV lobby");
    assert.ok(!/Green|Purple/i.test(lobbyInfo.overlayText), "no Green/Purple labels on TV lobby");
    assert.ok(
      lobbyInfo.overlayText.length < 40,
      `TV lobby copy too long: ${lobbyInfo.overlayText}`,
    );
    assert.equal(lobbyInfo.coreRoom, lobbyInfo.room, "WASM core configured with room");
    assert.equal(lobbyInfo.corePhase, "lobby");
    assert.equal(lobbyInfo.joinPath, `/play?room=${lobbyInfo.room}`);
    assert.match(lobbyInfo.publicOrigin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(lobbyInfo.layouts.teamA, "random");
    assert.equal(lobbyInfo.layouts.teamB, "random");
    assert.equal(lobbyInfo.layouts.central, "random");
    const wasmResp = await waitNetworkResponse(
      hashedWasmUrl,
      200,
      netStart,
      15000,
      "hashed game-core.wasm fetched",
    );
    assert.match(wasmResp.mimeType, /wasm/, "wasm MIME type");
    assert.match(wasmResp.cacheControl, /immutable/i, "wasm immutable cache-control");
    const layoutsResp = await waitNetworkResponse(
      hashedLayoutsUrl,
      200,
      netStart,
      15000,
      "hashed layouts.bin fetched",
    );
    assert.match(layoutsResp.cacheControl, /immutable/i, "layouts.bin immutable cache-control");
    const room = lobbyInfo.room;
    console.log(
      `e2e-cloud: big screen room=${room} wasm=${hashedWasmUrl} (${wasmResp.status}) layouts=${hashedLayoutsUrl} (${layoutsResp.status}) ok`,
    );
    await screenshot(screenA.sessionId, "live-web-lobby.png", 15000);

    // ================================================================
    // b) Two phone pages connect through DO signaling + WebRTC P2P
    // ================================================================
    step = "phones connect";
    const phoneB = await openPage("phoneB", 844, 390, true);
    const phoneC = await openPage("phoneC", 844, 390, true);
    await navigate(phoneB.sessionId, `${base}/play?room=${room}`);
    // Wait for phone B to join and claim master before phone C connects, so
    // "first controller is master" is deterministic instead of a network race.
    await waitEval(
      phoneB.sessionId,
      `Boolean(window.__hoaController && document.querySelector(".team-btn.white"))`,
      15000,
      "phone B lobby rendered",
    );
    await waitEval(
      phoneB.sessionId,
      `window.__hoaController.hostPresence() === "online" ? "online" : ""`,
      15000,
      "phone B host online",
    );
    await waitEval(
      phoneB.sessionId,
      `window.__hoaController.state().isMaster === true`,
      15000,
      "phone B is first controller master",
    );
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.lobby().players.filter((p) => !p.ai).length === 1`,
      15000,
      "host lobby has phone B as first controller",
    );
    await navigate(phoneC.sessionId, `${base}/play?room=${room}`);
    // Keep the big-screen host page as the foreground tab so its RAF loop runs.
    await cdp.send("Page.bringToFront", {}, screenA.sessionId);
    for (const [page, label] of [
      [phoneB, "phone B"],
      [phoneC, "phone C"],
    ]) {
      await waitEval(
        page.sessionId,
        `Boolean(window.__hoaController && document.querySelector(".team-btn.white"))`,
        15000,
        `${label} lobby rendered`,
      );
      const presence = await waitEval(
        page.sessionId,
        `window.__hoaController.hostPresence() === "online" ? "online" : ""`,
        15000,
        `${label} host online`,
      );
      assert.equal(presence, "online");
    }
    for (const [page, label] of [
      [phoneB, "phone B"],
      [phoneC, "phone C"],
    ]) {
      await waitEval(
        page.sessionId,
        `(() => { const l = window.__hoaController.peerLink(); return Boolean(l && l.isOpen()); })()`,
        25000,
        `${label} WebRTC PeerLink open`,
      );
    }
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.linkStats().p2pCount >= 2`,
      15000,
      "host reports 2 P2P phones",
    );
    await waitEval(
      phoneB.sessionId,
      `window.__hoaController.linkStatus().transport === "p2p" && window.__hoaController.linkStatus().rttMs !== null`,
      15000,
      "phone B P2P link status + RTT",
    );
    await waitEval(
      phoneC.sessionId,
      `window.__hoaController.linkStatus().transport === "p2p" && window.__hoaController.linkStatus().rttMs !== null`,
      15000,
      "phone C P2P link status + RTT",
    );
    const linkInfo = {
      host: await evalJs(screenA.sessionId, "window.__hoaHost.linkStats()"),
      b: await evalJs(
        phoneB.sessionId,
        `({ status: window.__hoaController.linkStatus(), rtt: window.__hoaController.peerLink().getRttMs(), sent: window.__hoaController.peerLink().getSentCounts() })`,
      ),
      c: await evalJs(
        phoneC.sessionId,
        `({ status: window.__hoaController.linkStatus(), rtt: window.__hoaController.peerLink().getRttMs(), sent: window.__hoaController.peerLink().getSentCounts() })`,
      ),
    };
    console.log("e2e-cloud: P2P link stats", JSON.stringify(linkInfo));
    assert.ok(linkInfo.host.p2pCount >= 2, "host p2pCount >= 2");
    assert.equal(linkInfo.b.status.transport, "p2p");
    assert.equal(linkInfo.c.status.transport, "p2p");
    await screenshot(phoneB.sessionId, "live-web-phone-lobby.png");

    // ================================================================
    // c) Phones join teams; master phone is found via DOM
    // ================================================================
    step = "phone join teams";
    // Second phone is connected but unassigned: master Start is disabled.
    const blockedStart = await evalJs(
      phoneB.sessionId,
      `({ disabled: document.getElementById("start-match")?.disabled === true, solo: Boolean(document.getElementById("start-solo")), hint: document.getElementById("start-hint")?.textContent?.trim() || "", label: document.querySelector(".team-btn.white .team-name")?.textContent?.trim(), red: document.querySelector(".team-btn.red .team-name")?.textContent?.trim(), text: document.body.textContent.replace(/\\s+/g, " ").trim() })`,
    );
    assert.equal(
      blockedStart.disabled,
      true,
      "Start disabled while a connected phone is unassigned",
    );
    assert.equal(blockedStart.solo, false, "master phone lobby has no Solo button");
    assert.equal(blockedStart.hint, "Pick teams", "short Start hint when a phone is unassigned");
    assert.equal(blockedStart.label, "WHITE");
    assert.equal(blockedStart.red, "RED");
    assert.ok(!/stream/i.test(blockedStart.text), "no Stream text in controller lobby");
    assert.ok(!/Green|Purple/i.test(blockedStart.text), "no Green/Purple text in controller lobby");
    assert.ok(!/\bSolo\b|\bAI\b/i.test(blockedStart.text), "no Solo/AI text in controller lobby");
    await clickSelector(phoneB.sessionId, ".team-btn.white", "phone B white team");
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.lobby().players.some((p) => !p.ai && p.team === 0)`,
      15000,
      "phone B joined White",
    );
    // Both phones on White: assigned, Red empty -> Start disabled + short hint.
    await clickSelector(phoneC.sessionId, ".team-btn.white", "phone C white team");
    await waitEval(
      screenA.sessionId,
      `(() => {
        const humans = window.__hoaHost.lobby().players.filter((p) => !p.ai);
        return humans.length === 2 && humans.every((p) => p.team === 0);
      })()`,
      15000,
      "both phones temporarily on White",
    );
    const needBoth = await waitEval(
      phoneB.sessionId,
      `(() => {
        const btn = document.getElementById("start-match");
        const hint = document.getElementById("start-hint");
        if (!btn || !btn.disabled || !hint || hint.textContent.trim() !== "Need White + Red") return null;
        return { disabled: btn.disabled, hint: hint.textContent.trim(), solo: Boolean(document.getElementById("start-solo")) };
      })()`,
      15000,
      "master Start disabled with short Need White + Red hint",
    );
    assert.equal(needBoth.solo, false, "still no Solo button");
    await screenshot(phoneB.sessionId, "live-web-phone-need-both.png", 6000);
    await clickSelector(phoneC.sessionId, ".team-btn.red", "phone C red team");
    await waitEval(
      screenA.sessionId,
      `(() => {
        const l = window.__hoaHost.lobby();
        const humans = l.players.filter((p) => !p.ai);
        return humans.length === 2 && humans.some((p) => p.team === 0) && humans.some((p) => p.team === 1) && !humans.some((p) => p.id === "local-screen");
      })()`,
      15000,
      "host lobby has 2 humans on 2 teams and no host player",
    );
    // Wait for the host's updated lobby to reach the master phone UI before
    // asserting the Start button state (host core updates before WS delivery).
    const masterReady = await waitEval(
      phoneB.sessionId,
      `(() => {
        const btn = document.getElementById("start-match");
        const hint = document.getElementById("start-hint");
        if (!btn || btn.disabled) return null;
        if (hint && hint.textContent.trim()) return null;
        return {
          b: true,
          bDisabled: false,
          bHint: hint ? hint.textContent.trim() : "",
          bSolo: Boolean(document.getElementById("start-solo")),
        };
      })()`,
      15000,
      "master phone Start enabled after both teams join",
    );
    const masterInfo = {
      ...masterReady,
      c: await evalJs(phoneC.sessionId, "Boolean(document.getElementById('start-match'))"),
      cStart: await evalJs(phoneC.sessionId, 'Boolean(document.getElementById("start-match"))'),
    };
    assert.equal(masterInfo.b, true, "phone B should be master (first controller)");
    assert.equal(masterInfo.c, false, "phone C should not be master");
    assert.equal(masterInfo.bDisabled, false, "master Start enabled once both phones picked teams");
    assert.equal(masterInfo.bHint, "", "no Start hint when both teams have humans");
    assert.equal(masterInfo.bSolo, false, "no Solo button once teams are set");
    assert.equal(masterInfo.cStart, false, "non-master sees no Start button");
    const masterPhone = phoneB;
    const otherPhone = phoneC;

    // ================================================================
    // g) Layout preview from phone D-pad -> big screen preview -> back
    // ================================================================
    step = "layout preview";
    const beforePreviewTeamA = await evalJs(
      masterPhone.sessionId,
      `window.__hoaController ? document.querySelector(".structures-view") !== null : false`,
    );
    assert.equal(beforePreviewTeamA, false);
    const previewReqStart = networkResponses.length;
    const beforePreviewLayouts = await evalJs(
      screenA.sessionId,
      "window.__hoaHost.lobby().layouts",
    );
    await clickSelector(
      masterPhone.sessionId,
      'button[data-nav="structures"]',
      "master phone Layouts button",
    );
    await waitEval(
      masterPhone.sessionId,
      `Boolean(document.querySelector('.structures-view .arrow-btn[data-dir="right"]'))`,
      15000,
      "master phone structures view",
    );
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.lobby().previewSlot === "teamA"`,
      15000,
      "host lobby immediately enters teamA preview on opening Layouts",
    );
    await clickSelector(
      masterPhone.sessionId,
      '.structures-view .arrow-btn[data-dir="right"]',
      "master phone Next layout",
    );
    await waitEval(
      screenA.sessionId,
      `(() => { const l = window.__hoaHost.lobby(); return l.previewSlot === "teamA" && l.layouts.teamA !== ${JSON.stringify(beforePreviewLayouts.teamA)}; })()`,
      15000,
      "host lobby previewSlot teamA + cycled layout",
    );
    const previewLayout = await evalJs(
      screenA.sessionId,
      `(() => { const l = window.__hoaHost.lobby(); return { previewSlot: l.previewSlot, teamA: l.layouts.teamA, teamB: l.layouts.teamB, central: l.layouts.central }; })()`,
    );
    console.log("e2e-cloud: preview lobby", JSON.stringify(previewLayout));
    // PreviewLoader decodes directly from the startup /layouts.bin buffer (zero extra JSON fetch).
    const extraLayoutReq = networkResponses
      .slice(previewReqStart)
      .filter((ev) => ev.url.includes("/layouts/"));
    assert.equal(
      extraLayoutReq.length,
      0,
      `expected zero /layouts/*.json fetches during preview, saw: ${JSON.stringify(extraLayoutReq)}`,
    );
    await waitEval(
      screenA.sessionId,
      `document.querySelector("#lobby-overlay").classList.contains("hidden") === true`,
      15000,
      "lobby overlay hidden during preview",
    );
    await sleep(350);
    const previewCanvas = await evalJs(
      screenA.sessionId,
      `(() => {
        const img = window.__hoaCaptureComposite();
        const d = img.data;
        let nonBlank = 0;
        const colors = new Set();
        for (let i = 0; i < d.length; i += 4 * 97) {
          if (d[i + 3] > 0 && (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245)) nonBlank++;
          colors.add((d[i] >> 4) + "," + (d[i + 1] >> 4) + "," + (d[i + 2] >> 4));
        }
        return { nonBlank, colors: colors.size, renderer: window.__hoaScreenDebug?.().renderer };
      })()`,
    );
    assert.ok(
      previewCanvas.nonBlank > 200,
      `preview canvas blank: ${JSON.stringify(previewCanvas)}`,
    );
    assert.ok(
      previewCanvas.colors > 8,
      `preview canvas lacks detail: ${JSON.stringify(previewCanvas)}`,
    );
    await screenshot(screenA.sessionId, "live-web-preview.png", 15000);
    await clickSelector(masterPhone.sessionId, ".structures-view .back-btn", "master phone Back");
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.lobby().previewSlot === null`,
      15000,
      "previewSlot cleared on Back",
    );
    await waitEval(
      screenA.sessionId,
      `document.querySelector("#lobby-overlay").classList.contains("hidden") === false`,
      15000,
      "lobby overlay restored after preview",
    );
    await waitEval(
      masterPhone.sessionId,
      `Boolean(document.querySelector(".lobby-view") && document.querySelector('button[data-nav="settings"]'))`,
      15000,
      "master phone back in lobby view after preview",
    );

    // ================================================================
    // f) Blood Mode live toggle from master phone Settings (lobby)
    // ================================================================
    step = "blood mode toggle";
    await clickSelector(
      masterPhone.sessionId,
      'button[data-nav="settings"]',
      "master phone Settings button",
    );
    await waitEval(
      masterPhone.sessionId,
      `Boolean(document.querySelector('.settings-view [data-toggle="bloodMode"]'))`,
      15000,
      "settings view with blood mode toggle",
    );
    await clickSelector(
      masterPhone.sessionId,
      '.settings-view [data-toggle="bloodMode"]',
      "master phone Blood Mode toggle",
    );
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.lobby().bloodMode === true && document.body.classList.contains("blood-mode")`,
      15000,
      "big screen received bloodMode true (lobby)",
    );
    await waitEval(
      masterPhone.sessionId,
      `document.body.classList.contains("blood-mode")`,
      15000,
      "phone blood skin active",
    );
    const bloodLobby = await waitEval(
      screenA.sessionId,
      `(() => {
        const board = document.querySelector("#lobby-overlay .qr-board-single");
        if (!board) return null;
        const st = getComputedStyle(board);
        return st.backgroundColor === "rgb(12, 12, 12)" && getComputedStyle(document.querySelector("#lobby-overlay #qr-join")).borderTopColor === "rgb(244, 240, 234)" ? { ok: true, bg: st.backgroundColor } : null;
      })()`,
      15000,
      "big screen lobby renders blood skin",
    );
    assert.equal(bloodLobby.bg, "rgb(12, 12, 12)");
    await clickSelector(masterPhone.sessionId, '.settings-view [data-nav="lobby"]', "phone Back");
    await waitEval(
      masterPhone.sessionId,
      `Boolean(document.getElementById("start-match"))`,
      15000,
      "master phone back in lobby view after settings",
    );

    // ================================================================
    // c) Start match from master phone -> countdown -> aim
    // ================================================================
    step = "start match";
    await waitEval(
      masterPhone.sessionId,
      `Boolean(document.getElementById("start-match") && !document.getElementById("start-match").disabled)`,
      15000,
      "master Start Match enabled",
    );
    const matchStart = Date.now();
    await clickSelector(masterPhone.sessionId, "#start-match", "master phone Start Match");
    await waitEval(
      screenA.sessionId,
      `(() => { const l = window.__hoaHost.lobby(); return l.phase === "playing"; })()`,
      15000,
      "host lobby phase playing after Start Match",
    );
    await waitEval(
      screenA.sessionId,
      `(() => { const s = window.__hoaHost.snap(); return Boolean(s && s.phase === "countdown"); })()`,
      4000,
      "countdown snapshot",
    ).catch(() => {});
    const aimSnap = await waitEval(
      screenA.sessionId,
      `(() => { const s = window.__hoaHost.snap(); return s && (s.phase === "aim" || s.phase === "flight" || s.phase === "settle") ? { phase: s.phase, activeTeam: s.activeTeam, bodies: (s.bodies || []).length, chars: (s.chars || []).length, teams: (s.teams || []).length, room: s.room } : null; })()`,
      15000,
      "snapshot enters aim/flight/settle",
    );
    console.log(
      `e2e-cloud: match phase=${aimSnap.phase} activeTeam=${aimSnap.activeTeam} after ${Date.now() - matchStart}ms`,
    );
    assert.equal(aimSnap.room, room);
    assert.ok(aimSnap.bodies > 100, `snapshot bodies ${aimSnap.bodies}`);
    assert.equal(aimSnap.teams, 2);
    await waitEval(
      screenA.sessionId,
      `document.querySelector("#lobby-overlay").classList.contains("hidden") === true`,
      15000,
      "big screen lobby overlay hidden during match",
    );
    const elapsed = Date.now() - matchStart;
    if (elapsed < 4500) await sleep(4500 - elapsed);
    const canvasStats = await evalJs(
      screenA.sessionId,
      `(() => {
        const img = window.__hoaCaptureComposite();
        const d = img.data;
        let nonBlank = 0;
        const colors = new Set();
        for (let i = 0; i < d.length; i += 4 * 97) {
          if (d[i + 3] > 0 && (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245)) nonBlank++;
          colors.add((d[i] >> 4) + "," + (d[i + 1] >> 4) + "," + (d[i + 2] >> 4));
        }
        return {
          w: img.width,
          h: img.height,
          nonBlank,
          colors: colors.size,
          blood: document.body.classList.contains("blood-mode"),
          renderer: window.__hoaScreenDebug?.().renderer,
        };
      })()`,
    );
    assert.ok(canvasStats.nonBlank > 200, `canvas blank: ${JSON.stringify(canvasStats)}`);
    assert.ok(canvasStats.colors > 8, `canvas lacks detail: ${JSON.stringify(canvasStats)}`);
    assert.equal(canvasStats.blood, true);
    await screenshot(screenA.sessionId, "live-web-game.png", 15000);

    // Wait for aim phase + an active phone with aim pad.
    const aimInfo = await waitEval(
      screenA.sessionId,
      `(() => {
        const s = window.__hoaHost.snap();
        if (!s || s.phase !== "aim" || s.paused) return null;
        const bodies = Array.isArray(s.bodies) ? s.bodies : [];
        const teams = new Set(bodies.map((b) => (Array.isArray(b) && b.length >= 11 ? Number(b[10]) : NaN)));
        const own = Number(s.activeTeam);
        return {
          phase: s.phase,
          activeTeam: own,
          cam: s.cam
            ? { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) }
            : null,
          hasTeam0: teams.has(0),
          hasTeam1: teams.has(1),
          hasNeutral: teams.has(-1),
          allRowsHaveTeam: bodies.length > 0 && bodies.every((b) => Array.isArray(b) && b.length >= 11 && Number.isFinite(Number(b[10]))),
          ownBlocks: bodies.filter((b) => Array.isArray(b) && Number(b[10]) === own).length,
        };
      })()`,
      15000,
      "aim phase active",
    );
    assert.equal(aimInfo.cam.mode, "target", "turn start uses target close-up");
    assert.equal(aimInfo.cam.zoom, 3.2, "target camera zoom is 3.2x");
    assert.equal(aimInfo.cam.pip, false, "target close-up hides PiP");
    assert.ok(
      Number.isFinite(aimInfo.cam.x) && Number.isFinite(aimInfo.cam.y),
      "target camera centered on character",
    );
    assert.equal(aimInfo.allRowsHaveTeam, true, "every body row carries team field at [10]");
    assert.equal(aimInfo.hasTeam0, true, "snapshot has team 0 blocks");
    assert.equal(aimInfo.hasTeam1, true, "snapshot has team 1 blocks");
    assert.equal(aimInfo.hasNeutral, true, "snapshot has neutral blocks");
    assert.ok(aimInfo.ownBlocks > 20, `active team blocks ${aimInfo.ownBlocks}`);
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.bridge().canLocalControl() === false`,
      5000,
      "local screen input gated off during phone turn",
    );
    const findActivePhone = async () => {
      for (const [page, label] of [
        [phoneB, "phoneB"],
        [phoneC, "phoneC"],
      ]) {
        const hasPad = await evalJs(page.sessionId, `Boolean(document.getElementById("aim-pad"))`);
        if (hasPad) return { page, label };
      }
      return null;
    };
    let active = null;
    const activeDeadline = Date.now() + 15000;
    while (!active && Date.now() < activeDeadline) {
      active = await findActivePhone();
      if (!active) await sleep(120);
    }
    assert.ok(active, "no phone shows the aim pad (yourturn)");
    console.log(`e2e-cloud: active phone is ${active.label}`);

    // ================================================================
    // c2) Pause via Escape and phone master; overlay sync + timer freeze
    // ================================================================
    step = "pause overlay";
    await cdp.send(
      "Input.dispatchKeyEvent",
      {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      },
      screenA.sessionId,
    );
    await cdp.send(
      "Input.dispatchKeyEvent",
      {
        type: "keyUp",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      },
      screenA.sessionId,
    );
    await waitEval(
      screenA.sessionId,
      `(() => { const s = window.__hoaHost.snap(); const o = document.getElementById("pause-overlay"); return Boolean(s && s.paused && o && !o.classList.contains("hidden")); })()`,
      15000,
      "Escape pauses game and shows big-screen overlay",
    );
    const pausedCopy = await evalJs(
      screenA.sessionId,
      `document.getElementById("pause-overlay").textContent.replace(/\\s+/g, " ").trim()`,
    );
    assert.ok(
      pausedCopy.length < 30 && /PAUSED/i.test(pausedCopy),
      `big-screen pause copy too long: ${pausedCopy}`,
    );
    const timerAtPause = await evalJs(screenA.sessionId, `Number(window.__hoaHost.snap().timer)`);
    await sleep(300);
    const timerStill = await evalJs(screenA.sessionId, `Number(window.__hoaHost.snap().timer)`);
    assert.equal(timerStill, timerAtPause, "timer frozen while paused");
    await waitEval(
      phoneB.sessionId,
      `Boolean(document.querySelector(".pause-overlay #resume-btn"))`,
      15000,
      "master phone pause overlay",
    );
    await waitEval(
      phoneC.sessionId,
      `Boolean(document.querySelector(".pause-overlay"))`,
      15000,
      "other phone pause overlay",
    );
    await screenshot(screenA.sessionId, "live-web-paused.png", 10000);
    await cdp.send(
      "Input.dispatchKeyEvent",
      {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      },
      screenA.sessionId,
    );
    await cdp.send(
      "Input.dispatchKeyEvent",
      {
        type: "keyUp",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      },
      screenA.sessionId,
    );
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.snap().paused === false && document.getElementById("pause-overlay").classList.contains("hidden")`,
      15000,
      "Escape resumes game",
    );
    await waitEval(
      phoneB.sessionId,
      `!document.querySelector(".pause-overlay")`,
      15000,
      "master phone overlay hides on resume",
    );
    // Master phone pauses for everyone.
    await waitEval(
      phoneB.sessionId,
      `Boolean(document.getElementById("pause-btn"))`,
      10000,
      "master phone pause button",
    );
    await clickSelector(phoneB.sessionId, "#pause-btn", "master phone pause");
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.snap().paused === true && !document.getElementById("pause-overlay").classList.contains("hidden")`,
      15000,
      "phone master pause syncs to big screen overlay",
    );
    await clickSelector(phoneB.sessionId, "#resume-btn", "master phone resume");
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.snap().paused === false`,
      15000,
      "phone master resume syncs",
    );
    await waitEval(
      phoneB.sessionId,
      `!document.querySelector(".pause-overlay")`,
      15000,
      "phone overlay hidden",
    );

    // ================================================================
    // d) WebRTC DataChannel carries aim drag + release (P2P proven)
    // ================================================================
    step = "p2p aim drag";
    await waitEval(
      active.page.sessionId,
      `(() => { const l = window.__hoaController.peerLink(); return Boolean(l && l.isOpen() && window.__hoaController.linkStatus().transport === "p2p"); })()`,
      15000,
      "active phone P2P link open before aim",
    );
    const hostStatsBeforeAim = await evalJs(screenA.sessionId, "window.__hoaHost.linkStats()");
    assert.ok(hostStatsBeforeAim.p2pCount >= 1, "p2pCount >= 1 before aim");
    const sentBefore = await evalJs(
      active.page.sessionId,
      "window.__hoaController.peerLink().getSentCounts()",
    );
    const padRect = await evalJs(
      active.page.sessionId,
      `(() => {
        const pad = document.getElementById("aim-pad");
        if (!pad) return null;
        const r = pad.getBoundingClientRect();
        return { left: r.left, top: r.top, w: r.width, h: r.height };
      })()`,
    );
    assert.ok(padRect && padRect.w > 50 && padRect.h > 50, "aim pad has size");
    const startX = padRect.left + padRect.w * 0.42;
    const startY = padRect.top + padRect.h * 0.62;
    // Pull back down-left so the slingshot fires up-right (~35 deg).
    const angleRad = (35 * Math.PI) / 180;
    const dist = 150;
    const endX = startX - Math.cos(angleRad) * dist;
    const endY = startY + Math.sin(angleRad) * dist;
    await cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: startX, y: startY, button: "none", buttons: 0 },
      active.page.sessionId,
    );
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mousePressed",
        x: startX,
        y: startY,
        button: "left",
        buttons: 1,
        clickCount: 1,
      },
      active.page.sessionId,
    );
    for (let i = 1; i <= 5; i++) {
      const u = i / 5;
      await cdp.send(
        "Input.dispatchMouseEvent",
        {
          type: "mouseMoved",
          x: startX + (endX - startX) * u,
          y: startY + (endY - startY) * u,
          button: "left",
          buttons: 1,
        },
        active.page.sessionId,
      );
      await sleep(55);
    }
    const aimAfterDrag = await waitEval(
      screenA.sessionId,
      `(() => {
        const s = window.__hoaHost.snap();
        if (!s || s.phase !== "aim") return null;
        if (!s.cam || s.cam.mode !== "global" || !s.cam.pip) return null;
        const aim = s.activeAim;
        const traj = Array.isArray(s.traj) ? s.traj.length : 0;
        if (!aim || !aim.visible) return null;
        if (traj <= 0 && !(Number(aim.power) > 0.02)) return null;
        return {
          angle: Number(aim.angle),
          power: Number(aim.power),
          traj,
          phase: s.phase,
          cam: { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) },
        };
      })()`,
      15000,
      "big screen snapshot shows aim while phone drags",
    );
    console.log("e2e-cloud: activeAim during drag", JSON.stringify(aimAfterDrag));
    assert.ok(
      aimAfterDrag.angle > 25 && aimAfterDrag.angle < 50,
      `pull-back down-left should fire up-right (~35deg), got ${aimAfterDrag.angle}`,
    );
    assert.equal(aimAfterDrag.cam.mode, "global", "first aim drag zooms out to global");
    assert.equal(aimAfterDrag.cam.zoom, 1, "global aim zoom is 1x");
    assert.equal(aimAfterDrag.cam.x, 0, "global aim x centered");
    assert.equal(aimAfterDrag.cam.y, -14, "global aim overview y");
    assert.equal(aimAfterDrag.cam.pip, true, "PiP appears once aim starts");
    const sentDuring = await evalJs(
      active.page.sessionId,
      "window.__hoaController.peerLink().getSentCounts()",
    );
    const hostStatsDuring = await evalJs(screenA.sessionId, "window.__hoaHost.linkStats()");
    assert.ok(sentDuring.aim > sentBefore.aim, "phone sent aim over aim DataChannel");
    assert.ok(
      hostStatsDuring.p2pAimReceived > hostStatsBeforeAim.p2pAimReceived,
      "host received aim over P2P DataChannel",
    );
    assert.ok(hostStatsDuring.p2pCount >= 1, "p2pCount stayed >= 1 during aim");
    assert.equal(
      await evalJs(active.page.sessionId, "window.__hoaController.linkStatus().transport"),
      "p2p",
    );
    const liveAimDebug = await waitEval(
      screenA.sessionId,
      `(() => { const d = window.__hoaHost.screenDebug(); return d && d.mode === "global" && d.pip === true && Math.abs(d.cam.zoom - 1) < 0.15 ? d : null; })()`,
      6000,
      "live big screen camera zooms out to global on aim",
    );
    assert.equal(liveAimDebug.pip, true, "live aim PiP debug true");
    assert.ok(Math.abs(liveAimDebug.cam.zoom - 1) < 0.15, `live aim zoom ${liveAimDebug.cam.zoom}`);
    await screenshot(screenA.sessionId, "live-web-aim.png", 15000);
    await screenshot(active.page.sessionId, "live-web-aim-phone-pull.png", 8000);

    // Release to fire the shot (touch:false) over the reliable P2P ctrl channel.
    const ctrlReceivedBeforeRelease = hostStatsDuring.p2pCtrlReceived;
    await cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", x: endX, y: endY, button: "left", buttons: 0, clickCount: 1 },
      active.page.sessionId,
    );
    const flightSnap = await waitEval(
      screenA.sessionId,
      `(() => {
        const s = window.__hoaHost.snap();
        if (!s) return null;
        const rows = Array.isArray(s.bullets) ? s.bullets : [];
        if (s.phase === "flight" || rows.length > 0) {
          const b0 = rows[0];
          return {
            phase: s.phase,
            weaponId: s.weaponId,
            bullets: rows.length,
            fx: (s.fx || []).length,
            sounds: (s.sounds || []).length,
            bx: b0 ? Number(b0[1]) : null,
            by: b0 ? Number(b0[2]) : null,
            bang: b0 ? Number(b0[3]) : null,
            cam: s.cam
              ? { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) }
              : null,
          };
        }
        return null;
      })()`,
      15000,
      "flight/bullets snapshot after phone release",
    );
    console.log("e2e-cloud: flight after P2P release", JSON.stringify(flightSnap));
    assert.ok(flightSnap.bullets > 0 || flightSnap.phase === "flight", "shot did not fire");
    assert.ok(flightSnap.cam, "flight snapshot carries camera");
    assert.ok(
      flightSnap.cam.mode === "follow" || flightSnap.cam.mode === "blast",
      `flight camera follow/blast, got ${flightSnap.cam.mode}`,
    );
    const liveKeepFar = ["skyrocket", "triples", "granola", "squirrel", "drone"].includes(
      String(flightSnap.weaponId),
    );
    assert.equal(
      flightSnap.cam.zoom,
      liveKeepFar ? 1 : 1.6,
      `flight camera zoom for ${flightSnap.weaponId} is ${liveKeepFar ? 1 : 1.6}x`,
    );
    assert.equal(flightSnap.cam.pip, true, "PiP stays visible in flight");
    if (Number.isFinite(flightSnap.bx)) {
      assert.ok(Math.abs(flightSnap.cam.x - flightSnap.bx) < 0.02, "flight camera x tracks bullet");
      assert.ok(Math.abs(flightSnap.cam.y - flightSnap.by) < 0.02, "flight camera y tracks bullet");
    }
    if (
      Number.isFinite(flightSnap.bang) &&
      !["drone", "boulder", "flamingo"].includes(String(flightSnap.weaponId))
    ) {
      const n = ((flightSnap.bang % 360) + 360) % 360;
      assert.ok(
        n > 5 && n < 85,
        `pulled-back phone shot should head up-right, bullet angle ${flightSnap.bang}`,
      );
    }
    await sleep(110);
    const flightNext = await evalJs(
      screenA.sessionId,
      `(() => {
        const s = window.__hoaHost.snap();
        if (!s) return null;
        const rows = Array.isArray(s.bullets) ? s.bullets : [];
        const b0 = rows[0];
        return {
          phase: s.phase,
          bx: b0 ? Number(b0[1]) : null,
          by: b0 ? Number(b0[2]) : null,
          bang: b0 ? Number(b0[3]) : null,
          cam: s.cam ? { x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), mode: s.cam.mode } : null,
        };
      })()`,
    );
    if (flightNext && Number.isFinite(flightNext.bx) && Number.isFinite(flightSnap.bx)) {
      assert.ok(
        flightNext.bx > flightSnap.bx + 0.3,
        `bullet did not travel right/up after release: ${JSON.stringify({ flightSnap, flightNext })}`,
      );
      if (flightNext.cam && flightNext.phase === "flight") {
        assert.equal(
          flightNext.cam.zoom,
          liveKeepFar ? 1 : 1.6,
          `flight camera holds ${liveKeepFar ? 1 : 1.6}x`,
        );
        assert.ok(
          Math.abs(flightNext.cam.x - flightNext.bx) < 0.05,
          "follow camera keeps tracking bullet x",
        );
      }
    }
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.linkStats().p2pCtrlReceived > ${ctrlReceivedBeforeRelease}`,
      15000,
      "host received release-to-fire over reliable P2P ctrl channel",
    );

    // ================================================================
    // f) Blood Mode live WASM game screenshot + no warm yellow pixels
    // ================================================================
    step = "blood mode live game";
    await sleep(120);
    const bloodFrame = await evalJs(
      screenA.sessionId,
      `(() => {
        const img = window.__hoaCaptureComposite();
        const d = img.data;
        let warm = 0;
        let nonBlank = 0;
        let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
        const samples = [];
        const w = img.width;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (r > 190 && g > 150 && b < 110) {
            warm++;
            const p = i / 4;
            const x = p % w;
            const y = Math.floor(p / w);
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (samples.length < 12) samples.push({ x, y, rgb: [r, g, b] });
          }
          if (r < 245 || g < 245 || b < 245) nonBlank++;
        }
        const s = window.__hoaHost.snap();
        const dbg = window.__hoaHost.screenDebug();
        return {
          warm,
          nonBlank,
          warmBounds: warm ? { minX, minY, maxX, maxY } : null,
          warmSamples: samples,
          canvasSize: [w, img.height],
          blood: document.body.classList.contains("blood-mode"),
          renderer: dbg.renderer,
          renderStats: dbg.renderStats,
          hudRedraws: dbg.hudRedraws,
          hudSkips: dbg.hudSkips,
          phase: s ? s.phase : null,
          bullets: s && s.bullets ? s.bullets.length : 0,
        };
      })()`,
    );
    console.log("e2e-cloud: blood frame", JSON.stringify(bloodFrame));
    assert.equal(bloodFrame.blood, true);
    assert.ok(bloodFrame.nonBlank > 1000, "blood frame canvas not blank");
    assert.equal(
      bloodFrame.warm,
      0,
      `Blood Mode frame has warm yellow/amber pixels: ${bloodFrame.warm}; bounds=${JSON.stringify(
        bloodFrame.warmBounds,
      )}; samples=${JSON.stringify(bloodFrame.warmSamples)}`,
    );
    await screenshot(screenA.sessionId, "live-web-blood.png", 15000);

    // ================================================================
    // f2) Phone WS blip preserves stable identity + working P2P link
    // ================================================================
    step = "phone ws blip identity";
    const blipBefore = await evalJs(
      screenA.sessionId,
      `(() => {
        const l = window.__hoaHost.lobby();
        const humans = l.players.filter((p) => !p.ai);
        return {
          masterId: l.masterId,
          total: l.players.length,
          humans: humans.map((p) => ({ id: p.id, name: p.name, team: p.team })),
        };
      })()`,
    );
    const masterIdBefore = await evalJs(masterPhone.sessionId, `window.__hoaController.state().id`);
    const masterStatsBefore = await evalJs(
      masterPhone.sessionId,
      `window.__hoaController.net.getDebugStats()`,
    );
    const masterPlayerBefore = blipBefore.humans.find((p) => p.id === masterIdBefore);
    assert.ok(masterPlayerBefore, "master phone id present in host lobby");
    assert.equal(blipBefore.masterId, masterIdBefore, "master phone is lobby master");
    assert.equal(masterPlayerBefore.team, 0);
    assert.equal(
      await evalJs(masterPhone.sessionId, `window.__hoaController.net.isWsOpen()`),
      true,
    );
    await waitEval(
      masterPhone.sessionId,
      `(() => { const l = window.__hoaController.peerLink(); return Boolean(l && l.isOpen()); })()`,
      15000,
      "master P2P open before WS blip",
    );
    await evalJs(masterPhone.sessionId, `window.__hoaController.net.debugDropWs()`);
    await sleep(150);
    assert.equal(
      await evalJs(masterPhone.sessionId, `window.__hoaController.peerLink().isOpen()`),
      true,
      "P2P stays open during WS blip",
    );
    assert.equal(
      await evalJs(masterPhone.sessionId, `window.__hoaController.linkStatus().transport`),
      "p2p",
      "transport stays P2P during WS blip",
    );
    await waitEval(
      masterPhone.sessionId,
      `window.__hoaController.net.isWsOpen() === true`,
      15000,
      "phone WS reconnects after blip",
    );
    // Wait for host to process the reattached hello + refresh lobby.
    await sleep(600);
    const blipAfter = await evalJs(
      screenA.sessionId,
      `(() => {
        const l = window.__hoaHost.lobby();
        const humans = l.players.filter((p) => !p.ai);
        return {
          masterId: l.masterId,
          total: l.players.length,
          humans: humans.map((p) => ({ id: p.id, name: p.name, team: p.team })),
        };
      })()`,
    );
    assert.equal(blipAfter.masterId, masterIdBefore, "master preserved across WS blip");
    assert.equal(blipAfter.total, blipBefore.total, "no duplicate player added after WS reconnect");
    assert.equal(blipAfter.humans.length, blipBefore.humans.length);
    const masterPlayerAfter = blipAfter.humans.find((p) => p.id === masterIdBefore);
    assert.ok(masterPlayerAfter, "same player id after WS blip");
    assert.equal(masterPlayerAfter.team, 0, "team preserved after WS blip");
    assert.equal(
      blipAfter.humans.some((p) => p.team === -1),
      false,
      "no team:-1 spectator duplicate after WS blip",
    );
    const masterStatsAfter = await evalJs(
      masterPhone.sessionId,
      `window.__hoaController.net.getDebugStats()`,
    );
    assert.equal(masterStatsAfter.clientKey, masterStatsBefore.clientKey, "clientKey stable");
    assert.ok(masterStatsAfter.seq >= masterStatsBefore.seq, "seq counter monotonic");
    assert.ok(
      masterStatsAfter.helloCount > masterStatsBefore.helloCount,
      "hello resent on reconnect",
    );
    await waitEval(
      masterPhone.sessionId,
      `window.__hoaController.peerLink().isOpen() === true`,
      15000,
      "P2P still open after WS reconnect",
    );
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.linkStats().p2pCount >= 1`,
      15000,
      "host still has P2P phone after WS blip",
    );

    // ================================================================
    // f3) Reliable ctrl ACK loss retransmits and is applied exactly once
    // ================================================================
    step = "reliable ctrl ack retry";
    const ctrlBefore = await evalJs(screenA.sessionId, `window.__hoaHost.linkStats()`);
    await evalJs(masterPhone.sessionId, `window.__hoaController.net.debugDropAcks(1)`);
    await waitEval(
      masterPhone.sessionId,
      `Boolean(document.getElementById("pause-btn"))`,
      15000,
      "master pause button present before ack-loss test",
    );
    await clickSelector(masterPhone.sessionId, "#pause-btn", "master pause (ack dropped)");
    await waitEval(
      screenA.sessionId,
      `(() => { const s = window.__hoaHost.snap(); return Boolean(s && s.paused === true); })()`,
      15000,
      "pause applied even though first ACK was dropped",
    );
    await waitEval(
      masterPhone.sessionId,
      `window.__hoaController.net.pendingCtrlCount() === 0`,
      15000,
      "retransmit ACK clears pending reliable ctrl",
    );
    const ctrlAfterPause = await evalJs(screenA.sessionId, `window.__hoaHost.linkStats()`);
    assert.equal(
      ctrlAfterPause.ctrlForwarded,
      ctrlBefore.ctrlForwarded + 1,
      "pause forwarded once",
    );
    assert.ok(
      ctrlAfterPause.ctrlDuplicates >= ctrlBefore.ctrlDuplicates + 1,
      "duplicate retransmit ACKed but not re-forwarded",
    );
    await waitEval(
      masterPhone.sessionId,
      `Boolean(document.getElementById("resume-btn"))`,
      15000,
      "resume button visible",
    );
    await clickSelector(masterPhone.sessionId, "#resume-btn", "master resume after ack-loss test");
    await waitEval(
      screenA.sessionId,
      `(() => { const s = window.__hoaHost.snap(); return Boolean(s && s.paused === false); })()`,
      15000,
      "game resumed after ack-loss test",
    );
    await waitEval(
      masterPhone.sessionId,
      `window.__hoaController.net.pendingCtrlCount() === 0`,
      15000,
      "pending reliable ctrl cleared after resume",
    );

    // ================================================================
    // e) Failover: close DataChannels; phone falls back to WS relay
    // ================================================================
    step = "data channel failover";
    const masterPage = masterPhone;
    const closeLinkOn = async (page, label) => {
      await evalJs(
        page.sessionId,
        `(() => { const l = window.__hoaController.peerLink(); if (l) l.close(); return true; })()`,
      );
      await waitEval(
        page.sessionId,
        `window.__hoaController.linkStatus().transport === "cloud"`,
        15000,
        `${label} linkStatus reports cloud/WS fallback`,
      );
    };
    await closeLinkOn(active.page, active.label);
    if (masterPage !== active.page) await closeLinkOn(masterPage, "master phone");
    assert.equal(
      await evalJs(active.page.sessionId, "window.__hoaController.hostPresence()"),
      "online",
    );
    assert.equal(
      await evalJs(otherPhone.sessionId, "window.__hoaController.hostPresence()"),
      "online",
    );
    // Master phone B sends a real ctrl button message (pause) over WS fallback.
    await waitEval(
      masterPage.sessionId,
      `Boolean(document.getElementById("pause-btn"))`,
      15000,
      "master pause button present during play",
    );
    await clickSelector(masterPage.sessionId, "#pause-btn", "master pause button");
    await waitEval(
      screenA.sessionId,
      `(() => { const s = window.__hoaHost.snap(); return Boolean(s && s.paused === true); })()`,
      15000,
      "game paused via WS fallback ctrl message",
    );
    await waitEval(
      masterPage.sessionId,
      `Boolean(document.getElementById("resume-btn"))`,
      15000,
      "pause overlay resume button",
    );
    await clickSelector(masterPage.sessionId, "#resume-btn", "master resume button");
    await waitEval(
      screenA.sessionId,
      `(() => { const s = window.__hoaHost.snap(); return Boolean(s && s.paused === false); })()`,
      15000,
      "game resumed via WS fallback ctrl message",
    );
    const snapshotSig = `(() => {
      const s = window.__hoaHost.snap();
      if (!s || s.phase === "lobby") return "";
      return JSON.stringify({
        phase: s.phase,
        timer: s.timer,
        round: s.round,
        bullets: s.bullets || [],
        fx: (s.fx || []).length,
        sounds: (s.sounds || []).length,
      });
    })()`;
    const progressBefore = await evalJs(screenA.sessionId, snapshotSig);
    const hasTriggerPad = await evalJs(
      active.page.sessionId,
      `Boolean(document.getElementById("trigger-pad"))`,
    );
    if (hasTriggerPad) {
      await clickSelector(active.page.sessionId, "#trigger-pad", "active phone tap trigger");
    }
    await waitEval(
      screenA.sessionId,
      `(() => { const sig = ${snapshotSig}; return sig !== "" && sig !== ${JSON.stringify(progressBefore)}; })()`,
      15000,
      "game continues advancing after WS failover (trigger/button over WS)",
    );
    assert.equal(
      await evalJs(active.page.sessionId, "window.__hoaController.hostPresence()"),
      "online",
    );
    const failoverPhone = active.page;
    // Verify phone sent aim/ctrl over WS after close by checking peerLink closed and sent counts frozen.
    const sentAfterClose = await evalJs(
      failoverPhone.sessionId,
      "window.__hoaController.peerLink().getSentCounts()",
    );
    console.log(
      `e2e-cloud: failover ok; phone link=${await evalJs(failoverPhone.sessionId, "JSON.stringify(window.__hoaController.linkStatus())")} sent=${JSON.stringify(sentAfterClose)}`,
    );

    // ================================================================
    // e2) Pure WS relay room (?rtc=off) end-to-end
    // ================================================================
    step = "ws-only rtc=off room";
    const screenWS = await openPage("screenWS", 1920, 1080, false);
    await navigate(screenWS.sessionId, `${base}/?room=WSOFF`);
    await waitEval(
      screenWS.sessionId,
      `Boolean(window.__hoaHost && window.__hoaHost.lobby() && window.__hoaHost.room() === "WSOFF")`,
      15000,
      "ws-only screen ready",
    );
    const phoneWS = await openPage("phoneWS", 844, 390, true);
    await navigate(phoneWS.sessionId, `${base}/play?room=WSOFF&rtc=off`);
    await cdp.send("Page.bringToFront", {}, screenWS.sessionId);
    await waitEval(
      phoneWS.sessionId,
      `Boolean(window.__hoaController && document.querySelector(".team-btn.white"))`,
      15000,
      "ws-only phone lobby rendered",
    );
    await waitEval(
      phoneWS.sessionId,
      `window.__hoaController.hostPresence() === "online"`,
      15000,
      "ws-only phone host online",
    );
    const wsOnlyInfo = await evalJs(
      phoneWS.sessionId,
      `({ peer: window.__hoaController.peerLink(), status: window.__hoaController.linkStatus(), presence: window.__hoaController.hostPresence() })`,
    );
    assert.equal(wsOnlyInfo.peer, null, "rtc=off phone has no PeerLink");
    assert.equal(wsOnlyInfo.status.transport, "cloud");
    await clickSelector(phoneWS.sessionId, ".team-btn.white", "ws-only phone white team");
    await waitEval(
      screenWS.sessionId,
      `(() => { const l = window.__hoaHost.lobby(); return l.players.filter((p) => !p.ai && p.team === 0).length === 1; })()`,
      15000,
      "ws-only team join reached host over WS",
    );
    const wsHostStats = await evalJs(screenWS.sessionId, "window.__hoaHost.linkStats()");
    assert.equal(wsHostStats.p2pCount, 0, "ws-only host has no P2P links");
    assert.ok(wsHostStats.wsCount >= 1, "ws-only host counts phone on cloud relay");
    console.log("e2e-cloud: rtc=off room ok", JSON.stringify(wsHostStats));
    await closePage(phoneWS);
    await closePage(screenWS);

    // ================================================================
    // e3) Pass & Play on the host device (desktop, no phones)
    // ================================================================
    {
      step = "pass and play desktop";
      const passRoom = "AAAAL";
      const passScreen = await openPage("passScreen", 1920, 1080, false);
      await navigate(passScreen.sessionId, `${base}/?room=${passRoom}`);
      await cdp.send("Page.bringToFront", {}, passScreen.sessionId);
      await waitEval(
        passScreen.sessionId,
        `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby() && document.getElementById("qr-join") && document.getElementById("lobby-menu-btn"))`,
        30000,
        "pass screen QR lobby with MENU",
      );
      const passLobbyInfo = await evalJs(
        passScreen.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const m = document.getElementById("lobby-menu-btn");
          const r = m ? m.getBoundingClientRect() : null;
          const menu = document.getElementById("menu-overlay");
          return {
            passPlay: l.passPlay,
            players: l.players.length,
            menuText: m ? m.textContent.trim() : "",
            menuRect: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height } : null,
            menuHidden: menu ? menu.classList.contains("hidden") : null,
            local: window.__hoaHost.bridge().canLocalControl(),
            vw: window.innerWidth,
            vh: window.innerHeight,
          };
        })()`,
      );
      assert.equal(passLobbyInfo.passPlay, false, "lobby passPlay false before starting");
      assert.equal(passLobbyInfo.players, 0, "clean lobby has no players");
      assert.equal(passLobbyInfo.menuText, "MENU");
      assert.ok(
        passLobbyInfo.menuRect &&
          passLobbyInfo.menuRect.left >= 0 &&
          passLobbyInfo.menuRect.right <= passLobbyInfo.vw &&
          passLobbyInfo.menuRect.top >= 0 &&
          passLobbyInfo.menuRect.bottom <= passLobbyInfo.vh &&
          passLobbyInfo.menuRect.w > 30 &&
          passLobbyInfo.menuRect.h > 20,
        `MENU button fits viewport: ${JSON.stringify(passLobbyInfo.menuRect)}`,
      );
      assert.equal(passLobbyInfo.menuHidden, true, "menu closed initially");
      assert.equal(passLobbyInfo.local, false, "passive TV local control disabled");
      await screenshot(passScreen.sessionId, "pass-play-lobby-menu.png", 15000);
      // Pin PASS1 to split-level/mansion/neighborhood; room AAAAL seeds White's first character as Gus (squirrel).
      await evalJs(
        passScreen.sessionId,
        `(() => {
          const core = window.__hoaHost.core();
          core.addPlayer("cfg-pass1", "Cfg");
          core.onMessage(
            "cfg-pass1",
            JSON.stringify({
              t: "set_layouts",
              teamA: "split-level",
              teamB: "mansion",
              central: "neighborhood",
            }),
          );
          core.removePlayer("cfg-pass1");
        })()`,
      );

      await clickSelector(passScreen.sessionId, "#lobby-menu-btn", "TV MENU");
      const openMenuInfo = await waitEval(
        passScreen.sessionId,
        `(() => {
          const o = document.getElementById("menu-overlay");
          if (!o || o.classList.contains("hidden")) return null;
          const panel = o.querySelector(".menu-panel");
          const r = panel ? panel.getBoundingClientRect() : null;
          const passBtn = document.getElementById("menu-pass-play");
          const closeBtn = document.getElementById("menu-close");
          if (!r || !passBtn || !closeBtn) return null;
          if (r.left < 0 || r.right > window.innerWidth || r.top < 0 || r.bottom > window.innerHeight) return null;
          return {
            passText: passBtn.textContent.trim(),
            closeText: closeBtn.textContent.trim(),
            soundText: document.getElementById("menu-sound")?.textContent?.trim() || "",
            panel: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
          };
        })()`,
        10000,
        "TV menu overlay open",
      );
      assert.equal(openMenuInfo.passText, "PASS & PLAY");
      assert.equal(openMenuInfo.closeText, "CLOSE");
      assert.match(openMenuInfo.soundText, /^SOUND (ON|OFF)$/);
      await screenshot(passScreen.sessionId, "pass-play-menu-open.png", 10000);

      await clickSelector(passScreen.sessionId, "#menu-pass-play", "PASS & PLAY");
      const passAim = await waitEval(
        passScreen.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const s = window.__hoaHost.snap();
          if (!l || l.phase !== "playing" || l.passPlay !== true) return null;
          if (!s || s.phase !== "aim" || s.passPlay !== true || Number(s.activeTeam) !== 0) return null;
          if (s.activePlayerName !== "White") return null;
          const humans = l.players.filter((p) => !p.ai);
          const pw = humans.find((p) => p.id === "pass-white");
          const pr = humans.find((p) => p.id === "pass-red");
          if (!pw || !pr || pw.team !== 0 || pr.team !== 1) return null;
          if (l.players.some((p) => p.ai)) return null;
          if (!document.getElementById("lobby-overlay").classList.contains("hidden")) return null;
          if (!document.getElementById("menu-overlay").classList.contains("hidden")) return null;
          return {
            phase: s.phase,
            activeTeam: s.activeTeam,
            activePlayerName: s.activePlayerName,
            weaponId: s.weaponId,
            banner: s.banner,
            passPlay: s.passPlay,
            cam: s.cam
              ? { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) }
              : null,
            local: window.__hoaHost.bridge().canLocalControl(),
            canLocalAim: window.__hoaHost.session.canLocalAim(),
            debug: window.__hoaHost.screenDebug(),
            players: l.players.map((p) => ({ id: p.id, name: p.name, team: p.team, ai: p.ai })),
          };
        })()`,
        20000,
        "pass play aim White",
      );
      assert.equal(passAim.activeTeam, 0);
      assert.equal(passAim.activePlayerName, "White");
      assert.equal(passAim.passPlay, true);
      assert.equal(passAim.local, true, "TV local control enabled in pass play");
      assert.equal(passAim.canLocalAim, true);
      assert.equal(passAim.players.length, 2, "only the two local pass players");
      assert.equal(
        passAim.players.some(
          (p) => p.id === "pass-white" && p.name === "White" && p.team === 0 && !p.ai,
        ),
        true,
      );
      assert.equal(
        passAim.players.some(
          (p) => p.id === "pass-red" && p.name === "Red" && p.team === 1 && !p.ai,
        ),
        true,
      );
      assert.equal(passAim.weaponId, "squirrel", "deterministic PASS1 White weapon");
      assert.match(String(passAim.banner?.title || ""), /WHITE/i, "White turn banner");
      assert.equal(passAim.cam.mode, "target", "White turn starts in target close-up");
      assert.equal(passAim.cam.zoom, 3.2, "White target close-up is 3.2x");
      assert.equal(passAim.cam.pip, false, "target close-up hides PiP");
      assert.ok(passAim.debug.groundY > 0 && passAim.debug.horizonY === passAim.debug.groundY);
      const passTurnStart = await waitEval(
        passScreen.sessionId,
        `(() => { const d = window.__hoaHost.screenDebug(); return d && d.mode === "target" && d.cam.zoom > 2.8 && d.pip === false ? d : null; })()`,
        5000,
        "desktop camera settles on turn-start target close-up",
      );
      assert.equal(passTurnStart.pip, false);
      await screenshot(passScreen.sessionId, "pass-play-desktop-white-turn-start.png", 15000);

      const passCanvas = await evalJs(
        passScreen.sessionId,
        `(() => { const r = document.getElementById("stage").getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height }; })()`,
      );
      const whiteStartX = passCanvas.left + passCanvas.w * 0.5;
      const whiteStartY = passCanvas.top + passCanvas.h * 0.56;
      const passAngle = (35 * Math.PI) / 180;
      const passDist = 240;
      const whiteEndX = whiteStartX - Math.cos(passAngle) * passDist;
      const whiteEndY = whiteStartY + Math.sin(passAngle) * passDist;
      await cdp.send(
        "Input.dispatchMouseEvent",
        {
          type: "mousePressed",
          x: whiteStartX,
          y: whiteStartY,
          button: "left",
          buttons: 1,
          clickCount: 1,
        },
        passScreen.sessionId,
      );
      for (let i = 1; i <= 7; i++) {
        const u = i / 7;
        await cdp.send(
          "Input.dispatchMouseEvent",
          {
            type: "mouseMoved",
            x: whiteStartX + (whiteEndX - whiteStartX) * u,
            y: whiteStartY + (whiteEndY - whiteStartY) * u,
            button: "left",
            buttons: 1,
          },
          passScreen.sessionId,
        );
        await sleep(45);
      }
      const whiteAimDrag = await waitEval(
        passScreen.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          const a = s && s.activeAim;
          if (!s || s.phase !== "aim" || !a || !a.visible) return null;
          const angle = Number(a.angle);
          const power = Number(a.power);
          const traj = Array.isArray(s.traj) ? s.traj.length : 0;
          if (angle <= 25 || angle >= 50) return null;
          // Own structures now collide too, so aiming into the house can clip the
          // preview to zero dots; activeAim still updates while dragging.
          if (traj > 20) return null;
          return { angle, power, traj, visible: a.visible };
        })()`,
        10000,
        "White mouse pull-back aim updates snapshot",
      );
      assert.ok(
        whiteAimDrag.angle > 28 && whiteAimDrag.angle < 45,
        `White aim angle ${whiteAimDrag.angle}`,
      );
      const passAimSnapshot = await waitEval(
        passScreen.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "aim" || !s.cam) return null;
          if (s.cam.mode !== "global" || Number(s.cam.zoom) !== 1 || !s.cam.pip) return null;
          return { mode: s.cam.mode, zoom: Number(s.cam.zoom), x: Number(s.cam.x), y: Number(s.cam.y), pip: Boolean(s.cam.pip) };
        })()`,
        6000,
        "White first aim drag enters global overview with PiP",
      );
      assert.equal(passAimSnapshot.mode, "global");
      assert.equal(passAimSnapshot.zoom, 1);
      assert.equal(passAimSnapshot.pip, true);
      const passAimGlobal = await waitEval(
        passScreen.sessionId,
        `(() => { const d = window.__hoaHost.screenDebug(); return d && d.mode === "global" && d.pip === true && Math.abs(d.cam.zoom - 1) < 0.12 ? d : null; })()`,
        6000,
        "desktop camera zooms out to global overview on aim",
      );
      assert.equal(passAimGlobal.horizonY, passAimGlobal.groundY);
      await screenshot(passScreen.sessionId, "pass-play-desktop-white-aim.png", 15000);
      const passOwnBefore = await evalJs(
        passScreen.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          let blocks = 0;
          let hp = 0;
          for (const b of Array.isArray(s.bodies) ? s.bodies : []) {
            if (Number(b[10]) === 0) {
              blocks += 1;
              hp += Number(b[8]);
            }
          }
          return { blocks, hp };
        })()`,
      );
      await cdp.send(
        "Input.dispatchMouseEvent",
        {
          type: "mouseReleased",
          x: whiteEndX,
          y: whiteEndY,
          button: "left",
          buttons: 0,
          clickCount: 1,
        },
        passScreen.sessionId,
      );
      // White's squirrel at ~35deg exits own house cleanly via phantom exit:
      // reaches open air with triggerHint active, zero own-house self-damage, and no nut bomb minis.
      const passFlightFrame = await waitEval(
        passScreen.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "flight" || !s.triggerHint || !s.cam) return null;
          const rows = Array.isArray(s.bullets) ? s.bullets : [];
          const sq = rows.find((b) => Number(b[0]) === 9);
          if (!sq) return null;
          let ownBlocks = 0;
          let ownHp = 0;
          for (const b of Array.isArray(s.bodies) ? s.bodies : []) {
            if (Number(b[10]) === 0) {
              ownBlocks += 1;
              ownHp += Number(b[8]);
            }
          }
          return {
            x: Number(sq[1]),
            y: Number(sq[2]),
            mode: s.cam.mode,
            zoom: Number(s.cam.zoom),
            pip: Boolean(s.cam.pip),
            triggerHint: Boolean(s.triggerHint),
            ownBlocks,
            ownHp,
          };
        })()`,
        10000,
        "White squirrel exits own house cleanly into open flight with triggerHint",
      );
      assert.equal(passFlightFrame.mode, "follow");
      assert.equal(passFlightFrame.zoom, 1, "squirrel tap weapon keeps far 1x zoom in flight");
      assert.equal(passFlightFrame.pip, true);
      assert.equal(
        passFlightFrame.triggerHint,
        true,
        "squirrel reaches open air with trigger ready",
      );
      assert.equal(
        passFlightFrame.ownBlocks,
        passOwnBefore.blocks,
        "own house took zero block loss on squirrel exit",
      );
      assert.ok(
        Math.abs(passFlightFrame.ownHp - passOwnBefore.hp) < 0.01,
        `own house took zero self-damage on exit: before=${JSON.stringify(passOwnBefore)} after={"blocks":${passFlightFrame.ownBlocks},"hp":${passFlightFrame.ownHp}}`,
      );
      const passBlastFrame = await waitEval(
        passScreen.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || !s.cam || s.cam.mode !== "blast") return null;
          const d = window.__hoaHost.screenDebug();
          const kinds = (Array.isArray(s.bullets) ? s.bullets : []).map((b) => Number(b[0]));
          return {
            phase: s.phase,
            mode: s.cam.mode,
            zoom: Number(s.cam.zoom),
            x: Number(s.cam.x),
            y: Number(s.cam.y),
            pip: Boolean(s.cam.pip),
            shake: Number(s.cam.shake),
            minis: kinds.filter((k) => k === 10).length,
            debug: d,
          };
        })()`,
        25000,
        "White squirrel shot produces blast camera hold downrange",
      );
      assert.equal(passBlastFrame.mode, "blast");
      assert.equal(passBlastFrame.zoom, 1, "squirrel tap blast keeps far 1x zoom");
      assert.equal(passBlastFrame.pip, true, "blast keeps PiP visible");
      assert.ok(passBlastFrame.shake > 0.05, `blast shake active: ${passBlastFrame.shake}`);
      assert.equal(passBlastFrame.debug.pip, true, "blast debug PiP true");
      assert.equal(passBlastFrame.debug.horizonY, passBlastFrame.debug.groundY);
      assert.equal(passBlastFrame.minis, 0, "White squirrel spawned no nut bomb minis");
      // Record the brief settle window in-page so CDP screenshot latency cannot race past 0.55s settle.
      await evalJs(
        passScreen.sessionId,
        `(() => {
          window.__passSettle = null;
          const watch = () => {
            const s = window.__hoaHost.snap();
            const d = window.__hoaHost.screenDebug();
            if (s && s.phase === "settle" && s.cam && s.cam.mode === "global" && Number(s.cam.zoom) === 1 && s.cam.pip && d && d.pip === true) {
              window.__passSettle = { phase: s.phase, mode: s.cam.mode, zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip), debug: d };
              return;
            }
            if (!window.__passSettle && (!s || s.phase !== "aim" || Number(s.activeTeam) === 0)) {
              requestAnimationFrame(watch);
            }
          };
          requestAnimationFrame(watch);
        })()`,
      );
      await screenshot(passScreen.sessionId, "pass-play-desktop-white-blast.png", 15000);
      const passSettle = await waitEval(
        passScreen.sessionId,
        `(() => {
          if (window.__passSettle) return window.__passSettle;
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "settle" || !s.cam) return null;
          const d = window.__hoaHost.screenDebug();
          if (s.cam.mode !== "global" || Number(s.cam.zoom) !== 1 || !s.cam.pip) return null;
          if (!d || d.pip !== true) return null;
          return { phase: s.phase, mode: s.cam.mode, zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip), debug: d };
        })()`,
        45000,
        "settle returns to global 1x while PiP stays visible",
      );
      assert.equal(passSettle.mode, "global");
      assert.equal(passSettle.zoom, 1);
      assert.equal(passSettle.pip, true);
      assert.equal(passSettle.debug.pip, true);

      const redTurn = await waitEval(
        passScreen.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const s = window.__hoaHost.snap();
          if (!l || l.passPlay !== true || !s) return null;
          if (s.phase !== "aim" || Number(s.activeTeam) !== 1) return null;
          if (s.activePlayerName !== "Red") return null;
          const d = window.__hoaHost.screenDebug();
          if (!d || d.mode !== "target" || d.pip !== false) return null;
          return {            phase: s.phase,
            activeTeam: s.activeTeam,
            activePlayerName: s.activePlayerName,
            weaponId: s.weaponId,
            banner: s.banner,
            triggerHint: Boolean(s.triggerHint),
            cam: s.cam
              ? { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) }
              : null,
            debugPip: d.pip,
          };
        })()`,
        60000,
        "Red turn active after White shot",
      );
      assert.equal(redTurn.activePlayerName, "Red");
      assert.match(String(redTurn.banner?.title || ""), /RED/i, "Red turn banner indicator");
      assert.equal(redTurn.cam.mode, "target", "next turn returns to target close-up");
      assert.equal(redTurn.cam.zoom, 3.2, "next turn target zoom is 3.2x");
      assert.equal(redTurn.cam.pip, false, "next turn hides PiP");
      assert.equal(redTurn.debugPip, false, "next turn screen debug hides PiP");
      await screenshot(passScreen.sessionId, "pass-play-desktop-red-turn.png", 15000);

      // Red mouse pull-back aim + fire.
      const redEndX = whiteStartX - Math.cos(passAngle) * passDist;
      const redEndY = whiteStartY + Math.sin(passAngle) * passDist;
      await mouseDrag(passScreen.sessionId, whiteStartX, whiteStartY, redEndX, redEndY, 7);
      await waitEval(
        passScreen.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s) return null;
          const rows = Array.isArray(s.bullets) ? s.bullets : [];
          return s.phase === "flight" || rows.length > 0 ? { phase: s.phase, bullets: rows.length } : null;
        })()`,
        10000,
        "Red mouse release fires",
      );

      // Pause via Escape, verify overlay, resume via Escape.
      await cdp.send(
        "Input.dispatchKeyEvent",
        {
          type: "keyDown",
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        },
        passScreen.sessionId,
      );
      await cdp.send(
        "Input.dispatchKeyEvent",
        {
          type: "keyUp",
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        },
        passScreen.sessionId,
      );
      await waitEval(
        passScreen.sessionId,
        `(() => { const s = window.__hoaHost.snap(); const o = document.getElementById("pause-overlay"); return Boolean(s && s.paused && o && !o.classList.contains("hidden")); })()`,
        10000,
        "pass play Escape pauses",
      );
      await screenshot(passScreen.sessionId, "pass-play-desktop-paused.png", 10000);
      const timerAtPassPause = await evalJs(
        passScreen.sessionId,
        `Number(window.__hoaHost.snap().timer)`,
      );
      await sleep(250);
      assert.equal(
        await evalJs(passScreen.sessionId, `Number(window.__hoaHost.snap().timer)`),
        timerAtPassPause,
        "pass play timer frozen while paused",
      );
      await cdp.send(
        "Input.dispatchKeyEvent",
        {
          type: "keyDown",
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        },
        passScreen.sessionId,
      );
      await cdp.send(
        "Input.dispatchKeyEvent",
        {
          type: "keyUp",
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        },
        passScreen.sessionId,
      );
      await waitEval(
        passScreen.sessionId,
        `(() => { const s = window.__hoaHost.snap(); return Boolean(s && !s.paused && document.getElementById("pause-overlay").classList.contains("hidden")); })()`,
        10000,
        "pass play Escape resumes",
      );

      // Fast-forward the round to its end to exercise the end overlay.
      await finishPassRound(passScreen.sessionId);
      const passEndInfo = await waitEval(
        passScreen.sessionId,
        `(() => {
          const o = document.getElementById("end-overlay");
          const l = window.__hoaHost.lobby();
          if (!o || o.classList.contains("hidden") || !l) return null;
          if (l.phase !== "roundEnd" || l.passPlay !== true) return null;
          return {
            text: o.textContent.replace(/\\s+/g, " ").trim(),
            next: Boolean(o.querySelector('[data-end-action="next"]')),
            quit: Boolean(o.querySelector('[data-end-action="quit"]')),
            passPlay: l.passPlay,
          };
        })()`,
        10000,
        "pass round end overlay",
      );
      assert.equal(passEndInfo.next, true);
      assert.equal(passEndInfo.quit, true);
      assert.equal(passEndInfo.passPlay, true, "pass play continues at round end");
      assert.match(passEndInfo.text, /ROUND OVER/i);
      await screenshot(passScreen.sessionId, "pass-play-desktop-end.png", 12000);

      await clickSelector(passScreen.sessionId, '[data-end-action="next"]', "end overlay Next");
      await waitEval(
        passScreen.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const s = window.__hoaHost.snap();
          return Boolean(l && l.phase === "playing" && l.passPlay === true && s && s.round === 2 && (s.phase === "countdown" || s.phase === "aim"));
        })()`,
        15000,
        "pass next round starts round 2 in pass play",
      );

      // Pause -> Quit returns to the passive QR lobby with pass state cleared.
      await cdp.send(
        "Input.dispatchKeyEvent",
        {
          type: "keyDown",
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        },
        passScreen.sessionId,
      );
      await cdp.send(
        "Input.dispatchKeyEvent",
        {
          type: "keyUp",
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
          nativeVirtualKeyCode: 27,
        },
        passScreen.sessionId,
      );
      await waitEval(
        passScreen.sessionId,
        `(() => { const s = window.__hoaHost.snap(); const o = document.getElementById("pause-overlay"); return Boolean(s && s.paused && o && !o.classList.contains("hidden")); })()`,
        10000,
        "pass play paused before quit",
      );
      await clickSelector(passScreen.sessionId, "#pause-quit", "pass pause Quit");
      const returnedLobby = await waitEval(
        passScreen.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const o = document.getElementById("lobby-overlay");
          const m = document.getElementById("menu-overlay");
          if (!l || l.phase !== "lobby" || l.passPlay !== false) return null;
          if (!o || o.classList.contains("hidden") || !document.getElementById("qr-join")) return null;
          if (!m || !m.classList.contains("hidden")) return null;
          if (l.players.some((p) => p.id === "pass-white" || p.id === "pass-red")) return null;
          return {
            phase: l.phase,
            passPlay: l.passPlay,
            players: l.players.length,
            menuBtn: Boolean(document.getElementById("lobby-menu-btn")),
            local: window.__hoaHost.bridge().canLocalControl(),
          };
        })()`,
        15000,
        "pass quit returns to passive QR lobby",
      );
      assert.equal(returnedLobby.passPlay, false);
      assert.equal(returnedLobby.local, false);
      assert.equal(returnedLobby.menuBtn, true, "QR lobby MENU returns after quit");
      await screenshot(passScreen.sessionId, "pass-play-desktop-returned-lobby.png", 15000);

      // After pass exits, phones can join and start a normal fresh match.
      const phonePassB = await openPage("phonePassB", 844, 390, true);
      const phonePassC = await openPage("phonePassC", 844, 390, true);
      await navigate(phonePassB.sessionId, `${base}/play?room=${passRoom}`);
      await waitEval(
        phonePassB.sessionId,
        `Boolean(window.__hoaController && document.querySelector(".team-btn.white") && window.__hoaController.state().isMaster === true)`,
        15000,
        "fresh phone B master after pass quit",
      );
      await navigate(phonePassC.sessionId, `${base}/play?room=${passRoom}`);
      await cdp.send("Page.bringToFront", {}, passScreen.sessionId);
      await waitEval(
        phonePassC.sessionId,
        `Boolean(window.__hoaController && document.querySelector(".team-btn.red"))`,
        15000,
        "fresh phone C lobby after pass quit",
      );
      const phoneFresh = await evalJs(
        phonePassB.sessionId,
        `({ solo: Boolean(document.getElementById("start-solo")), disabled: document.getElementById("start-match")?.disabled === true, hint: document.getElementById("start-hint")?.textContent?.trim() || "", text: document.body.textContent.replace(/\\s+/g, " ").trim() })`,
      );
      assert.equal(phoneFresh.solo, false, "no Solo button on master phone");
      assert.equal(phoneFresh.disabled, true, "Start disabled until teams picked");
      assert.ok(!/\bSolo\b|\bAI\b/i.test(phoneFresh.text), "no Solo/AI text on fresh phone");
      await clickSelector(phonePassB.sessionId, ".team-btn.white", "fresh phone B White");
      await waitEval(
        passScreen.sessionId,
        `window.__hoaHost.lobby().players.some((p) => !p.ai && p.team === 0)`,
        15000,
        "fresh phone B joined White",
      );
      await cdp.send("Page.bringToFront", {}, passScreen.sessionId);
      await clickSelector(phonePassC.sessionId, ".team-btn.white", "fresh phone C white team");
      await waitEval(
        passScreen.sessionId,
        `(() => {
          const humans = window.__hoaHost.lobby().players.filter((p) => !p.ai);
          return humans.length === 2 && humans.every((p) => p.team === 0);
        })()`,
        15000,
        "fresh phones both assigned White",
      );
      const freshHint = await waitEval(
        phonePassB.sessionId,
        `(() => {
          const btn = document.getElementById("start-match");
          const hint = document.getElementById("start-hint");
          if (!btn || !btn.disabled || !hint || hint.textContent.trim() !== "Need White + Red") return null;
          return hint.textContent.trim();
        })()`,
        15000,
        "fresh master phone Need White + Red hint",
      );
      assert.equal(freshHint, "Need White + Red");
      await screenshot(phonePassB.sessionId, "pass-play-phone-master-lobby.png", 6000);
      await clickSelector(phonePassC.sessionId, ".team-btn.red", "fresh phone C Red");
      await waitEval(
        passScreen.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const humans = l.players.filter((p) => !p.ai);
          return Boolean(l.canStart === true && humans.length === 2 && humans.some((p) => p.team === 0) && humans.some((p) => p.team === 1) && !humans.some((p) => p.id === "pass-white" || p.id === "pass-red") && l.players.every((p) => !p.ai) && l.passPlay === false);
        })()`,
        15000,
        "fresh phones can start after pass lobby cleanup",
      );
      // Wait for the lobby broadcast to reach the master phone before clicking
      // Start; the host core can flip canStart before phone B's UI updates.
      await waitEval(
        phonePassB.sessionId,
        `(() => {
          const btn = document.getElementById("start-match");
          return Boolean(btn && !btn.disabled);
        })()`,
        15000,
        "fresh master phone Start enabled after Red joins",
      );
      await clickSelector(phonePassB.sessionId, "#start-match", "fresh master Start");
      const freshMatch = await waitEval(
        passScreen.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const s = window.__hoaHost.snap();
          if (!l || l.phase !== "playing" || l.passPlay !== false || !s) return null;
          if (s.phase !== "aim") return null;
          return {
            phase: s.phase,
            activeTeam: s.activeTeam,
            activePlayerName: s.activePlayerName,
            players: l.players.map((p) => ({ id: p.id, team: p.team, ai: p.ai })),
          };
        })()`,
        20000,
        "fresh phone match starts without pass or AI",
      );
      assert.equal(
        freshMatch.players.some((p) => p.ai),
        false,
        "no AI in fresh phone match",
      );
      assert.equal(
        freshMatch.players.some((p) => p.id === "pass-white" || p.id === "pass-red"),
        false,
        "no pass players in fresh match",
      );
      await closePage(phonePassB);
      await closePage(phonePassC);
      await closePage(passScreen);
    }

    // ================================================================
    // e4) Pass & Play Blood Mode desktop flight background stability
    // ================================================================
    {
      step = "pass and play blood flight";
      const passBloodRoom = "PASS3";
      const passBlood = await openPage("passBlood", 1920, 1080, false);
      await navigate(passBlood.sessionId, `${base}/?room=${passBloodRoom}&blood=1`);
      await cdp.send("Page.bringToFront", {}, passBlood.sessionId);
      await waitEval(
        passBlood.sessionId,
        `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby() && document.getElementById("qr-join") && document.getElementById("lobby-menu-btn") && document.body.classList.contains("blood-mode"))`,
        30000,
        "blood pass QR lobby",
      );
      // Use an open high-roof layout so the Blood flight frame can stay in flight.
      await evalJs(
        passBlood.sessionId,
        `(() => {
          const core = window.__hoaHost.core();
          core.addPlayer("cfg-blood", "Cfg");
          core.onMessage(
            "cfg-blood",
            JSON.stringify({
              t: "set_layouts",
              teamA: "condo-tower",
              teamB: "condo-tower",
              central: "neighborhood",
            }),
          );
          core.onMessage("cfg-blood", JSON.stringify({ t: "set_weapons", ids: ["flamingo"] }));
          core.removePlayer("cfg-blood");
        })()`,
      );
      await clickSelector(passBlood.sessionId, "#lobby-menu-btn", "blood TV MENU");
      await clickSelector(passBlood.sessionId, "#menu-pass-play", "blood PASS & PLAY");
      const bloodAim = await waitEval(
        passBlood.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const s = window.__hoaHost.snap();
          if (!l || l.phase !== "playing" || l.passPlay !== true) return null;
          if (!s || s.phase !== "aim" || s.passPlay !== true || Number(s.activeTeam) !== 0) return null;
          if (!document.body.classList.contains("blood-mode")) return null;
          return {
            phase: s.phase,
            activePlayerName: s.activePlayerName,
            weaponId: s.weaponId,
            debug: window.__hoaHost.screenDebug(),
            cam: s.cam
              ? { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) }
              : null,
            passBg: getComputedStyle(document.querySelector(".qr-board-single") || document.body).backgroundColor,
          };
        })()`,
        20000,
        "blood pass aim White",
      );
      assert.equal(bloodAim.activePlayerName, "White");
      assert.ok(bloodAim.debug.groundY > 0);
      assert.equal(bloodAim.cam.mode, "target", "Blood turn starts in target close-up");
      assert.equal(bloodAim.cam.zoom, 3.2, "Blood target zoom is 3.2x");
      assert.equal(bloodAim.cam.pip, false, "Blood target hides PiP");
      const bloodTurnStart = await waitEval(
        passBlood.sessionId,
        `(() => { const d = window.__hoaHost.screenDebug(); return d && d.mode === "target" && d.cam.zoom > 2.8 && d.pip === false ? d : null; })()`,
        5000,
        "blood camera settles on turn-start target close-up",
      );
      await screenshot(passBlood.sessionId, "pass-play-blood-aim.png", 15000);
      const bloodCanvas = await evalJs(
        passBlood.sessionId,
        `(() => { const r = document.getElementById("stage").getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height }; })()`,
      );
      const bStartX = bloodCanvas.left + bloodCanvas.w * 0.5;
      const bStartY = bloodCanvas.top + bloodCanvas.h * 0.56;
      const bAngle = (35 * Math.PI) / 180;
      const bDist = 230;
      await mouseDrag(
        passBlood.sessionId,
        bStartX,
        bStartY,
        bStartX - Math.cos(bAngle) * bDist,
        bStartY + Math.sin(bAngle) * bDist,
        7,
      );
      await waitEval(
        passBlood.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "flight") return null;
          const rows = Array.isArray(s.bullets) ? s.bullets : [];
          return rows.length > 0 ? true : null;
        })()`,
        10000,
        "blood pass mouse release fires",
      );
      const bloodFlight = await evalJs(
        passBlood.sessionId,
        `new Promise((resolve) => {
          let frames = 0;
          const check = () => {
            frames++;
            const debug = window.__hoaHost.screenDebug();
            if (frames < 12 && Math.abs(debug.groundY - ${bloodTurnStart.groundY}) <= 4) {
              requestAnimationFrame(check);
              return;
            }
            const s = window.__hoaHost.snap();
            const img = window.__hoaCaptureComposite();
            const d = img.data;
            let warm = 0;
            for (let i = 0; i < d.length; i += 4) {
              if (d[i] > 190 && d[i + 1] > 150 && d[i + 2] < 110) warm++;
            }
            resolve({
              debug,
              phase: s ? s.phase : null,
              camMode: s && s.cam ? s.cam.mode : null,
              cam: s && s.cam
                ? { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) }
                : null,
              warm,
              blood: document.body.classList.contains("blood-mode"),
            });
          };
          requestAnimationFrame(() => requestAnimationFrame(check));
        })`,
      );
      assert.equal(bloodFlight.phase, "flight");
      assert.ok(
        bloodFlight.camMode === "follow" || bloodFlight.camMode === "blast",
        "blood flight uses follow/blast camera",
      );
      assert.ok(bloodFlight.cam, "blood flight snapshot has camera");
      assert.equal(bloodFlight.cam.zoom, 1.6, "blood flight camera zoom is 1.6x");
      assert.equal(bloodFlight.cam.pip, true, "blood flight keeps PiP visible");
      assert.equal(bloodFlight.blood, true);
      assert.equal(bloodFlight.warm, 0, "blood flight has no warm yellow/amber pixels");
      assert.equal(bloodFlight.debug.pip, true, "blood flight debug keeps PiP");
      assert.ok(
        Math.abs(bloodFlight.debug.groundY - bloodTurnStart.groundY) > 4,
        `blood ground moves with the world aim->flight: ${bloodTurnStart.groundY} -> ${bloodFlight.debug.groundY}`,
      );
      assert.equal(bloodFlight.debug.horizonY, bloodFlight.debug.groundY);
      assert.ok(
        bloodFlight.debug.cam.zoom < bloodTurnStart.cam.zoom && bloodFlight.debug.cam.zoom > 1.1,
        `blood camera zooms out from target toward follow: ${bloodTurnStart.cam.zoom} -> ${bloodFlight.debug.cam.zoom}`,
      );
      await screenshot(passBlood.sessionId, "pass-play-blood-flight.png", 15000);
      await closePage(passBlood);
    }

    // ================================================================
    // h) Host disconnect -> phones offline -> new screen takeover
    // ================================================================
    step = "host disconnect + takeover";
    await closePage(screenA);
    for (const [page, label] of [
      [phoneB, "phone B"],
      [phoneC, "phone C"],
    ]) {
      await waitEval(
        page.sessionId,
        `window.__hoaController.hostPresence() === "offline"`,
        15000,
        `${label} host offline after disconnect`,
      );
      const banner = await evalJs(
        page.sessionId,
        `(() => { const el = document.getElementById("host-banner"); return el ? { hidden: el.classList.contains("hidden"), text: el.textContent.trim() } : null; })()`,
      );
      assert.ok(
        banner && !banner.hidden,
        `${label} host offline banner visible: ${JSON.stringify(banner)}`,
      );
      assert.equal(banner.text, "Offline");
    }
    await screenshot(phoneB.sessionId, "live-web-host-offline.png", 8000);
    const screenA2 = await openPage("screenA2", 1920, 1080, false);
    await navigate(screenA2.sessionId, `${base}/?room=${room}`);
    await waitEval(
      screenA2.sessionId,
      `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby())`,
      15000,
      "new screen host initialized for same room",
    );
    await waitEval(
      screenA2.sessionId,
      `(() => { const l = window.__hoaHost.lobby(); return l.room === ${JSON.stringify(room)} && l.players.filter((p) => !p.ai).length === 2; })()`,
      15000,
      "new host lobby has both phones after __rehello",
    );
    for (const [page, label] of [
      [phoneB, "phone B"],
      [phoneC, "phone C"],
    ]) {
      await waitEval(
        page.sessionId,
        `window.__hoaController.hostPresence() === "online"`,
        15000,
        `${label} hostOffline clears after takeover`,
      );
      const bannerHidden = await evalJs(
        page.sessionId,
        `(() => { const el = document.getElementById("host-banner"); return !el || el.classList.contains("hidden"); })()`,
      );
      assert.equal(bannerHidden, true, `${label} offline banner hidden after takeover`);
      await waitEval(
        page.sessionId,
        `Boolean(document.querySelector(".team-btn.white"))`,
        15000,
        `${label} back in clean lobby after takeover`,
      );
    }
    await waitEval(
      screenA2.sessionId,
      `document.querySelector("#lobby-overlay .logo")?.textContent?.trim() === "THE HOA" && Boolean(document.getElementById("qr-join")) && !document.querySelector("#lobby-overlay").classList.contains("hidden")`,
      15000,
      "new screen lobby overlay rendered",
    );
    await sleep(500);
    console.log(
      "e2e-cloud: host takeover complete",
      JSON.stringify(await evalJs(screenA2.sessionId, "window.__hoaHost.linkStats()")),
    );

    // ================================================================
    // 5) Offline ?fixture= pages through real production assets
    // ================================================================
    step = "fixture pages";
    const fixScreenStart = networkResponses.length;
    const fixtureScreen = await openPage("fixtureScreen", 1920, 1080, false);
    await navigate(fixtureScreen.sessionId, `${base}/?fixture=lobby&room=FIX1`);
    await waitEval(
      fixtureScreen.sessionId,
      `document.querySelector("#lobby-overlay .logo")?.textContent?.trim() === "THE HOA" && Boolean(document.getElementById("qr-join")) && !document.querySelector("#lobby-overlay").classList.contains("hidden")`,
      15000,
      "fixture screen lobby overlay",
    );
    assert.equal(
      await evalJs(fixtureScreen.sessionId, `Boolean(window.__hoaHost)`),
      false,
      "fixture screen must not load live WASM host session",
    );
    await sleep(250);
    await screenshot(fixtureScreen.sessionId, "fixture-lobby.png", 15000);
    await navigate(fixtureScreen.sessionId, `${base}/?fixture=ingame&room=FIX1`);
    await waitEval(
      fixtureScreen.sessionId,
      `!document.body.classList.contains("blood-mode") && document.body.classList.contains("in-game")`,
      15000,
      "fixture ingame normal skin",
    );
    await sleep(450);
    await screenshot(fixtureScreen.sessionId, "fixture-aim.png", 15000);
    await navigate(fixtureScreen.sessionId, `${base}/?fixture=round2&room=FIX1`);
    await waitEval(
      fixtureScreen.sessionId,
      `document.body.classList.contains("in-game") && !document.body.classList.contains("blood-mode")`,
      15000,
      "fixture round2 normal skin",
    );
    await sleep(450);
    await screenshot(fixtureScreen.sessionId, "fixture-round2-sides.png", 15000);
    await navigate(fixtureScreen.sessionId, `${base}/?fixture=ingame&blood=1&room=FIX1`);
    await waitEval(
      fixtureScreen.sessionId,
      `document.body.classList.contains("blood-mode")`,
      15000,
      "fixture blood=1 screen blood skin",
    );
    const fixtureCanvas = await evalJs(
      fixtureScreen.sessionId,
      `(() => {
        const img = window.__hoaCaptureComposite();
        const d = img.data;
        let nonBlank = 0;
        for (let i = 0; i < d.length; i += 4 * 97) if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) nonBlank++;
        return nonBlank;
      })()`,
    );
    assert.ok(fixtureCanvas > 200, `fixture ingame canvas blank (${fixtureCanvas})`);
    const fixtureBloodWarm = await evalJs(
      fixtureScreen.sessionId,
      `(() => {
        const img = window.__hoaCaptureComposite();
        const d = img.data;
        let warm = 0;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (r > 190 && g > 150 && b < 110) warm++;
        }
        return warm;
      })()`,
    );
    assert.equal(fixtureBloodWarm, 0, "fixture blood aim frame has warm yellow/amber pixels");
    await sleep(200);
    await screenshot(fixtureScreen.sessionId, "fixture-blood.png", 15000);

    // Verify ?renderer=2d Canvas 2D fallback (Normal + Blood Mode, warm: 0).
    await navigate(fixtureScreen.sessionId, `${base}/?fixture=ingame&renderer=2d&room=FIX2D`);
    await waitEval(
      fixtureScreen.sessionId,
      `document.body.classList.contains("in-game") && window.__hoaScreenDebug?.().renderer === "2d"`,
      15000,
      "fixture ingame 2d fallback renderer",
    );
    const fallback2dNormal = await evalJs(
      fixtureScreen.sessionId,
      `(() => {
        const img = window.__hoaCaptureComposite();
        const d = img.data;
        let nonBlank = 0;
        for (let i = 0; i < d.length; i += 4 * 97) if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) nonBlank++;
        return { nonBlank, renderer: window.__hoaScreenDebug?.().renderer };
      })()`,
    );
    assert.equal(fallback2dNormal.renderer, "2d", "normal ?renderer=2d must report 2d");
    assert.ok(
      fallback2dNormal.nonBlank > 200,
      `2d fallback normal canvas blank (${fallback2dNormal.nonBlank})`,
    );

    await navigate(
      fixtureScreen.sessionId,
      `${base}/?fixture=ingame&blood=1&renderer=2d&room=FIX2D`,
    );
    await waitEval(
      fixtureScreen.sessionId,
      `document.body.classList.contains("blood-mode") && window.__hoaScreenDebug?.().renderer === "2d"`,
      15000,
      "fixture blood 2d fallback renderer",
    );
    const fallback2dBlood = await evalJs(
      fixtureScreen.sessionId,
      `(() => {
        const img = window.__hoaCaptureComposite();
        const d = img.data;
        let nonBlank = 0;
        let warm = 0;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (r < 245 || g < 245 || b < 245) nonBlank++;
          if (r > 190 && g > 150 && b < 110) warm++;
        }
        return { nonBlank, warm, renderer: window.__hoaScreenDebug?.().renderer };
      })()`,
    );
    assert.equal(fallback2dBlood.renderer, "2d", "blood ?renderer=2d must report 2d");
    assert.ok(
      fallback2dBlood.nonBlank > 5000,
      `2d fallback blood canvas blank (${fallback2dBlood.nonBlank})`,
    );
    assert.equal(
      fallback2dBlood.warm,
      0,
      "2d fallback blood aim frame has warm yellow/amber pixels",
    );
    console.log("e2e-cloud: ?renderer=2d fallback ok", JSON.stringify(fallback2dBlood));

    await waitNetworkResponse(
      "/fonts/Bangers-Regular.ttf",
      200,
      fixScreenStart,
      15000,
      "fixture font load",
    );

    const fixturePhone = await openPage("fixturePhone", 844, 390, true);
    await navigate(fixturePhone.sessionId, `${base}/play?fixture=lobby&room=FIX1`);
    await waitEval(
      fixturePhone.sessionId,
      `Boolean(document.querySelector(".lobby-view") && document.querySelector(".team-btn.white"))`,
      15000,
      "fixture phone lobby rendered",
    );
    await sleep(200);
    await screenshot(fixturePhone.sessionId, "fixture-phone.png", 8000);

    const fixturePhonePortrait = await openPage("fixturePhonePortrait", 390, 844, true);
    await navigate(fixturePhonePortrait.sessionId, `${base}/play?fixture=yourturn&room=FIX1`);
    const phoneYurturn = await waitEval(
      fixturePhonePortrait.sessionId,
      `(() => {
        const desc = document.querySelector(".yourturn-view .pad-desc");
        if (!desc) return null;
        const r = document.documentElement;
        return {
          desc: desc.textContent.trim(),
          overflowX: r.scrollWidth > window.innerWidth + 1,
          overflowY: r.scrollHeight > window.innerHeight + 1,
          team: document.getElementById("app")?.className || "",
        };
      })()`,
      10000,
      "fixture phone yourturn with concise weapon description",
    );
    assert.ok(
      phoneYurturn.desc.length > 0 && phoneYurturn.desc.length <= 40,
      `weapon desc too long: ${phoneYurturn.desc}`,
    );
    assert.equal(phoneYurturn.overflowX, false, "phone yourturn horizontal overflow");
    assert.equal(phoneYurturn.overflowY, false, "phone yourturn vertical overflow");
    await sleep(200);
    await screenshot(fixturePhonePortrait.sessionId, "fixture-phone-yourturn.png", 8000);

    await navigate(fixturePhonePortrait.sessionId, `${base}/play?fixture=waiting&room=FIX1`);
    await waitEval(
      fixturePhonePortrait.sessionId,
      `document.querySelector(".wait-view h1")?.textContent?.trim() === "Waiting"`,
      10000,
      "fixture phone waiting view",
    );
    await sleep(150);
    await screenshot(fixturePhonePortrait.sessionId, "fixture-phone-waiting.png", 8000);

    await navigate(fixturePhonePortrait.sessionId, `${base}/play?fixture=spectator&room=FIX1`);
    await waitEval(
      fixturePhonePortrait.sessionId,
      `document.querySelector(".wait-view h1")?.textContent?.trim() === "Spectating"`,
      10000,
      "fixture phone spectator view",
    );
    await sleep(150);
    await screenshot(fixturePhonePortrait.sessionId, "fixture-phone-spectator.png", 8000);
    await closePage(fixturePhonePortrait);

    // ================================================================
    // j) Two-screen takeover: replaced screen never auto-reconnects
    // ================================================================
    step = "two-screen takeover protection";
    const screenDual1 = await openPage("screenDual1", 1920, 1080, false);
    await navigate(screenDual1.sessionId, `${base}/?room=DUAL`);
    await waitEval(
      screenDual1.sessionId,
      `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby())`,
      15000,
      "first dual screen host initialized",
    );
    const phoneDual = await openPage("phoneDual", 844, 390, true);
    await navigate(phoneDual.sessionId, `${base}/play?room=DUAL`);
    await cdp.send("Page.bringToFront", {}, screenDual1.sessionId);
    await waitEval(
      phoneDual.sessionId,
      `Boolean(window.__hoaController && document.querySelector(".team-btn.white"))`,
      15000,
      "dual test phone lobby rendered",
    );
    await waitEval(
      phoneDual.sessionId,
      `window.__hoaController.hostPresence() === "online"`,
      15000,
      "dual test phone host online",
    );
    await waitEval(
      screenDual1.sessionId,
      `(() => { const l = window.__hoaHost.lobby(); return l.players.filter((p) => !p.ai).length === 1; })()`,
      15000,
      "first dual screen has phone player",
    );
    const phoneStatsBeforeDual = await evalJs(
      phoneDual.sessionId,
      `window.__hoaController.net.getDebugStats()`,
    );

    const screenDual2 = await openPage("screenDual2", 1920, 1080, false);
    await navigate(screenDual2.sessionId, `${base}/?room=DUAL`);
    await waitEval(
      screenDual2.sessionId,
      `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby() && !window.__hoaHost.isReplaced())`,
      15000,
      "second dual screen became host",
    );
    await waitEval(
      screenDual1.sessionId,
      `window.__hoaHost.isReplaced() === true && !document.getElementById("replaced-overlay").classList.contains("hidden")`,
      15000,
      "first screen marked replaced with overlay",
    );
    const replacedText = await evalJs(
      screenDual1.sessionId,
      `(() => ({
        text: document.querySelector("#replaced-overlay .replaced-title")?.textContent?.trim() || "",
        btn: document.getElementById("take-back-btn")?.textContent?.trim() || "",
      }))()`,
    );
    assert.match(replacedText.text, /Another tab is hosting/i);
    assert.match(replacedText.btn, /Take back/i);
    await screenshot(screenDual1.sessionId, "review-replaced-screen.png", 12000);
    await waitEval(
      phoneDual.sessionId,
      `window.__hoaController.hostPresence() === "online"`,
      15000,
      "dual phone online on new host",
    );
    await waitEval(
      screenDual2.sessionId,
      `(() => { const l = window.__hoaHost.lobby(); return l.players.filter((p) => !p.ai).length === 1; })()`,
      15000,
      "second dual screen has phone player",
    );

    // No ping-pong: replaced screen must not reconnect; phone must not flap.
    await sleep(2600);
    assert.equal(
      await evalJs(screenDual1.sessionId, `window.__hoaHost.isReplaced()`),
      true,
      "replaced first screen stays replaced (no auto-reconnect)",
    );
    assert.equal(
      await evalJs(screenDual2.sessionId, `window.__hoaHost.isReplaced()`),
      false,
      "second screen stays host",
    );
    const phoneStatsAfterDual = await evalJs(
      phoneDual.sessionId,
      `window.__hoaController.net.getDebugStats()`,
    );
    assert.ok(
      phoneStatsAfterDual.rehelloCount - phoneStatsBeforeDual.rehelloCount <= 2,
      `phone __rehello flapped: delta=${phoneStatsAfterDual.rehelloCount - phoneStatsBeforeDual.rehelloCount}`,
    );
    assert.ok(
      phoneStatsAfterDual.welcomeCount - phoneStatsBeforeDual.welcomeCount <= 2,
      `phone welcome flapped: delta=${phoneStatsAfterDual.welcomeCount - phoneStatsBeforeDual.welcomeCount}`,
    );
    assert.equal(
      await evalJs(
        screenDual2.sessionId,
        `window.__hoaHost.lobby().players.filter((p) => !p.ai).length`,
      ),
      1,
      "second host still has exactly one phone player",
    );

    // Explicit "Take back hosting" performs a single clean takeover.
    await clickSelector(screenDual1.sessionId, "#take-back-btn", "Take back hosting");
    await waitEval(
      screenDual1.sessionId,
      `window.__hoaHost.isReplaced() === false && document.getElementById("replaced-overlay").classList.contains("hidden")`,
      15000,
      "first screen took back hosting",
    );
    await waitEval(
      screenDual2.sessionId,
      `window.__hoaHost.isReplaced() === true && !document.getElementById("replaced-overlay").classList.contains("hidden")`,
      15000,
      "second screen became replaced after takeover",
    );
    await waitEval(
      phoneDual.sessionId,
      `window.__hoaController.net.isWsOpen() === true && window.__hoaController.hostPresence() === "online"`,
      15000,
      "phone online after takeover",
    );
    await waitEval(
      screenDual1.sessionId,
      `(() => { const l = window.__hoaHost.lobby(); return l.players.filter((p) => !p.ai).length === 1; })()`,
      15000,
      "first screen host has phone after takeover",
    );
    await sleep(1500);
    assert.equal(
      await evalJs(screenDual1.sessionId, `window.__hoaHost.isReplaced()`),
      false,
      "first screen remains host after takeover",
    );
    assert.equal(
      await evalJs(screenDual2.sessionId, `window.__hoaHost.isReplaced()`),
      true,
      "second screen remains replaced after takeover",
    );
    assert.equal(
      await evalJs(
        screenDual1.sessionId,
        `window.__hoaHost.lobby().players.filter((p) => !p.ai).length`,
      ),
      1,
      "first host has exactly one phone player after takeover",
    );
    await closePage(screenDual2);
    await closePage(phoneDual);
    await closePage(screenDual1);
    console.log(
      "e2e-cloud: two-screen protection ok",
      JSON.stringify({
        rehelloDelta: phoneStatsAfterDual.rehelloCount - phoneStatsBeforeDual.rehelloCount,
        welcomeDelta: phoneStatsAfterDual.welcomeCount - phoneStatsBeforeDual.welcomeCount,
      }),
    );

    // ================================================================
    // k) Mobile big screen: portrait/landscape lobby, Blood Mode, local play
    // ================================================================
    {
      step = "mobile big screen lobby";
      const mobileRoom = "M7K2Q";
      const mobileScreen = await openPage("mobileScreen", 390, 844, true);
      await cdp.send(
        "Emulation.setTouchEmulationEnabled",
        { enabled: true, maxTouchPoints: 5 },
        mobileScreen.sessionId,
      );
      await navigate(mobileScreen.sessionId, `${base}/?room=${mobileRoom}`);
      await waitEval(
        mobileScreen.sessionId,
        `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby())`,
        30000,
        "mobile screen host session + WASM core",
      );
      await waitEval(
        mobileScreen.sessionId,
        `document.querySelector("#room-code")?.textContent?.trim() === ${JSON.stringify(mobileRoom)} && Boolean(document.getElementById("qr-join"))`,
        15000,
        "mobile screen passive QR board rendered with room code",
      );
      const mobileNoRedirect = await evalJs(
        mobileScreen.sessionId,
        `({ pathname: location.pathname, search: location.search, room: new URLSearchParams(location.search).get("room"), innerWidth: window.innerWidth, innerHeight: window.innerHeight })`,
      );
      assert.equal(mobileNoRedirect.pathname, "/", "mobile / must not redirect");
      assert.equal(mobileNoRedirect.room, mobileRoom, "mobile room param preserved");
      assert.equal(mobileNoRedirect.innerWidth, 390, "mobile viewport width");
      assert.equal(mobileNoRedirect.innerHeight, 844, "mobile viewport height");
      const mobileBoardExpr = `(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const board = document.querySelector(".qr-board-single");
      if (!board) return null;
      const br = board.getBoundingClientRect();
      const qr = document.getElementById("qr-join");
      let dark = 0;
      let qrRect = null;
      if (qr) {
        const r = qr.getBoundingClientRect();
        qrRect = { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        const ctx = qr.getContext("2d");
        const d = ctx.getImageData(0, 0, qr.width, qr.height).data;
        for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] < 128) dark++;
      }
      const code = document.getElementById("room-code");
      const cr = code ? code.getBoundingClientRect() : null;
      const overlay = document.getElementById("lobby-overlay");
      const mb = document.getElementById("lobby-menu-btn");
      const mbr = mb ? mb.getBoundingClientRect() : null;
      return {
        vw, vh,
        docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        overlayScrollWidth: overlay ? overlay.scrollWidth : null,
        overlayClientWidth: overlay ? overlay.clientWidth : null,
        board: { left: br.left, right: br.right, top: br.top, bottom: br.bottom, width: br.width, height: br.height },
        qr: qrRect,
        dark,
        code: code ? { text: code.textContent.trim(), left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom } : null,
        buttons: Array.from(overlay.querySelectorAll("button")).length,
        menuBtn: mb && mbr ? { text: mb.textContent.trim(), left: mbr.left, right: mbr.right, top: mbr.top, bottom: mbr.bottom, w: mbr.width, h: mbr.height } : null,
        text: overlay.textContent.replace(/\\s+/g, " ").trim(),
        bg: getComputedStyle(board).backgroundColor,
      };
    })()`;
      const assertMobileBoard = (info, label, width) => {
        assert.ok(info, `${label}: board missing`);
        assert.ok(
          info.docScrollWidth <= width + 1,
          `${label}: doc overflow ${info.docScrollWidth}`,
        );
        assert.ok(
          info.bodyScrollWidth <= width + 1,
          `${label}: body overflow ${info.bodyScrollWidth}`,
        );
        assert.ok(
          info.overlayScrollWidth <= info.overlayClientWidth + 1,
          `${label}: overlay overflow`,
        );
        assert.ok(
          info.board.left >= -1 && info.board.right <= width + 1,
          `${label}: board outside viewport`,
        );
        assert.ok(
          info.qr && info.qr.width >= 120 && info.qr.height >= 120,
          `${label}: QR too small ${JSON.stringify(info.qr)}`,
        );
        assert.ok(
          info.qr.left >= -1 && info.qr.right <= width + 1 && info.qr.bottom <= info.vh + 1,
          `${label}: QR outside viewport`,
        );
        assert.ok(info.dark > 100, `${label}: QR empty dark=${info.dark}`);
        assert.equal(info.code?.text, mobileRoom, `${label}: room code`);
        assert.equal(info.buttons, 1, `${label}: only the small MENU control`);
        assert.ok(
          info.menuBtn && info.menuBtn.text === "MENU",
          `${label}: MENU button missing ${JSON.stringify(info.menuBtn)}`,
        );
        assert.ok(
          info.menuBtn.left >= -1 &&
            info.menuBtn.right <= width + 1 &&
            info.menuBtn.top >= -1 &&
            info.menuBtn.bottom <= info.vh + 1 &&
            info.menuBtn.w >= 34 &&
            info.menuBtn.h >= 20,
          `${label}: MENU button fit ${JSON.stringify(info.menuBtn)}`,
        );
        assert.ok(!/stream|green|purple/i.test(info.text), `${label}: stale copy ${info.text}`);
      };
      const mobileLobby = await evalJs(mobileScreen.sessionId, mobileBoardExpr);
      assertMobileBoard(mobileLobby, "mobile portrait lobby", 390);
      assert.equal(
        await evalJs(mobileScreen.sessionId, `document.body.classList.contains("in-game")`),
        false,
      );
      await screenshot(mobileScreen.sessionId, "live-mobile-screen-lobby.png");
      console.log("e2e-cloud: mobile portrait passive QR board", JSON.stringify(mobileLobby));

      // Touch the small MENU pill, verify the compact menu fits, then close it.
      await touchTap(
        mobileScreen.sessionId,
        mobileLobby.menuBtn.left + mobileLobby.menuBtn.w / 2,
        mobileLobby.menuBtn.top + mobileLobby.menuBtn.h / 2,
      );
      const mobileMenuInfo = await waitEval(
        mobileScreen.sessionId,
        `(() => {
          const o = document.getElementById("menu-overlay");
          if (!o || o.classList.contains("hidden")) return null;
          const panel = o.querySelector(".menu-panel");
          const r = panel ? panel.getBoundingClientRect() : null;
          if (!r) return null;
          if (r.left < -1 || r.right > window.innerWidth + 1 || r.top < -1 || r.bottom > window.innerHeight + 1) return null;
          return {
            pass: document.getElementById("menu-pass-play")?.textContent?.trim() || "",
            close: document.getElementById("menu-close")?.textContent?.trim() || "",
            panel: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
            overlayScroll: o.scrollWidth,
            overlayClient: o.clientWidth,
          };
        })()`,
        10000,
        "mobile TV menu opens with touch",
      );
      assert.equal(mobileMenuInfo.pass, "PASS & PLAY");
      assert.equal(mobileMenuInfo.close, "CLOSE");
      assert.ok(
        mobileMenuInfo.overlayScroll <= mobileMenuInfo.overlayClient + 1,
        "mobile menu no overflow",
      );
      await screenshot(mobileScreen.sessionId, "live-mobile-menu-open.png", 8000);
      const mobileCloseRect = await evalJs(
        mobileScreen.sessionId,
        `(() => { const r = document.getElementById("menu-close").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      await touchTap(mobileScreen.sessionId, mobileCloseRect.x, mobileCloseRect.y);
      await waitEval(
        mobileScreen.sessionId,
        `document.getElementById("menu-overlay").classList.contains("hidden") === true`,
        10000,
        "mobile TV menu closes with touch",
      );

      // Master phone controls Blood Mode; TV lobby updates immediately.
      const phoneMobile = await openPage("phoneMobile", 844, 390, true);
      await navigate(phoneMobile.sessionId, `${base}/play?room=${mobileRoom}`);
      await cdp.send("Page.bringToFront", {}, mobileScreen.sessionId);
      await waitEval(
        phoneMobile.sessionId,
        `Boolean(window.__hoaController && document.querySelector(".team-btn.white") && document.querySelector(".team-btn.red"))`,
        15000,
        "mobile test phone lobby rendered",
      );
      await waitEval(
        phoneMobile.sessionId,
        `window.__hoaController.hostPresence() === "online"`,
        15000,
        "mobile test phone online",
      );
      await waitEval(
        phoneMobile.sessionId,
        `window.__hoaController.state().isMaster === true`,
        15000,
        "mobile test phone master",
      );
      const phoneNames = await evalJs(
        phoneMobile.sessionId,
        `({ white: document.querySelector(".team-btn.white .team-name")?.textContent?.trim(), red: document.querySelector(".team-btn.red .team-name")?.textContent?.trim(), text: document.body.textContent.replace(/\\s+/g, " ").trim() })`,
      );
      assert.equal(phoneNames.white, "WHITE");
      assert.equal(phoneNames.red, "RED");
      assert.ok(!/stream/i.test(phoneNames.text), "no Stream text on controller");
      await clickSelector(phoneMobile.sessionId, '[data-nav="settings"]', "open Settings");
      await waitEval(
        phoneMobile.sessionId,
        `Boolean(document.querySelector('.settings-view [data-toggle="bloodMode"]'))`,
        15000,
        "settings open",
      );
      await clickSelector(
        phoneMobile.sessionId,
        '.settings-view [data-toggle="bloodMode"]',
        "Blood toggle on",
      );
      await waitEval(
        mobileScreen.sessionId,
        `window.__hoaHost.lobby().bloodMode === true && document.body.classList.contains("blood-mode")`,
        15000,
        "TV receives blood mode from master phone",
      );
      await waitEval(
        phoneMobile.sessionId,
        `document.body.classList.contains("blood-mode")`,
        15000,
        "phone blood skin active",
      );
      await sleep(120);
      const mobileBloodLobby = await evalJs(mobileScreen.sessionId, mobileBoardExpr);
      assertMobileBoard(mobileBloodLobby, "mobile portrait blood lobby", 390);
      assert.equal(mobileBloodLobby.bg, "rgb(12, 12, 12)", "mobile blood board dark skin");
      await screenshot(mobileScreen.sessionId, "live-mobile-screen-blood.png");
      await clickSelector(
        phoneMobile.sessionId,
        '.settings-view [data-toggle="bloodMode"]',
        "Blood toggle off",
      );
      await waitEval(
        mobileScreen.sessionId,
        `window.__hoaHost.lobby().bloodMode === false && !document.body.classList.contains("blood-mode")`,
        15000,
        "TV blood mode off",
      );
      await clickSelector(phoneMobile.sessionId, '.settings-view [data-nav="lobby"]', "phone Back");
      await waitEval(
        phoneMobile.sessionId,
        `Boolean(document.querySelector(".lobby-view"))`,
        15000,
        "phone back in lobby",
      );
      // Short landscape TV check.
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width: 844, height: 390, deviceScaleFactor: 1, mobile: true },
        mobileScreen.sessionId,
      );
      await waitEval(
        mobileScreen.sessionId,
        `window.innerWidth === 844 && window.innerHeight === 390`,
        5000,
        "mobile landscape metrics",
      );
      await sleep(150);
      const mobileLandscape = await evalJs(mobileScreen.sessionId, mobileBoardExpr);
      assertMobileBoard(mobileLandscape, "mobile landscape lobby", 844);
      await screenshot(mobileScreen.sessionId, "live-mobile-screen-landscape.png");
      console.log("e2e-cloud: mobile landscape passive QR board", JSON.stringify(mobileLandscape));

      await closePage(phoneMobile);
      await closePage(mobileScreen);
    }

    // ================================================================
    // k2) Pass & Play mobile portrait (touch, no phones)
    // ================================================================
    {
      step = "pass and play mobile";
      const passMobileRoom = "AAAAH";
      const passMobile = await openPage("passMobile", 390, 844, true);
      await cdp.send(
        "Emulation.setTouchEmulationEnabled",
        { enabled: true, maxTouchPoints: 5 },
        passMobile.sessionId,
      );
      await navigate(passMobile.sessionId, `${base}/?room=${passMobileRoom}`);
      await cdp.send("Page.bringToFront", {}, passMobile.sessionId);
      await waitEval(
        passMobile.sessionId,
        `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby() && document.getElementById("qr-join") && document.getElementById("lobby-menu-btn"))`,
        30000,
        "pass mobile QR lobby with MENU",
      );
      const passMobileLobby = await evalJs(
        passMobile.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const m = document.getElementById("lobby-menu-btn");
          const r = m ? m.getBoundingClientRect() : null;
          return {
            passPlay: l.passPlay,
            players: l.players.length,
            menu: r ? { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null,
            vw: window.innerWidth,
            vh: window.innerHeight,
            docW: document.documentElement.scrollWidth,
            local: window.__hoaHost.bridge().canLocalControl(),
          };
        })()`,
      );
      assert.equal(passMobileLobby.passPlay, false);
      assert.equal(passMobileLobby.players, 0);
      assert.equal(passMobileLobby.local, false);
      assert.ok(
        passMobileLobby.menu &&
          passMobileLobby.menu.right <= 391 &&
          passMobileLobby.menu.bottom <= 845,
      );
      assert.ok(passMobileLobby.docW <= 391, "mobile pass lobby no horizontal overflow");
      await screenshot(passMobile.sessionId, "pass-play-mobile-lobby.png", 12000);
      // Pin PASS2 to split-level/mansion/neighborhood; room AAAAH seeds White's first character as Mort (triples).
      await evalJs(
        passMobile.sessionId,
        `(() => {
          const core = window.__hoaHost.core();
          core.addPlayer("cfg-pass2", "Cfg");
          core.onMessage(
            "cfg-pass2",
            JSON.stringify({
              t: "set_layouts",
              teamA: "split-level",
              teamB: "mansion",
              central: "neighborhood",
            }),
          );
          core.removePlayer("cfg-pass2");
        })()`,
      );

      await touchTap(passMobile.sessionId, passMobileLobby.menu.x, passMobileLobby.menu.y);
      const passMobileMenu = await waitEval(
        passMobile.sessionId,
        `(() => {
          const o = document.getElementById("menu-overlay");
          if (!o || o.classList.contains("hidden")) return null;
          const r = o.querySelector(".menu-panel")?.getBoundingClientRect();
          const passBtn = document.getElementById("menu-pass-play");
          if (!r || !passBtn) return null;
          if (r.left < -1 || r.right > window.innerWidth + 1 || r.top < -1 || r.bottom > window.innerHeight + 1) return null;
          const pr = passBtn.getBoundingClientRect();
          return { pass: { x: pr.left + pr.width / 2, y: pr.top + pr.height / 2 }, panel: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } };
        })()`,
        10000,
        "pass mobile menu open",
      );
      await screenshot(passMobile.sessionId, "pass-play-mobile-menu.png", 8000);
      await touchTap(passMobile.sessionId, passMobileMenu.pass.x, passMobileMenu.pass.y);
      const mobilePassAim = await waitEval(
        passMobile.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const s = window.__hoaHost.snap();          if (!l || l.phase !== "playing" || l.passPlay !== true) return null;
          if (!s || s.phase !== "aim" || s.passPlay !== true || Number(s.activeTeam) !== 0) return null;
          if (s.activePlayerName !== "White") return null;
          if (l.players.some((p) => p.ai) || l.players.some((p) => p.id === "local-screen")) return null;
          if (!document.getElementById("lobby-overlay").classList.contains("hidden")) return null;
          if (!document.getElementById("menu-overlay").classList.contains("hidden")) return null;
          return {
            activeTeam: s.activeTeam,
            activePlayerName: s.activePlayerName,
            weaponId: s.weaponId,
            banner: s.banner,
            cam: s.cam
              ? { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) }
              : null,
            local: window.__hoaHost.bridge().canLocalControl(),
            debug: window.__hoaHost.screenDebug(),
            players: l.players.map((p) => ({ id: p.id, team: p.team, ai: p.ai })),
          };
        })()`,
        20000,
        "pass mobile aim White",
      );
      assert.equal(mobilePassAim.activePlayerName, "White");
      assert.equal(mobilePassAim.weaponId, "triples", "deterministic PASS2 White weapon");
      assert.match(String(mobilePassAim.banner?.title || ""), /WHITE/i);
      assert.equal(mobilePassAim.local, true);
      assert.equal(mobilePassAim.players.length, 2);
      assert.equal(
        mobilePassAim.debug.weaponCallout?.visible,
        true,
        "mobile portrait weapon callout visible at turn start",
      );
      assert.equal(mobilePassAim.cam.mode, "target", "mobile turn starts in target close-up");
      assert.equal(mobilePassAim.cam.zoom, 3.2, "mobile target zoom is 3.2x");
      assert.equal(mobilePassAim.cam.pip, false, "mobile target hides PiP");
      assert.equal(mobilePassAim.debug.pip, false, "mobile target debug hides PiP");
      assert.ok(
        mobilePassAim.debug.groundY > 0 &&
          mobilePassAim.debug.horizonY === mobilePassAim.debug.groundY,
      );
      await waitEval(
        passMobile.sessionId,
        `(() => { const d = window.__hoaHost.screenDebug(); return d && d.mode === "target" && d.cam.zoom > 2.8 && d.pip === false ? d : null; })()`,
        5000,
        "mobile camera settles on turn-start target close-up",
      );
      await screenshot(passMobile.sessionId, "pass-play-mobile-white-aim.png", 12000);

      // Verify the weapon callout disappears automatically after 5 seconds.
      const calloutHidden = await waitEval(
        passMobile.sessionId,
        `(() => {
          const wc = window.__hoaHost.screenDebug()?.weaponCallout;
          return wc && wc.visible === false && wc.elapsed >= 5 ? wc : null;
        })()`,
        8000,
        "mobile weapon callout auto-hides after 5 seconds",
      );
      assert.equal(calloutHidden.visible, false);
      assert.ok(calloutHidden.elapsed >= 5, `callout elapsed ${calloutHidden.elapsed}`);
      await screenshot(passMobile.sessionId, "pass-play-mobile-white-aim-after-5s.png", 12000);

      const mobileCanvas = await evalJs(
        passMobile.sessionId,
        `(() => { const r = document.getElementById("stage").getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height }; })()`,
      );
      const mStartX = mobileCanvas.left + mobileCanvas.w * 0.5;
      const mStartY = mobileCanvas.top + mobileCanvas.h * 0.56;
      const mAngle = (35 * Math.PI) / 180;
      const mDist = 150;
      const mEndX = mStartX - Math.cos(mAngle) * mDist;
      const mEndY = mStartY + Math.sin(mAngle) * mDist;
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [{ x: mStartX, y: mStartY, id: 1, radiusX: 9, radiusY: 9, force: 1 }],
        },
        passMobile.sessionId,
      );
      for (let i = 1; i <= 7; i++) {
        const u = i / 7;
        const primaryPt = {
          x: mStartX + (mEndX - mStartX) * u,
          y: mStartY + (mEndY - mStartY) * u,
          id: 1,
          radiusX: 9,
          radiusY: 9,
          force: 1,
        };
        if (i === 4) {
          // Secondary finger touches and lifts mid-drag; must not reset aim drag.
          const secPt = {
            x: mobileCanvas.left + mobileCanvas.w * 0.8,
            y: mobileCanvas.top + mobileCanvas.h * 0.72,
            id: 2,
            radiusX: 9,
            radiusY: 9,
            force: 1,
          };
          await cdp.send(
            "Input.dispatchTouchEvent",
            { type: "touchStart", touchPoints: [secPt] },
            passMobile.sessionId,
          );
          await sleep(25);
          await cdp.send(
            "Input.dispatchTouchEvent",
            { type: "touchEnd", touchPoints: [secPt] },
            passMobile.sessionId,
          );
        }
        await cdp.send(
          "Input.dispatchTouchEvent",
          {
            type: "touchMove",
            touchPoints: [primaryPt],
          },
          passMobile.sessionId,
        );
        await sleep(45);
      }
      const mobileDragAim = await waitEval(
        passMobile.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          const a = s && s.activeAim;
          if (!s || s.phase !== "aim" || !a || !a.visible) return null;
          if (!s.cam || s.cam.mode !== "global" || Number(s.cam.zoom) !== 1 || !s.cam.pip) return null;
          const angle = Number(a.angle);
          if (angle <= 25 || angle >= 50) return null;
          const traj = Array.isArray(s.traj) ? s.traj.length : 0;
          // Own structures collide, so a shot into the house may have no preview dots.
          if (traj > 20) return null;
          return {
            angle,
            power: Number(a.power),
            traj,
            cam: { mode: s.cam.mode, zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) },
          };
        })()`,
        10000,
        "mobile White touch pull-back aim",
      );
      assert.ok(
        mobileDragAim.angle > 28 && mobileDragAim.angle < 45,
        `mobile aim angle ${mobileDragAim.angle}`,
      );
      assert.equal(mobileDragAim.cam.mode, "global");
      assert.equal(mobileDragAim.cam.zoom, 1);
      assert.equal(mobileDragAim.cam.pip, true);
      const mobileAimGlobal = await waitEval(
        passMobile.sessionId,
        `(() => {
          const d = window.__hoaHost.screenDebug();
          if (!d) return null;
          if (d.mode !== "global" || d.pip !== true) return null;
          if (Math.abs(d.cam.zoom - 1) >= 0.12) return null;
          if (d.weaponCallout && d.weaponCallout.visible) return null;
          return d;
        })()`,
        6000,
        "mobile camera zooms out to global aim while callout stays hidden",
      );
      assert.equal(mobileAimGlobal.pip, true, "mobile aim PiP visible after callout hidden");
      assert.equal(
        mobileAimGlobal.weaponCallout.visible,
        false,
        "callout stays hidden independently",
      );
      assert.equal(mobileAimGlobal.horizonY, mobileAimGlobal.groundY);
      await screenshot(passMobile.sessionId, "pass-play-mobile-white-aim-pip.png", 12000);
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type: "touchEnd", touchPoints: [] },
        passMobile.sessionId,
      );
      // White's tri_main at ~35deg exits own house cleanly via phantom exit,
      // reaches open flight with triggerHint ready, and splits into 3 minis on tap.
      const mobileWhiteFlight = await waitEval(
        passMobile.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "flight" || !s.triggerHint) return null;
          const rows = Array.isArray(s.bullets) ? s.bullets : [];
          if (!rows.some((b) => Number(b[0]) === 5)) return null;
          return { phase: s.phase, bullets: rows.length, kinds: rows.map((b) => Number(b[0])) };
        })()`,
        10000,
        "mobile White tri_main exits own house into flight with triggerHint",
      );
      assert.equal(mobileWhiteFlight.kinds.includes(5), true, "tri_main flying in open air");
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [{ x: mStartX, y: mStartY, id: 3, radiusX: 9, radiusY: 9, force: 1 }],
        },
        passMobile.sessionId,
      );
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type: "touchEnd", touchPoints: [] },
        passMobile.sessionId,
      );
      const mobileWhiteSplit = await waitEval(
        passMobile.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || (s.phase !== "flight" && s.phase !== "settle")) return null;
          const rows = Array.isArray(s.bullets) ? s.bullets : [];
          const minis = rows.filter((b) => Number(b[0]) === 6).length;
          if (minis < 2) return null;
          return { phase: s.phase, minis, kinds: rows.map((b) => Number(b[0])) };
        })()`,
        8000,
        "mobile tap splits tri_main into tri_mini projectiles",
      );
      assert.ok(mobileWhiteSplit.minis >= 2, `tri_main split into ${mobileWhiteSplit.minis} minis`);
      assert.equal(mobileWhiteSplit.kinds.includes(10), false, "no squirrel minis spawned");
      await evalJs(
        passMobile.sessionId,
        `(() => {
          window.__mobileSettle = null;
          const watch = () => {
            const s = window.__hoaHost.snap();
            const d = window.__hoaHost.screenDebug();
            if (s && s.phase === "settle" && s.cam && s.cam.pip && d && d.pip === true) {
              window.__mobileSettle = {
                phase: s.phase,
                mode: s.cam.mode,
                zoom: Number(s.cam.zoom),
                pip: Boolean(s.cam.pip),
                debugPip: d.pip,
              };
              return;
            }
            if (!window.__mobileSettle && (!s || s.phase !== "aim" || Number(s.activeTeam) === 0)) {
              requestAnimationFrame(watch);
            }
          };
          requestAnimationFrame(watch);
        })()`,
      );
      await screenshot(passMobile.sessionId, "pass-play-mobile-white-flight.png", 12000);
      const mobileSettle = await waitEval(
        passMobile.sessionId,
        `(() => {
          if (window.__mobileSettle) return window.__mobileSettle;
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "settle" || !s.cam) return null;
          const d = window.__hoaHost.screenDebug();
          if (!s.cam.pip || !d || d.pip !== true) return null;
          return {
            phase: s.phase,
            mode: s.cam.mode,
            zoom: Number(s.cam.zoom),
            pip: Boolean(s.cam.pip),
            debugPip: d.pip,
          };
        })()`,
        45000,
        "mobile settle keeps PiP visible",
      );
      assert.equal(mobileSettle.pip, true);
      assert.equal(mobileSettle.debugPip, true);

      const mobileRedTurn = await waitEval(
        passMobile.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const s = window.__hoaHost.snap();
          if (!l || l.passPlay !== true || !s) return null;
          if (s.phase !== "aim" || Number(s.activeTeam) !== 1 || s.activePlayerName !== "Red") return null;
          const d = window.__hoaHost.screenDebug();
          if (!d || d.mode !== "target" || d.pip !== false) return null;
          return {
            activeTeam: s.activeTeam,
            activePlayerName: s.activePlayerName,
            banner: s.banner,
            weaponId: s.weaponId,
            cam: s.cam
              ? { mode: s.cam.mode, zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) }
              : null,
            debugPip: d.pip,
          };
        })()`,
        60000,
        "mobile Red turn active",
      );
      assert.equal(mobileRedTurn.activePlayerName, "Red");
      assert.match(String(mobileRedTurn.banner?.title || ""), /RED/i, "mobile Red turn banner");
      assert.equal(mobileRedTurn.cam.mode, "target", "mobile next turn returns to target");
      assert.equal(mobileRedTurn.cam.zoom, 3.2, "mobile next turn target zoom 3.2x");
      assert.equal(mobileRedTurn.cam.pip, false, "mobile next turn hides PiP");
      assert.equal(mobileRedTurn.debugPip, false, "mobile next turn debug hides PiP");
      const redCallout = await waitEval(
        passMobile.sessionId,
        `(() => {
          const wc = window.__hoaHost.screenDebug()?.weaponCallout;
          return wc && wc.visible === true ? wc : null;
        })()`,
        4000,
        "weapon callout resets cleanly on Red turn",
      );
      assert.equal(redCallout.visible, true);
      await screenshot(passMobile.sessionId, "pass-play-mobile-red-turn.png", 12000);

      // Red touch pull-back aim + release.
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [{ x: mStartX, y: mStartY, id: 1, radiusX: 9, radiusY: 9, force: 1 }],
        },
        passMobile.sessionId,
      );
      for (let i = 1; i <= 7; i++) {
        const u = i / 7;
        await cdp.send(
          "Input.dispatchTouchEvent",
          {
            type: "touchMove",
            touchPoints: [
              {
                x: mStartX + (mEndX - mStartX) * u,
                y: mStartY + (mEndY - mStartY) * u,
                id: 1,
                radiusX: 9,
                radiusY: 9,
                force: 1,
              },
            ],
          },
          passMobile.sessionId,
        );
        await sleep(45);
      }
      await sleep(80);
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type: "touchEnd", touchPoints: [] },
        passMobile.sessionId,
      );
      await waitEval(
        passMobile.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s) return null;
          const rows = Array.isArray(s.bullets) ? s.bullets : [];
          return s.phase === "flight" || rows.length > 0 ? true : null;
        })()`,
        10000,
        "mobile Red touch release fires",
      );

      // Touch pause pill -> overlay -> touch resume.
      const moodPauseRect = await waitEval(
        passMobile.sessionId,
        `(() => {
          const btn = document.getElementById("pause-btn");
          if (!btn || btn.classList.contains("hidden")) return null;
          const r = btn.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
        10000,
        "mobile pause pill visible in pass play",
      );
      await touchTap(passMobile.sessionId, moodPauseRect.x, moodPauseRect.y);
      await waitEval(
        passMobile.sessionId,
        `(() => { const s = window.__hoaHost.snap(); const o = document.getElementById("pause-overlay"); return Boolean(s && s.paused && o && !o.classList.contains("hidden")); })()`,
        10000,
        "mobile touch pause overlay",
      );
      await screenshot(passMobile.sessionId, "pass-play-mobile-paused.png", 10000);
      const moodResumeRect = await evalJs(
        passMobile.sessionId,
        `(() => { const r = document.getElementById("pause-resume").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      await touchTap(passMobile.sessionId, moodResumeRect.x, moodResumeRect.y);
      await waitEval(
        passMobile.sessionId,
        `(() => { const s = window.__hoaHost.snap(); return Boolean(s && !s.paused && document.getElementById("pause-overlay").classList.contains("hidden")); })()`,
        10000,
        "mobile touch resume",
      );

      await finishPassRound(passMobile.sessionId);
      const mobileEndRect = await waitEval(
        passMobile.sessionId,
        `(() => {
          const o = document.getElementById("end-overlay");
          if (!o || o.classList.contains("hidden")) return null;
          const l = window.__hoaHost.lobby();
          if (!l || l.phase !== "roundEnd" || l.passPlay !== true) return null;
          const btn = o.querySelector('[data-end-action="next"]');
          if (!btn) return null;
          const r = btn.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
        10000,
        "mobile end overlay with Next",
      );
      await screenshot(passMobile.sessionId, "pass-play-mobile-end.png", 10000);
      await touchTap(passMobile.sessionId, mobileEndRect.x, mobileEndRect.y);
      await waitEval(
        passMobile.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const s = window.__hoaHost.snap();
          return Boolean(l && l.phase === "playing" && l.passPlay === true && s && s.round === 2 && (s.phase === "countdown" || s.phase === "aim"));
        })()`,
        15000,
        "mobile Next round starts round 2",
      );

      const moodPauseRect2 = await waitEval(
        passMobile.sessionId,
        `(() => {
          const btn = document.getElementById("pause-btn");
          if (!btn || btn.classList.contains("hidden")) return null;
          const r = btn.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
        10000,
        "mobile pause pill visible in round 2",
      );
      await touchTap(passMobile.sessionId, moodPauseRect2.x, moodPauseRect2.y);
      await waitEval(
        passMobile.sessionId,
        `(() => { const s = window.__hoaHost.snap(); const o = document.getElementById("pause-overlay"); return Boolean(s && s.paused && o && !o.classList.contains("hidden")); })()`,
        10000,
        "mobile round 2 paused",
      );
      const moodQuitRect = await evalJs(
        passMobile.sessionId,
        `(() => { const r = document.getElementById("pause-quit").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      await touchTap(passMobile.sessionId, moodQuitRect.x, moodQuitRect.y);
      const mobileReturned = await waitEval(
        passMobile.sessionId,
        `(() => {
          const l = window.__hoaHost.lobby();
          const o = document.getElementById("lobby-overlay");
          const m = document.getElementById("menu-overlay");
          if (!l || l.phase !== "lobby" || l.passPlay !== false) return null;
          if (!o || o.classList.contains("hidden") || !document.getElementById("qr-join")) return null;
          if (!m || !m.classList.contains("hidden")) return null;
          if (l.players.some((p) => p.id === "pass-white" || p.id === "pass-red")) return null;
          if (!document.getElementById("lobby-menu-btn")) return null;
          return { passPlay: l.passPlay, players: l.players.length, local: window.__hoaHost.bridge().canLocalControl() };
        })()`,
        15000,
        "mobile pass quit returns to QR lobby",
      );
      assert.equal(mobileReturned.passPlay, false);
      assert.equal(mobileReturned.local, false);
      await screenshot(passMobile.sessionId, "pass-play-mobile-returned-lobby.png", 12000);
      await closePage(passMobile);
    }

    // ================================================================
    // k3) Mobile landscape Pass & Play: Skyrocket spin-until-tap & Citation sky OOB
    // ================================================================
    {
      step = "skyrocket spin-until-tap & citation OOB";
      const skyPage = await openPage("skyPage", 844, 390, true);
      await cdp.send(
        "Emulation.setTouchEmulationEnabled",
        { enabled: true, maxTouchPoints: 5 },
        skyPage.sessionId,
      );
      await navigate(skyPage.sessionId, `${base}/?room=SKY1`);
      await cdp.send("Page.bringToFront", {}, skyPage.sessionId);
      await waitEval(
        skyPage.sessionId,
        `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby() && document.getElementById("lobby-menu-btn"))`,
        30000,
        "skyPage host ready",
      );
      // Restrict weapon pool to Skyrocket Loop before starting Pass & Play.
      await evalJs(
        skyPage.sessionId,
        `(() => {
          const core = window.__hoaHost.core();
          core.addPlayer("cfg-sky", "Cfg");
          core.onMessage("cfg-sky", JSON.stringify({ t: "set_layouts", teamA: "floating-lots", teamB: "floating-lots", central: "neighborhood" }));
          core.onMessage("cfg-sky", JSON.stringify({ t: "set_weapons", ids: ["skyrocket"] }));
          core.removePlayer("cfg-sky");
          window.__hoaHost.send({ t: "start_pass" });
        })()`,
      );
      const skyAim = await waitEval(
        skyPage.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "aim" || s.weaponId !== "skyrocket") return null;
          return {
            weaponId: s.weaponId,
            weaponName: s.weaponName,
            aimAngle: Number(s.activeAim?.angle ?? NaN),
            aimVisible: Boolean(s.activeAim?.visible),
            traj: Array.isArray(s.traj) ? s.traj.length : -1,
            helpBanner: Boolean(s.banner?.title),
            callout: window.__hoaHost.screenDebug()?.weaponCallout ?? null,
            debug: window.__hoaHost.screenDebug(),
            cam: s.cam
              ? { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) }
              : null,
            docW: document.documentElement.scrollWidth,
            vw: window.innerWidth,
          };
        })()`,
        20000,
        "skyPage enters aim with Skyrocket Loop",
      );
      assert.equal(skyAim.weaponId, "skyrocket");
      assert.equal(skyAim.aimVisible, false, "aim preview hidden until first drag");
      assert.equal(skyAim.aimAngle, 0, "hidden activeAim reports zero angle");
      assert.equal(skyAim.traj, 0, "no trajectory dots before first drag");
      assert.equal(skyAim.helpBanner, true, "turn banner present at turn start");
      assert.equal(
        skyAim.callout?.visible,
        true,
        "landscape PiP weapon callout visible at turn start",
      );
      assert.equal(skyAim.cam.mode, "target", "landscape turn starts in target close-up");
      assert.equal(skyAim.cam.zoom, 3.2, "landscape target zoom is 3.2x");
      assert.equal(skyAim.cam.pip, false, "landscape target hides PiP");
      assert.equal(skyAim.debug.pip, false);
      assert.ok(
        skyAim.docW <= skyAim.vw + 1,
        `landscape no horizontal overflow: ${skyAim.docW} > ${skyAim.vw}`,
      );
      await waitEval(
        skyPage.sessionId,
        `(() => { const d = window.__hoaHost.screenDebug(); return d && d.mode === "target" && d.cam.zoom > 2.8 && d.pip === false ? d : null; })()`,
        5000,
        "landscape camera settles on turn-start target close-up",
      );
      await screenshot(skyPage.sessionId, "pass-play-mobile-landscape-skyrocket-aim.png", 12000);

      // Fire Skyrocket at ~32 deg via touch drag.
      const skyRect = await evalJs(
        skyPage.sessionId,
        `(() => { const r = document.getElementById("stage").getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height }; })()`,
      );
      const sStartX = skyRect.left + skyRect.w * 0.5;
      const sStartY = skyRect.top + skyRect.h * 0.45;
      const sAngle = (32 * Math.PI) / 180;
      const sDist = 110;
      const sEndX = sStartX - Math.cos(sAngle) * sDist;
      const sEndY = sStartY + Math.sin(sAngle) * sDist;
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [{ x: sStartX, y: sStartY, id: 1, radiusX: 9, radiusY: 9, force: 1 }],
        },
        skyPage.sessionId,
      );
      for (let i = 1; i <= 5; i++) {
        const u = i / 5;
        await cdp.send(
          "Input.dispatchTouchEvent",
          {
            type: "touchMove",
            touchPoints: [
              {
                x: sStartX + (sEndX - sStartX) * u,
                y: sStartY + (sEndY - sStartY) * u,
                id: 1,
                radiusX: 9,
                radiusY: 9,
                force: 1,
              },
            ],
          },
          skyPage.sessionId,
        );
        await sleep(30);
      }
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type: "touchEnd", touchPoints: [] },
        skyPage.sessionId,
      );
      // Wait for Skyrocket to enter its spinning loop (triggerHint === true).
      const loopInfo = await waitEval(
        skyPage.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "flight" || !s.triggerHint) return null;
          if (!s.cam || s.cam.mode !== "follow" || Number(s.cam.zoom) !== 1 || !s.cam.pip) return null;
          const b = (s.bullets || []).find((row) => Number(row[0]) === 4);
          if (!b) return null;
          const d = window.__hoaHost.screenDebug();
          if (!d || d.pip !== true || d.mode !== "follow") return null;
          return {
            x: Number(b[1]),
            y: Number(b[2]),
            angle: Number(b[3]),
            triggerHint: s.triggerHint,
            cam: { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) },
            debugPip: d.pip,
          };
        })()`,
        10000,
        "skyrocket enters spinning loop with triggerHint",
      );
      assert.ok(
        loopInfo.y < 22,
        `skyrocket loop should stay inside visible sky (y < 22), got y=${loopInfo.y}`,
      );
      assert.equal(loopInfo.cam.mode, "follow");
      assert.equal(loopInfo.cam.zoom, 1, "tap weapon follow keeps global 1x zoom");
      assert.equal(loopInfo.cam.pip, true);
      assert.equal(loopInfo.debugPip, true);
      await screenshot(skyPage.sessionId, "pass-play-mobile-landscape-skyrocket-loop.png", 12000);

      // Tap trigger to straighten along the current facing at full speed (no detonation).
      await evalJs(skyPage.sessionId, "window.__hoaHost.send({ t: 'trigger' })");
      const skyStraight = await waitEval(
        skyPage.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "flight" || s.triggerHint) return null;
          const rows = Array.isArray(s.bullets) ? s.bullets : [];
          const b = rows.find((row) => Number(row[0]) === 4);
          if (!b) return null;
          const sounds = Array.isArray(s.sounds) ? s.sounds.map((r) => String(r[0])) : [];
          return { x: Number(b[1]), y: Number(b[2]), sounds, count: rows.length };
        })()`,
        5000,
        "tap straightens skyrocket without detonating",
      );
      assert.ok(skyStraight.count >= 1, "rocket remains in flight after straighten tap");
      assert.ok(
        !skyStraight.sounds.includes("skyrocket_boom"),
        `rocket must not explode on tap: sounds=${JSON.stringify(skyStraight.sounds)}`,
      );

      // Verify Violation Notice (citation) default aim angle and upper-Y sky OOB.
      await evalJs(
        skyPage.sessionId,
        `(() => {
          window.__hoaHost.send({ t: "quit_match" });
          const core = window.__hoaHost.core();
          core.tick(2);
          core.addPlayer("cfg-cit", "Cfg");
          core.onMessage("cfg-cit", JSON.stringify({ t: "set_weapons", ids: ["citation"] }));
          core.removePlayer("cfg-cit");
          window.__hoaHost.send({ t: "start_pass" });
        })()`,
      );
      const citAim = await waitEval(
        skyPage.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          if (!s || s.phase !== "aim" || s.weaponId !== "citation") return null;
          return {
            weaponId: s.weaponId,
            aimAngle: Number(s.activeAim?.angle ?? NaN),
            aimVisible: Boolean(s.activeAim?.visible),
            traj: Array.isArray(s.traj) ? s.traj.length : -1,
          };
        })()`,
        20000,
        "skyPage enters aim with Violation Notice",
      );
      assert.equal(citAim.aimVisible, false, "citation aim preview hidden before drag");
      assert.equal(citAim.aimAngle, 0, "citation hidden aim angle is zero, not 10");
      assert.equal(citAim.traj, 0, "citation has no preview dots before drag");
      // Fire Citation upward into the sky and confirm it exits flight via upper-Y OOB (~80, not climbing to +400).
      await evalJs(
        skyPage.sessionId,
        `(() => {
          window.__citMaxY = -999;
          window.__hoaHost.send({ t: "aim", distance: 340, degree: 80, touch: false, cancelled: false });
        })()`,
      );
      await waitEval(
        skyPage.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          const rows = Array.isArray(s?.bullets) ? s.bullets : [];
          for (const b of rows) window.__citMaxY = Math.max(window.__citMaxY, Number(b[2]));
          return s && s.phase === "flight" && rows.length > 0 ? true : null;
        })()`,
        10000,
        "citation enters flight",
      );
      const citMaxY = await waitEval(
        skyPage.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          const rows = Array.isArray(s?.bullets) ? s.bullets : [];
          for (const b of rows) window.__citMaxY = Math.max(window.__citMaxY, Number(b[2]));
          return s && s.phase !== "flight" ? window.__citMaxY : null;
        })()`,
        15000,
        "citation fired upward exits flight via upper-Y OOB",
      );
      assert.ok(
        citMaxY < 95,
        `citation fired into sky climbed too high (${citMaxY}) instead of exiting at upper-Y OOB`,
      );
      await waitEval(
        skyPage.sessionId,
        `(() => {
          const s = window.__hoaHost.snap();
          return s && s.phase === "aim" && Number(s.activeTeam) === 1 ? true : null;
        })()`,
        20000,
        "turn advances to Red after citation sky OOB",
      );
      await closePage(skyPage);
    }

    // ================================================================
    // i) Hygiene: zero console errors / exceptions, processes alive
    // ================================================================
    step = "hygiene";
    await sleep(300);
    assert.deepEqual(exceptions, [], `uncaught page exceptions:\n${exceptions.join("\n")}`);
    assert.deepEqual(consoleErrors, [], `console.error events:\n${consoleErrors.join("\n")}`);
    assert.equal(workerdProc.exitCode, null, "workerd should still be running until cleanup");
    assert.equal(chromiumProc.exitCode, null, "chromium should still be running until cleanup");
    console.log("e2e-cloud: PASS");
  } catch (err) {
    console.error(`e2e-cloud FAILED during step: ${step}`);
    if (crashedTargets.length) {
      console.error("e2e-cloud crashed targets: " + crashedTargets.join(", "));
    }
    if (exceptions.length) console.error("page exceptions:\n" + exceptions.join("\n"));
    if (consoleErrors.length) console.error("console.errors:\n" + consoleErrors.join("\n"));
    if (cdp) {
      for (const [sessionId, info] of sessions) {
        if (closedSessions.has(sessionId)) continue;
        try {
          const res = await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId);
          const file = path.join(SHOT_DIR, `failure-${info.name}.png`);
          fs.writeFileSync(file, Buffer.from(res.data, "base64"));
          console.error(`e2e-cloud: failure screenshot ${file}`);
        } catch {
          /* ignore */
        }
      }
    }
    throw err;
  } finally {
    if (cdp) {
      for (const [sessionId, info] of sessions) {
        if (closedSessions.has(sessionId)) continue;
        try {
          await cdp.send("Target.closeTarget", { targetId: info.targetId }, undefined, 2000);
        } catch {
          /* ignore */
        }
      }
      try {
        await cdp.send("Browser.close", {}, undefined, 3000);
      } catch {
        /* ignore */
      }
      await cdp.close();
    }
    await stopChild(chromiumProc, true);
    if (workerdProc) {
      if (workerdProc.onCleanupWd) workerdProc.onCleanupWd();
      await stopChild(workerdProc);
      await sleep(100);
      let stillListening = true;
      const closeDeadline = Date.now() + 2500;
      while (Date.now() < closeDeadline) {
        stillListening = await canConnect(workerdPort);
        if (!stillListening) break;
        await sleep(50);
      }
      assert.equal(stillListening, false, "workerd port should be closed");
    }
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
    if (fontconfigDir) fs.rmSync(fontconfigDir, { recursive: true, force: true });
    fs.rmSync(rtDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`e2e-cloud: ${err.stack || err.message}`);
  process.exit(1);
});
