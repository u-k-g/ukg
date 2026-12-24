"use strict";

// Full-stack cloud E2E for THE HOA (zero npm dependencies, raw CDP + workerd):
// - bundles the real Worker (worker/index.ts) with esbuild and asserts HoaRoom export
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
const { createRequire } = require("node:module");

const requireFromHere = createRequire(__filename);
let esbuild;
try {
  esbuild = requireFromHere("esbuild");
} catch {
  esbuild = createRequire(requireFromHere.resolve("vite"))("esbuild");
}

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
  const distReady = ["index.html", "play.html", "game-core.wasm", "layouts-bundle.json"].every(
    (f) => fs.existsSync(path.join(DIST, f)),
  );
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
    fs.existsSync(path.join(DIST, "layouts-bundle.json")),
    "missing dist/layouts-bundle.json; run build first",
  );

  const workerdBin = findWorkerdBinary();
  const chromiumCandidates = findChromiumCandidates();
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const rtDir = makeTempDir("workerd-");
  let profile = null;
  let fontconfigDir = null;
  fs.mkdirSync(path.join(rtDir, "workerd"), { recursive: true });
  const workerdDir = path.join(rtDir, "workerd");

  const workerBundle = path.join(workerdDir, "worker.mjs");
  await esbuild.build({
    entryPoints: [path.join(HOA_ROOT, "worker", "index.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    outfile: workerBundle,
    logLevel: "silent",
  });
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
    const wasmHead = await fetch(`${base}/game-core.wasm`);
    assert.equal(wasmHead.status, 200);
    assert.match(wasmHead.headers.get("content-type") || "", /application\/wasm/);
    if (wasmHead.body) {
      const buf = new Uint8Array(await wasmHead.arrayBuffer());
      assert.equal(buf[0], 0x00);
      assert.equal(buf[1], 0x61);
      assert.equal(buf[2], 0x73);
      assert.equal(buf[3], 0x6d);
    }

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
      networkResponses.push({
        sessionId,
        page: sessions.get(sessionId)?.name || "?",
        url: String(r.url || ""),
        status: Number(r.status || 0),
        mimeType: String(r.mimeType || ""),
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

    const waitNetworkResponse = async (needle, status, fromIndex, timeoutMs, label) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        for (let i = fromIndex; i < networkResponses.length; i++) {
          const r = networkResponses[i];
          if (r.url.includes(needle) && r.status === status) return r;
        }
        await sleep(50);
      }
      throw new Error(
        `timeout waiting for HTTP ${status} ${needle} (${label}); saw: ${JSON.stringify(
          networkResponses.slice(fromIndex).map((r) => [r.page, r.status, r.url]),
        )}`,
      );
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
    assert.equal(lobbyInfo.actionButtons.length, 0, "TV lobby has no buttons");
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
    assert.equal(lobbyInfo.layouts.teamA, "split-level");
    assert.equal(lobbyInfo.layouts.teamB, "mansion");
    assert.equal(lobbyInfo.layouts.central, "driveway-ramp");
    const wasmResp = await waitNetworkResponse(
      "/game-core.wasm",
      200,
      netStart,
      15000,
      "game-core.wasm fetched",
    );
    assert.match(wasmResp.mimeType, /wasm/, "wasm MIME type");
    await waitNetworkResponse(
      "/layouts-bundle.json",
      200,
      netStart,
      15000,
      "layouts bundle fetched",
    );
    const room = lobbyInfo.room;
    console.log(`e2e-cloud: big screen room=${room} wasm=${wasmResp.status} layouts ok`);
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
      `({ disabled: document.getElementById("start-match")?.disabled === true, label: document.querySelector(".team-btn.white .team-name")?.textContent?.trim(), red: document.querySelector(".team-btn.red .team-name")?.textContent?.trim(), text: document.body.textContent.replace(/\\s+/g, " ").trim() })`,
    );
    assert.equal(
      blockedStart.disabled,
      true,
      "Start disabled while a connected phone is unassigned",
    );
    assert.equal(blockedStart.label, "WHITE");
    assert.equal(blockedStart.red, "RED");
    assert.ok(!/stream/i.test(blockedStart.text), "no Stream text in controller lobby");
    assert.ok(!/Green|Purple/i.test(blockedStart.text), "no Green/Purple text in controller lobby");
    await clickSelector(phoneB.sessionId, ".team-btn.white", "phone B white team");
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
    const masterInfo = {
      b: await evalJs(phoneB.sessionId, "Boolean(document.getElementById('start-match'))"),
      c: await evalJs(phoneC.sessionId, "Boolean(document.getElementById('start-match'))"),
      bDisabled: await evalJs(
        phoneB.sessionId,
        'document.getElementById("start-match")?.disabled === true',
      ),
      cStart: await evalJs(phoneC.sessionId, 'Boolean(document.getElementById("start-match"))'),
    };
    assert.equal(masterInfo.b, true, "phone B should be master (first controller)");
    assert.equal(masterInfo.c, false, "phone C should not be master");
    assert.equal(masterInfo.bDisabled, false, "master Start enabled once both phones picked teams");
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
    const previewReqStart = networkResponses.length;
    const beforePreviewLayouts = await evalJs(
      screenA.sessionId,
      "window.__hoaHost.lobby().layouts",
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
    await waitNetworkResponse(
      `/layouts/${previewLayout.teamA}.json`,
      200,
      previewReqStart,
      15000,
      "screen fetched preview layout JSON",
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
        const c = document.getElementById("stage");
        const ctx = c.getContext("2d");
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let nonBlank = 0;
        const colors = new Set();
        for (let i = 0; i < d.length; i += 4 * 97) {
          if (d[i + 3] > 0 && (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245)) nonBlank++;
          colors.add((d[i] >> 4) + "," + (d[i + 1] >> 4) + "," + (d[i + 2] >> 4));
        }
        return { nonBlank, colors: colors.size };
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
        const c = document.getElementById("stage");
        const ctx = c.getContext("2d");
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let nonBlank = 0;
        const colors = new Set();
        for (let i = 0; i < d.length; i += 4 * 97) {
          if (d[i + 3] > 0 && (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245)) nonBlank++;
          colors.add((d[i] >> 4) + "," + (d[i + 1] >> 4) + "," + (d[i + 2] >> 4));
        }
        return { w: c.width, h: c.height, nonBlank, colors: colors.size, blood: document.body.classList.contains("blood-mode") };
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
    assert.equal(aimInfo.cam.mode, "global", "aim camera mode is global");
    assert.equal(aimInfo.cam.zoom, 1, "aim camera zoom is 1");
    assert.equal(aimInfo.cam.x, 0, "aim camera x centered");
    assert.equal(aimInfo.cam.y, -14, "aim camera y overview");
    assert.equal(aimInfo.cam.pip, true, "aim camera still renders PiP");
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
        const aim = s.activeAim;
        const traj = Array.isArray(s.traj) ? s.traj.length : 0;
        if (!aim || !aim.visible) return null;
        if (traj <= 0 && !(Number(aim.power) > 0.02)) return null;
        return { angle: Number(aim.angle), power: Number(aim.power), traj, phase: s.phase };
      })()`,
      15000,
      "big screen snapshot shows aim while phone drags",
    );
    console.log("e2e-cloud: activeAim during drag", JSON.stringify(aimAfterDrag));
    assert.ok(
      aimAfterDrag.angle > 25 && aimAfterDrag.angle < 50,
      `pull-back down-left should fire up-right (~35deg), got ${aimAfterDrag.angle}`,
    );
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
    await screenshot(screenA.sessionId, "live-web-aim.png", 15000);
    await screenshot(active.page.sessionId, "live-web-aim-phone-pull.png", 8000);

    // Release to fire the shot (touch:false) over the P2P aim channel.
    const aimReceivedBeforeRelease = hostStatsDuring.p2pAimReceived;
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
            bullets: rows.length,
            fx: (s.fx || []).length,
            sounds: (s.sounds || []).length,
            bx: b0 ? Number(b0[1]) : null,
            by: b0 ? Number(b0[2]) : null,
            bang: b0 ? Number(b0[3]) : null,
          };
        }
        return null;
      })()`,
      15000,
      "flight/bullets snapshot after phone release",
    );
    console.log("e2e-cloud: flight after P2P release", JSON.stringify(flightSnap));
    assert.ok(flightSnap.bullets > 0 || flightSnap.phase === "flight", "shot did not fire");
    if (Number.isFinite(flightSnap.bang)) {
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
        return { phase: s.phase, bx: b0 ? Number(b0[1]) : null, by: b0 ? Number(b0[2]) : null, bang: b0 ? Number(b0[3]) : null };
      })()`,
    );
    if (flightNext && Number.isFinite(flightNext.bx) && Number.isFinite(flightSnap.bx)) {
      assert.ok(
        flightNext.bx > flightSnap.bx + 0.3,
        `bullet did not travel right/up after release: ${JSON.stringify({ flightSnap, flightNext })}`,
      );
    }
    await waitEval(
      screenA.sessionId,
      `window.__hoaHost.linkStats().p2pAimReceived > ${aimReceivedBeforeRelease}`,
      15000,
      "host received release aim over P2P",
    );

    // ================================================================
    // f) Blood Mode live WASM game screenshot + no warm yellow pixels
    // ================================================================
    step = "blood mode live game";
    await sleep(120);
    const bloodFrame = await evalJs(
      screenA.sessionId,
      `(() => {
        const c = document.getElementById("stage");
        const ctx = c.getContext("2d");
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let warm = 0;
        let nonBlank = 0;
        let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
        const samples = [];
        const w = c.width;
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
        return {
          warm,
          nonBlank,
          warmBounds: warm ? { minX, minY, maxX, maxY } : null,
          warmSamples: samples,
          canvasSize: [w, c.height],
          blood: document.body.classList.contains("blood-mode"),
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
    // e3) Big screen local play works with a phone already connected
    // ================================================================
    {
      step = "phone master solo + trigger";
      const screenLocal = await openPage("screenLocal", 1920, 1080, false);
      await navigate(screenLocal.sessionId, `${base}/?room=LOCAL`);
      await waitEval(
        screenLocal.sessionId,
        `Boolean(window.__hoaHost && window.__hoaHost.core() && window.__hoaHost.lobby() && document.getElementById("qr-join"))`,
        15000,
        "local screen host initialized",
      );
      const phoneLocal = await openPage("phoneLocal", 844, 390, true);
      await navigate(phoneLocal.sessionId, `${base}/play?room=LOCAL`);
      await cdp.send("Page.bringToFront", {}, screenLocal.sessionId);
      await waitEval(
        phoneLocal.sessionId,
        `Boolean(window.__hoaController && document.querySelector(".team-btn.white") && document.querySelector(".team-btn.red"))`,
        15000,
        "local test phone lobby rendered",
      );
      await waitEval(
        phoneLocal.sessionId,
        `window.__hoaController.hostPresence() === "online"`,
        15000,
        "local test phone host online",
      );
      assert.equal(
        await evalJs(
          screenLocal.sessionId,
          `["btn-start","btn-solo","btn-play-here","btn-leave-here","blood-toggle","copy-invite"].filter((id) => document.getElementById(id)).length`,
        ),
        0,
        "passive TV has no lobby action buttons",
      );
      // Master phone picks only triples so the tap-trigger view is deterministic.
      await clickSelector(phoneLocal.sessionId, '[data-nav="weapons"]', "phone Weapons page");
      await waitEval(
        phoneLocal.sessionId,
        `Boolean(document.querySelector(".weapons-view"))`,
        15000,
        "weapons view",
      );
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const hostWeapons = await evalJs(screenLocal.sessionId, "window.__hoaHost.lobby().weapons");
        const extra = hostWeapons.filter((wid) => wid !== "triples");
        if (extra.length === 0) break;
        const wid = extra[0];
        await clickSelector(phoneLocal.sessionId, `[data-weapon="${wid}"]`, `weapon ${wid} off`);
        await waitEval(
          screenLocal.sessionId,
          `!window.__hoaHost.lobby().weapons.includes(${JSON.stringify(wid)})`,
          5000,
          `host lobby weapon ${wid} off`,
        );
        // Let the server lobby echo settle on the phone before the next toggle.
        await sleep(150);
      }
      await waitEval(
        screenLocal.sessionId,
        `JSON.stringify(window.__hoaHost.lobby().weapons) === JSON.stringify(["triples"])`,
        15000,
        "host lobby weapons only triples",
      );
      await clickSelector(phoneLocal.sessionId, ".weapons-view .back-btn", "phone weapons Back");
      await waitEval(
        phoneLocal.sessionId,
        `Boolean(document.querySelector(".lobby-view"))`,
        15000,
        "back in phone lobby",
      );
      await clickSelector(phoneLocal.sessionId, ".team-btn.white", "local test phone white team");
      await waitEval(
        screenLocal.sessionId,
        `(() => { const l = window.__hoaHost.lobby(); return l.players.some((p) => !p.ai && p.team === 0); })()`,
        15000,
        "local test phone joined White",
      );
      await clickSelector(phoneLocal.sessionId, "#start-solo", "master phone Solo");
      await waitEval(
        screenLocal.sessionId,
        `(() => {
        const l = window.__hoaHost.lobby();
        if (l.phase !== "playing") return false;
        const humans = l.players.filter((p) => !p.ai);
        const ai = l.players.filter((p) => p.ai);
        if (humans.length !== 1 || humans[0].team !== 0) return false;
        if (humans.some((p) => p.id === "local-screen")) return false;
        if (ai.length !== 1 || ai[0].team !== 1 || ai[0].name !== "AI Red") return false;
        return true;
      })()`,
        15000,
        "phone master solo has one human White + AI Red, no host player",
      );
      const soloAimSnap = await waitEval(
        screenLocal.sessionId,
        `(() => {
        const s = window.__hoaHost.snap();
        if (!s || s.phase !== "aim" || s.paused) return null;
        return { phase: s.phase, activeTeam: s.activeTeam, activePlayerName: s.activePlayerName, weaponId: s.weaponId, bodies: (s.bodies || []).length, chars: (s.chars || []).length, teams: (s.teams || []).length, room: s.room };
      })()`,
        20000,
        "phone solo aim phase",
      );
      assert.equal(soloAimSnap.activeTeam, 0);
      assert.notEqual(soloAimSnap.activePlayerName, "AI Red");
      assert.equal(soloAimSnap.weaponId, "triples");
      assert.ok(soloAimSnap.bodies > 100, "solo snapshot bodies");
      assert.equal(
        await evalJs(screenLocal.sessionId, "window.__hoaHost.bridge().canLocalControl()"),
        false,
        "passive TV cannot aim during phone solo",
      );
      // Install a snapshot capture hook on the host session for fx/sounds checks.
      await evalJs(
        screenLocal.sessionId,
        `(() => {
        const s = window.__hoaHost.session;
        if (!s.__e2eHooked) {
          const orig = s.opts.onMessage;
          window.__e2eSnaps = [];
          s.opts.onMessage = (m) => {
            if (m && m.t === "snapshot") {
              window.__e2eSnaps.push({ fx: m.fx || [], sounds: m.sounds || [], bullets: m.bullets || [], triggerHint: Boolean(m.triggerHint), phase: m.phase });
              if (window.__e2eSnaps.length > 200) window.__e2eSnaps.shift();
            }
            orig(m);
          };
          s.__e2eHooked = true;
        }
        return true;
      })()`,
      );
      await waitEval(
        phoneLocal.sessionId,
        `Boolean(document.getElementById("aim-pad"))`,
        15000,
        "solo phone aim pad visible",
      );
      const localOwnBefore = await evalJs(
        screenLocal.sessionId,
        `(() => {
        const s = window.__hoaHost.snap();
        const team = Number(s.activeTeam);
        const rows = (s.bodies || []).filter((b) => Array.isArray(b) && Number(b[10]) === team);
        return { team, ids: rows.map((b) => Number(b[0])), hp: Object.fromEntries(rows.map((b) => [String(Number(b[0])), Number(b[8])])) };
      })()`,
      );
      assert.ok(localOwnBefore.ids.length > 20, `own team blocks ${localOwnBefore.ids.length}`);
      const padRect = await evalJs(
        phoneLocal.sessionId,
        `(() => { const el = document.getElementById("aim-pad"); const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height }; })()`,
      );
      const startX = padRect.left + padRect.w * 0.42;
      const startY = padRect.top + padRect.h * 0.62;
      const angleRad = (35 * Math.PI) / 180;
      const dist = 220;
      const endX = startX - Math.cos(angleRad) * dist;
      const endY = startY + Math.sin(angleRad) * dist;
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [{ x: startX, y: startY, id: 1, radiusX: 8, radiusY: 8, force: 1 }],
        },
        phoneLocal.sessionId,
      );
      for (let i = 1; i <= 5; i++) {
        const u = i / 5;
        await cdp.send(
          "Input.dispatchTouchEvent",
          {
            type: "touchMove",
            touchPoints: [
              {
                x: startX + (endX - startX) * u,
                y: startY + (endY - startY) * u,
                id: 1,
                radiusX: 8,
                radiusY: 8,
                force: 1,
              },
            ],
          },
          phoneLocal.sessionId,
        );
        await sleep(55);
      }
      const localAim = await waitEval(
        screenLocal.sessionId,
        `(() => {
        const s = window.__hoaHost.snap();
        if (!s || s.phase !== "aim") return null;
        const a = s.activeAim;
        if (!a || !a.visible) return null;
        const traj = Array.isArray(s.traj) ? s.traj.length : 0;
        if (Number(a.power) <= 0.02 && traj <= 0) return null;
        return { angle: Number(a.angle), power: Number(a.power), traj };
      })()`,
        15000,
        "host snapshot shows aim during phone touch drag",
      );
      assert.ok(
        localAim.angle > 25 && localAim.angle < 50,
        `pull-back down-left fires up-right (~35deg), got ${localAim.angle}`,
      );
      await screenshot(screenLocal.sessionId, "live-web-local-solo-aim.png", 15000);
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type: "touchEnd", touchPoints: [] },
        phoneLocal.sessionId,
      );
      const mainFlight = await waitEval(
        screenLocal.sessionId,
        `(() => {
        const s = window.__hoaHost.snap();
        if (!s) return null;
        const rows = Array.isArray(s.bullets) ? s.bullets : [];
        if (s.phase === "flight" || rows.length > 0) {
          const b0 = rows[0];
          return { phase: s.phase, bullets: rows.length, kind: b0 ? Number(b0[0]) : null, bx: b0 ? Number(b0[1]) : null, by: b0 ? Number(b0[2]) : null, bang: b0 ? Number(b0[3]) : null };
        }
        return null;
      })()`,
        15000,
        "phone touch release fires tri_main",
      );
      assert.equal(mainFlight.kind, 5, "tri_main launched");
      const triggerReady = await waitEval(
        phoneLocal.sessionId,
        `Boolean(document.getElementById("trigger-pad") && document.querySelector(".trigger-view"))`,
        15000,
        "phone shows TAP trigger pad during tri_main flight",
      );
      assert.equal(triggerReady, true);
      const snapsBeforeTap = await evalJs(screenLocal.sessionId, "window.__e2eSnaps.length");
      const trigRect = await evalJs(
        phoneLocal.sessionId,
        `(() => { const el = document.getElementById("trigger-pad"); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      await screenshot(screenLocal.sessionId, "live-web-local-solo-trigger.png", 15000);
      await screenshot(phoneLocal.sessionId, "live-web-phone-trigger.png", 10000);
      // Confirm the tap window is still open immediately before the touch tap.
      await waitEval(
        screenLocal.sessionId,
        `(() => { const s = window.__hoaHost.snap(); return Boolean(s && s.triggerHint && s.tapPrompt); })()`,
        5000,
        "host snapshot triggerHint + tapPrompt",
      );
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [{ x: trigRect.x, y: trigRect.y, id: 1, radiusX: 8, radiusY: 8, force: 1 }],
        },
        phoneLocal.sessionId,
      );
      await sleep(40);
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type: "touchEnd", touchPoints: [] },
        phoneLocal.sessionId,
      );
      const splitSnap = await waitEval(
        screenLocal.sessionId,
        `(() => {
        const s = window.__hoaHost.snap();
        if (!s) return null;
        const rows = Array.isArray(s.bullets) ? s.bullets : [];
        const minis = rows.filter((b) => Number(b[0]) === 6);
        if (minis.length === 3 && s.triggerHint === false) {
          return { bullets: rows.map((b) => Number(b[0])), triggerHint: s.triggerHint, phase: s.phase };
        }
        return null;
      })()`,
        10000,
        "real phone touch tap splits tri_main into 3 minis and clears triggerHint",
      );
      assert.deepEqual(splitSnap.bullets, [6, 6, 6]);
      const captured = await evalJs(
        screenLocal.sessionId,
        `(() => {
        const logs = (window.__e2eSnaps || []).slice(${snapsBeforeTap});
        const sounds = new Set();
        let sawSplitFx = false;
        for (const row of logs) {
          for (const s of row.sounds) if (Array.isArray(s)) sounds.add(String(s[0]));
          for (const f of row.fx) if (Array.isArray(f) && Number(f[0]) === 2 && Number(f[3]) >= 2.5) sawSplitFx = true;
        }
        return { sounds: Array.from(sounds), sawSplitFx };
      })()`,
      );
      assert.ok(
        captured.sounds.includes("triples_split"),
        `missing triples_split sound after tap: ${JSON.stringify(captured.sounds)}`,
      );
      assert.equal(captured.sawSplitFx, true, "tap produced split fx row");
      await waitEval(
        phoneLocal.sessionId,
        `Boolean(document.getElementById("aim-pad") || document.getElementById("trigger-pad") || document.querySelector(".wait-view") || document.querySelector(".play-view"))`,
        10000,
        "phone remains responsive after trigger tap",
      );
      const localOwnAfter = await evalJs(
        screenLocal.sessionId,
        `(() => {
        const s = window.__hoaHost.snap();
        const rows = (s.bodies || []).filter((b) => Array.isArray(b));
        return { hp: Object.fromEntries(rows.map((b) => [String(Number(b[0])), Number(b[8])])), activeTeam: Number(s.activeTeam) };
      })()`,
      );
      const missingOwn = localOwnBefore.ids.filter((id) => !(String(id) in localOwnAfter.hp));
      assert.deepEqual(missingOwn, [], "own-team blocks survived solo shot");
      for (const id of localOwnBefore.ids) {
        assert.ok(
          localOwnAfter.hp[String(id)] >= localOwnBefore.hp[String(id)] - 0.002,
          `own block ${id} damaged`,
        );
      }
      await screenshot(screenLocal.sessionId, "live-web-local-solo-flight.png", 15000);
      console.log(
        "e2e-cloud: phone solo + touch tap trigger ok",
        JSON.stringify({ aim: localAim, flight: mainFlight, split: splitSnap, captured }),
      );
      await closePage(phoneLocal);
      await closePage(screenLocal);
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
        const c = document.getElementById("stage");
        const ctx = c.getContext("2d");
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let nonBlank = 0;
        for (let i = 0; i < d.length; i += 4 * 97) if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) nonBlank++;
        return nonBlank;
      })()`,
    );
    assert.ok(fixtureCanvas > 200, `fixture ingame canvas blank (${fixtureCanvas})`);
    const fixtureBloodWarm = await evalJs(
      fixtureScreen.sessionId,
      `(() => {
        const c = document.getElementById("stage");
        const ctx = c.getContext("2d");
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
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
        assert.equal(info.buttons, 0, `${label}: no TV controls`);
        assert.ok(!/stream|green|purple/i.test(info.text), `${label}: stale copy ${info.text}`);
      };
      const mobileCanvasStatsExpr = `(() => {
      const c = document.getElementById("stage");
      if (!c) return null;
      const ctx = c.getContext("2d");
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let nonBlank = 0;
      let hash = 0;
      const colors = new Set();
      for (let i = 0; i < d.length; i += 4 * 97) {
        if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) nonBlank++;
        colors.add((d[i] >> 4) + "," + (d[i + 1] >> 4) + "," + (d[i + 2] >> 4));
        hash = (hash * 31 + d[i] * 3 + d[i + 1] * 5 + d[i + 2] * 7) >>> 0;
      }
      return { w: c.width, h: c.height, nonBlank, colors: colors.size, hash };
    })()`;
      const mobileLobby = await evalJs(mobileScreen.sessionId, mobileBoardExpr);
      assertMobileBoard(mobileLobby, "mobile portrait lobby", 390);
      assert.equal(
        await evalJs(mobileScreen.sessionId, `document.body.classList.contains("in-game")`),
        false,
      );
      await screenshot(mobileScreen.sessionId, "live-mobile-screen-lobby.png");
      console.log("e2e-cloud: mobile portrait passive QR board", JSON.stringify(mobileLobby));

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

      // Restore portrait and play via master phone Solo vs AI.
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width: 390, height: 844, deviceScaleFactor: 1, mobile: true },
        mobileScreen.sessionId,
      );
      await waitEval(
        mobileScreen.sessionId,
        `window.innerWidth === 390 && window.innerHeight === 844`,
        5000,
        "mobile portrait metrics restored",
      );
      step = "mobile big screen local play";
      await clickSelector(phoneMobile.sessionId, ".team-btn.white", "mobile phone white");
      await waitEval(
        mobileScreen.sessionId,
        `window.__hoaHost.lobby().players.some((p) => !p.ai && p.team === 0)`,
        15000,
        "mobile phone joined White",
      );
      await clickSelector(phoneMobile.sessionId, "#start-solo", "mobile master Solo");
      await waitEval(
        mobileScreen.sessionId,
        `(() => { const s = window.__hoaHost.snap(); const l = window.__hoaHost.lobby(); return Boolean(s && l && l.phase === "playing" && (s.phase === "countdown" || s.phase === "aim") && !l.players.some((p) => p.id === "local-screen")); })()`,
        20000,
        "mobile solo match starts from phone with no host player",
      );
      const mobileAimSnap = await waitEval(
        mobileScreen.sessionId,
        `(() => {
        const s = window.__hoaHost.snap();
        if (!s || s.phase !== "aim") return null;
        return {
          phase: s.phase, activeTeam: s.activeTeam, activePlayerName: s.activePlayerName,
          bodies: Array.isArray(s.bodies) ? s.bodies.length : 0,
          chars: Array.isArray(s.chars) ? s.chars.length : 0,
          teams: Array.isArray(s.teams) ? s.teams.length : 0,
          room: s.room,
          cam: s.cam ? { mode: s.cam.mode, x: Number(s.cam.x), y: Number(s.cam.y), zoom: Number(s.cam.zoom), pip: Boolean(s.cam.pip) } : null,
          bodyTeams: Array.from(new Set((s.bodies || []).map((b) => (Array.isArray(b) && b.length >= 11 ? Number(b[10]) : NaN)))),
        };
      })()`,
        20000,
        "mobile solo snapshot aim phase",
      );
      await waitEval(
        mobileScreen.sessionId,
        `document.querySelector("#lobby-overlay").classList.contains("hidden") === true`,
        15000,
        "mobile lobby overlay hidden during match",
      );
      assert.equal(mobileAimSnap.room, mobileRoom);
      assert.ok(mobileAimSnap.bodies > 100, `mobile solo bodies ${mobileAimSnap.bodies}`);
      assert.equal(mobileAimSnap.teams, 2);
      assert.equal(mobileAimSnap.cam.mode, "global", "mobile aim camera global");
      assert.equal(mobileAimSnap.cam.zoom, 1, "mobile aim camera zoom 1");
      assert.equal(mobileAimSnap.cam.x, 0, "mobile aim camera x 0");
      assert.equal(mobileAimSnap.cam.y, -14, "mobile aim camera y -14");
      assert.ok(
        mobileAimSnap.bodyTeams.includes(0) &&
          mobileAimSnap.bodyTeams.includes(1) &&
          mobileAimSnap.bodyTeams.includes(-1),
      );
      assert.notEqual(mobileAimSnap.activePlayerName, "AI Red");
      await waitEval(
        mobileScreen.sessionId,
        `document.querySelector("#lobby-overlay").classList.contains("hidden") === true`,
        15000,
        "mobile lobby hidden",
      );
      const mobileCanvasA = await evalJs(mobileScreen.sessionId, mobileCanvasStatsExpr);
      assert.ok(
        mobileCanvasA && mobileCanvasA.nonBlank > 100,
        `mobile canvas blank: ${JSON.stringify(mobileCanvasA)}`,
      );
      assert.ok(
        mobileCanvasA.colors > 5,
        `mobile canvas lacks detail: ${JSON.stringify(mobileCanvasA)}`,
      );
      await screenshot(mobileScreen.sessionId, "live-mobile-screen-game.png");
      // Pause via real touch on big-screen pause pill, then resume via touch.
      await waitEval(
        mobileScreen.sessionId,
        `Boolean(document.getElementById("pause-btn") && !document.getElementById("pause-btn").classList.contains("hidden"))`,
        10000,
        "mobile pause pill visible",
      );
      const pauseRect = await evalJs(
        mobileScreen.sessionId,
        `(() => { const r = document.getElementById("pause-btn").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [
            { x: pauseRect.x, y: pauseRect.y, id: 1, radiusX: 8, radiusY: 8, force: 1 },
          ],
        },
        mobileScreen.sessionId,
      );
      await sleep(40);
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type: "touchEnd", touchPoints: [] },
        mobileScreen.sessionId,
      );
      await waitEval(
        mobileScreen.sessionId,
        `(() => { const s = window.__hoaHost.snap(); const o = document.getElementById("pause-overlay"); return Boolean(s && s.paused && o && !o.classList.contains("hidden") && s.bullets.length === 0); })()`,
        15000,
        "mobile touch pause freezes game and shows overlay",
      );
      const pauseCopy = await evalJs(
        mobileScreen.sessionId,
        `document.getElementById("pause-overlay").textContent.replace(/\\s+/g, " ").trim()`,
      );
      assert.ok(
        pauseCopy.length < 30 && /PAUSED/i.test(pauseCopy),
        `pause overlay copy too long: ${pauseCopy}`,
      );
      await screenshot(mobileScreen.sessionId, "live-mobile-screen-paused.png");
      const resumeRect = await evalJs(
        mobileScreen.sessionId,
        `(() => { const r = document.getElementById("pause-resume").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [
            { x: resumeRect.x, y: resumeRect.y, id: 1, radiusX: 8, radiusY: 8, force: 1 },
          ],
        },
        mobileScreen.sessionId,
      );
      await sleep(40);
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type: "touchEnd", touchPoints: [] },
        mobileScreen.sessionId,
      );
      await waitEval(
        mobileScreen.sessionId,
        `(() => { const s = window.__hoaHost.snap(); return Boolean(s && !s.paused && document.getElementById("pause-overlay").classList.contains("hidden")); })()`,
        15000,
        "mobile touch resume unpauses",
      );
      await waitEval(
        phoneMobile.sessionId,
        `Boolean(document.getElementById("aim-pad"))`,
        15000,
        "mobile phone aim pad visible",
      );
      const mobileAimBefore = await evalJs(
        mobileScreen.sessionId,
        `(() => { const s = window.__hoaHost.snap(); const a = s && s.activeAim; return a ? { visible: a.visible, angle: Number(a.angle), power: Number(a.power), traj: Array.isArray(s.traj) ? s.traj.length : 0 } : null; })()`,
      );
      const mPad = await evalJs(
        phoneMobile.sessionId,
        `(() => { const r = document.getElementById("aim-pad").getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height }; })()`,
      );
      const touchStartX = mPad.left + mPad.w * 0.55;
      const touchStartY = mPad.top + mPad.h * 0.55;
      const padAngle = (35 * Math.PI) / 180;
      const padDist = 120;
      const touchEndX = touchStartX - Math.cos(padAngle) * padDist;
      const touchEndY = touchStartY + Math.sin(padAngle) * padDist;
      await cdp.send(
        "Input.dispatchTouchEvent",
        {
          type: "touchStart",
          touchPoints: [
            { x: touchStartX, y: touchStartY, id: 1, radiusX: 10, radiusY: 10, force: 1 },
          ],
        },
        phoneMobile.sessionId,
      );
      for (let i = 1; i <= 5; i++) {
        const u = i / 5;
        await cdp.send(
          "Input.dispatchTouchEvent",
          {
            type: "touchMove",
            touchPoints: [
              {
                x: touchStartX + (touchEndX - touchStartX) * u,
                y: touchStartY + (touchEndY - touchStartY) * u,
                id: 1,
                radiusX: 10,
                radiusY: 10,
                force: 1,
              },
            ],
          },
          phoneMobile.sessionId,
        );
        await sleep(55);
      }
      const mobileAimAfter = await waitEval(
        mobileScreen.sessionId,
        `(() => {
        const s = window.__hoaHost.snap();
        if (!s || s.phase !== "aim") return null;
        const a = s.activeAim;
        const traj = Array.isArray(s.traj) ? s.traj.length : 0;
        if (!a || !a.visible) return null;
        if (traj <= 0 && !(Number(a.power) > 0.02)) return null;
        const before = ${JSON.stringify(mobileAimBefore)};
        const changed = !before || Number(a.angle) !== before.angle || Number(a.power) !== before.power;
        return changed ? { visible: a.visible, angle: Number(a.angle), power: Number(a.power), traj } : null;
      })()`,
        15000,
        "mobile touch drag moves aim",
      );
      assert.ok(
        mobileAimAfter.angle > 30 && mobileAimAfter.angle < 50,
        `mobile drag fires up-right (~40deg), got ${mobileAimAfter.angle}`,
      );
      await screenshot(mobileScreen.sessionId, "live-mobile-screen-aim-pull.png");
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type: "touchEnd", touchPoints: [] },
        phoneMobile.sessionId,
      );
      const mobileFlight = await waitEval(
        mobileScreen.sessionId,
        `(() => {
        const s = window.__hoaHost.snap();
        if (!s) return null;
        const rows = Array.isArray(s.bullets) ? s.bullets : [];
        if (s.phase === "flight" || rows.length > 0 || (s.fx || []).length > 0) return { phase: s.phase, bullets: rows.length, fx: (s.fx || []).length, sounds: (s.sounds || []).length };
        return null;
      })()`,
        20000,
        "mobile touch release fires",
      );
      assert.ok(
        mobileFlight.phase === "flight" || mobileFlight.bullets > 0 || mobileFlight.fx > 0,
        "mobile touch release fired",
      );
      await screenshot(mobileScreen.sessionId, "live-mobile-screen-flight.png");
      const mobileCanvasB = await evalJs(mobileScreen.sessionId, mobileCanvasStatsExpr);
      assert.notEqual(
        mobileCanvasA.hash,
        mobileCanvasB.hash,
        "mobile game canvas should change between frames",
      );
      // Blood Mode live on mobile TV via master config.
      await evalJs(
        phoneMobile.sessionId,
        `window.__hoaController.net.send({ t: "config", bloodMode: true })`,
      );
      await waitEval(
        mobileScreen.sessionId,
        `window.__hoaHost.lobby().bloodMode === true && document.body.classList.contains("blood-mode")`,
        15000,
        "mobile screen blood mode during game",
      );
      await sleep(250);
      const mobileBloodCanvas = await evalJs(mobileScreen.sessionId, mobileCanvasStatsExpr);
      assert.ok(
        mobileBloodCanvas && mobileBloodCanvas.nonBlank > 100,
        `mobile blood game canvas blank`,
      );
      await screenshot(mobileScreen.sessionId, "live-mobile-screen-blood-game.png");
      await closePage(phoneMobile);
      await closePage(mobileScreen);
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
