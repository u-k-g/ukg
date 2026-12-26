#!/usr/bin/env node
"use strict";

// Shared zero-dependency helper that locates the Blood compiler and derives the
// compiler/linker environment (BLOOD_BIN, BLOOD_CC, BLOOD_WASM_LD, PATH) used by
// install/bump/gate scripts. Node 24 built-ins only.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPT_DIR = __dirname;
const VERSION_FILE = path.join(SCRIPT_DIR, "blood-version.json");
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const WASM_LD_NAMES = [
  "wasm-ld",
  "wasm-ld-18",
  "wasm-ld-19",
  "wasm-ld-20",
  "wasm-ld-16",
  "wasm-ld-21",
];

function which(cmd, env = process.env) {
  if (!cmd) return null;
  const result = spawnSync("which", [cmd], { encoding: "utf8", env });
  if (!result.error && result.status === 0) {
    const line = (result.stdout || "")
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find(Boolean);
    if (line) return line;
  }
  // Fallback for environments without `which`.
  const pathValue = env.PATH || "";
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, cmd);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function readPinnedVersion(versionFile = VERSION_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(versionFile, "utf8");
  } catch (err) {
    throw new Error(`Cannot read ${versionFile}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Cannot parse ${versionFile}: ${err.message}`);
  }
  if (!parsed || typeof parsed.version !== "string" || !VERSION_RE.test(parsed.version)) {
    throw new Error(
      `Invalid version in ${versionFile}: ${JSON.stringify(parsed && parsed.version)}`,
    );
  }
  return parsed.version;
}

function parseBloodBinLine(stdout) {
  if (!stdout) return null;
  const lines = String(stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].startsWith("BLOOD_BIN=")) {
      const value = lines[i].slice("BLOOD_BIN=".length).trim();
      return value || null;
    }
  }
  return null;
}

function bloodMatchesVersion(binPath, version) {
  const probe = spawnSync(binPath, ["--version"], {
    encoding: "utf8",
    timeout: 15000,
  });
  if (probe.error || probe.status !== 0) return false;
  return `${probe.stdout || ""}${probe.stderr || ""}`.includes(version);
}

function defaultBloodDest(version, env = process.env) {
  const configured = env.HOA_BLOOD_DEST;
  if (configured && configured.trim()) {
    return path.join(path.resolve(configured), version);
  }
  return path.join(os.homedir(), ".local", "share", "hoa-blood", version);
}

// Locate the pinned Blood executable:
//   1. BLOOD_BIN env (or opts.bloodBin)
//   2. `blood` on PATH (e.g. Thorn dev shell) when its version matches the pin
//   3. pinned install at HOA_BLOOD_DEST/<version> or ~/.local/share/hoa-blood/<version>
//   4. ~/.blood/bin / ~/.blood/default when its version matches the pin
//   5. install the pinned version via install-blood.cjs
function locateBlood(opts = {}) {
  const env = opts.env || process.env;
  const explicit = opts.bloodBin || env.BLOOD_BIN;
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!isExecutableFile(resolved)) {
      throw new Error(`BLOOD_BIN is set to ${explicit} but it is not an executable file`);
    }
    return { bin: resolved, source: "BLOOD_BIN" };
  }

  const version = opts.version || readPinnedVersion();
  const onPath = which("blood", env);
  if (onPath && bloodMatchesVersion(onPath, version)) {
    return { bin: onPath, source: "PATH" };
  }

  const pinnedDest = opts.dest ? path.resolve(opts.dest) : defaultBloodDest(version, env);
  const pinnedBin = path.join(pinnedDest, "blood");
  if (isExecutableFile(pinnedBin) && bloodMatchesVersion(pinnedBin, version)) {
    return { bin: pinnedBin, source: "hoa-blood/<version>" };
  }

  const home = os.homedir();
  const defaults = [
    { candidate: path.join(home, ".blood", "bin", "blood"), source: "~/.blood/bin" },
    { candidate: path.join(home, ".blood", "default", "blood"), source: "~/.blood/default" },
  ];
  for (const entry of defaults) {
    if (isExecutableFile(entry.candidate) && bloodMatchesVersion(entry.candidate, version)) {
      return { bin: entry.candidate, source: entry.source };
    }
  }

  const installer = path.join(SCRIPT_DIR, "install-blood.cjs");
  if (!isFile(installer)) {
    throw new Error(
      `Blood ${version} not found (BLOOD_BIN, ${pinnedDest}, PATH, ~/.blood/bin, ~/.blood/default) and ${installer} is missing`,
    );
  }
  const installArgs = [installer, "--print-bin", "--version", version];
  if (opts.dest) installArgs.push("--dest", path.resolve(opts.dest));
  const result = spawnSync(process.execPath, installArgs, {
    encoding: "utf8",
    env,
    maxBuffer: 16 * 1024 * 1024,
  });
  const bin = parseBloodBinLine(result.stdout);
  if (result.error || result.status !== 0 || !bin || !isExecutableFile(bin)) {
    const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
    throw new Error(
      `Failed to install Blood via ${installer} (exit ${result.status}): ` +
        (output.split("\n").slice(-10).join("\n") ||
          (result.error && result.error.message) ||
          "no output"),
    );
  }
  return { bin, source: "install-blood.cjs" };
}

function nixStoreEntries() {
  try {
    return fs.readdirSync("/nix/store");
  } catch {
    return [];
  }
}

function storeBaseName(entry) {
  const match = /^[^-]+-(.+)$/.exec(entry);
  return match ? match[1] : null;
}

function compareVersions(a, b) {
  const pa = String(a).split(/[.+-]/);
  const pb = String(b).split(/[.+-]/);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const xa = pa[i] === undefined ? "0" : pa[i];
    const xb = pb[i] === undefined ? "0" : pb[i];
    const na = /^\d+$/.test(xa) ? Number(xa) : null;
    const nb = /^\d+$/.test(xb) ? Number(xb) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na - nb;
    } else if (xa !== xb) {
      return xa < xb ? -1 : 1;
    }
  }
  return 0;
}

function findNixClang() {
  const candidates = [];
  const expectedTarget =
    process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : null;
  for (const entry of nixStoreEntries()) {
    const base = storeBaseName(entry);
    const match = base && /^clang-(\d+\.\d+\.\d+)$/.exec(base);
    if (!match) continue;
    const bin = path.join("/nix/store", entry, "bin", "clang");
    if (isExecutableFile(bin)) candidates.push({ version: match[1], bin });
  }
  candidates.sort((a, b) => compareVersions(b.version, a.version));
  for (const candidate of candidates) {
    const probe = spawnSync(candidate.bin, ["--version"], { encoding: "utf8", timeout: 15000 });
    if (probe.error || probe.status !== 0) continue;
    if (expectedTarget) {
      const targetMatch = /^Target:\s*(\S+)/m.exec(probe.stdout || "");
      if (targetMatch && !targetMatch[1].startsWith(expectedTarget)) continue;
    }
    return candidate;
  }
  return null;
}

function findNixGlibc() {
  const entries = nixStoreEntries();
  const devCandidates = [];
  for (const entry of entries) {
    const base = storeBaseName(entry);
    const match = base && /^glibc-(.+)-dev$/.exec(base);
    if (!match) continue;
    const dir = path.join("/nix/store", entry);
    if (!isFile(path.join(dir, "include", "stdio.h"))) continue;
    devCandidates.push({ version: match[1], dir });
  }
  devCandidates.sort((a, b) => compareVersions(b.version, a.version));

  for (const dev of devCandidates) {
    for (const entry of entries) {
      const base = storeBaseName(entry);
      if (base !== `glibc-${dev.version}`) continue;
      const dir = path.join("/nix/store", entry);
      const libDir = path.join(dir, "lib");
      let ldName = null;
      try {
        ldName = fs.readdirSync(libDir).find((name) => /^ld-linux.*\.so\.\d+$/.test(name)) || null;
      } catch {
        ldName = null;
      }
      if (!ldName) continue;
      const required = ["crt1.o", "crti.o", "crtn.o", "libc.so", "libc.so.6"];
      if (!required.every((name) => fs.existsSync(path.join(libDir, name)))) continue;
      return {
        version: dev.version,
        glibcDir: dir,
        devDir: dev.dir,
        ldName,
        ldPath: path.join(libDir, ldName),
      };
    }
  }
  return null;
}

function findGccResourceDir(gccCoreDir, version) {
  const gccRoot = path.join(gccCoreDir, "lib", "gcc");
  let triples;
  try {
    triples = fs.readdirSync(gccRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return null;
  }
  for (const triple of triples) {
    const tripleDir = path.join(gccRoot, triple.name);
    let versionDirs;
    try {
      versionDirs = fs
        .readdirSync(tripleDir, { withFileTypes: true })
        .filter((e) => e.isDirectory());
    } catch {
      continue;
    }
    for (const versionDir of versionDirs) {
      const candidate = path.join(tripleDir, versionDir.name);
      if (isFile(path.join(candidate, "crtbeginS.o")) && isFile(path.join(candidate, "libgcc.a"))) {
        return { dir: candidate, triple: triple.name, gccVersion: versionDir.name || version };
      }
    }
  }
  return null;
}

function findNixGccToolchain() {
  const entries = nixStoreEntries();
  const coreCandidates = [];
  for (const entry of entries) {
    const base = storeBaseName(entry);
    const match = base && /^gcc-(\d+\.\d+\.\d+)$/.exec(base);
    if (!match) continue;
    const coreDir = path.join("/nix/store", entry);
    const resource = findGccResourceDir(coreDir, match[1]);
    if (!resource) continue;
    coreCandidates.push({ version: match[1], coreDir, resource });
  }
  coreCandidates.sort((a, b) => compareVersions(b.version, a.version));

  for (const core of coreCandidates) {
    let wrapperBinDir = null;
    for (const entry of entries) {
      const base = storeBaseName(entry);
      if (base !== `gcc-wrapper-${core.version}`) continue;
      const binDir = path.join("/nix/store", entry, "bin");
      if (isFile(path.join(binDir, "ld")) && isFile(path.join(binDir, "as"))) {
        wrapperBinDir = binDir;
        break;
      }
    }
    if (!wrapperBinDir) continue;

    let gccLibDir = null;
    for (const entry of entries) {
      const base = storeBaseName(entry);
      if (base !== `gcc-${core.version}-lib`) continue;
      const libDir = path.join("/nix/store", entry, "lib");
      if (isFile(path.join(libDir, "libgcc_s.so")) || isFile(path.join(libDir, "libgcc_s.so.1"))) {
        gccLibDir = libDir;
        break;
      }
    }
    if (!gccLibDir) continue;

    return {
      version: core.version,
      gccCoreDir: core.coreDir,
      gccDir: core.resource.dir,
      gccLibDir,
      wrapperBinDir,
    };
  }
  return null;
}

function findStoreClang() {
  return findNixClang();
}

function isNixOS(env = process.env) {
  if (process.platform !== "linux") return false;
  return (
    fs.existsSync("/etc/NIXOS") || Boolean(env.NIX_LD) || !fs.existsSync("/usr/include/stdio.h")
  );
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function resolveCacheDir(opts = {}) {
  const env = opts.env || process.env;
  const cacheDir =
    opts.cacheDir || env.HOA_BLOOD_CACHE || path.join(os.homedir(), ".cache", "hoa-blood");
  return path.resolve(cacheDir);
}

function writeWrapper(wrapperPath, content) {
  fs.mkdirSync(path.dirname(wrapperPath), { recursive: true });
  let current = null;
  try {
    current = fs.readFileSync(wrapperPath, "utf8");
  } catch {
    current = null;
  }
  if (current !== content) {
    const tmpPath = `${wrapperPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, content, { mode: 0o755 });
    fs.renameSync(tmpPath, wrapperPath);
  }
  fs.chmodSync(wrapperPath, 0o755);
}

function findXcrunClang() {
  const result = spawnSync("xcrun", ["-f", "clang"], { encoding: "utf8" });
  if (!result.error && result.status === 0) {
    const line = (result.stdout || "").trim().split(/\r?\n/)[0];
    if (line) return line;
  }
  return null;
}

function findSystemClang() {
  for (const candidate of ["/usr/bin/clang", "/usr/local/bin/clang"]) {
    if (isExecutableFile(candidate)) return candidate;
  }
  let entries = [];
  try {
    entries = fs.readdirSync("/usr/bin");
  } catch {
    return null;
  }
  const candidates = [];
  for (const name of entries) {
    const match = /^clang-(\d+(?:\.\d+)*)$/.exec(name);
    if (!match) continue;
    const bin = path.join("/usr/bin", name);
    if (isExecutableFile(bin)) candidates.push({ version: match[1], bin });
  }
  candidates.sort((a, b) => compareVersions(b.version, a.version));
  return candidates.length ? candidates[0].bin : null;
}

function prepareCC(opts = {}) {
  const env = opts.env || process.env;
  const explicit = opts.cc || env.BLOOD_CC;
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!isExecutableFile(resolved)) {
      throw new Error(`BLOOD_CC is set to ${explicit} but it is not an executable file`);
    }
    return {
      kind: "BLOOD_CC",
      clang: resolved,
      wrapperPath: resolved,
      pathAdditions: [],
    };
  }

  const cacheDir = resolveCacheDir(opts);
  const wrapperPath = path.join(cacheDir, "blood-cc.sh");

  if (process.platform === "linux" && isNixOS(env)) {
    const fromPath = which("clang", env);
    const nixClang = fromPath ? { version: "PATH", bin: fromPath } : findStoreClang();
    const clang = nixClang ? nixClang.bin : null;
    if (!clang) {
      throw new Error(
        "NixOS detected but no clang found on PATH or in /nix/store/*-clang-*/bin/clang",
      );
    }
    const glibc = findNixGlibc();
    if (!glibc) {
      throw new Error(
        "NixOS detected but could not find a glibc runtime+dev pair in /nix/store (need glibc-*-dev/include/stdio.h and glibc lib/crt1.o + ld-linux)",
      );
    }
    const gcc = findNixGccToolchain();
    if (!gcc) {
      throw new Error(
        "NixOS detected but could not find a complete gcc toolchain in /nix/store (gcc-*, gcc-wrapper-*, gcc-*-lib)",
      );
    }

    const content = `#!/bin/sh
# Generated by blood-env.cjs. Self-contained clang wrapper for NixOS x86_64/aarch64.
PATH=${shQuote(gcc.wrapperBinDir)}:"$PATH"
export PATH
exec ${shQuote(clang)} \\
  -isystem ${shQuote(path.join(glibc.devDir, "include"))} \\
  -B ${shQuote(path.join(glibc.glibcDir, "lib"))} -B ${shQuote(gcc.gccDir)} \\
  -L ${shQuote(path.join(glibc.glibcDir, "lib"))} -L ${shQuote(gcc.gccDir)} -L ${shQuote(gcc.gccLibDir)} \\
  -Wl,-dynamic-linker,${glibc.ldPath} \\
  "$@"
`;
    writeWrapper(wrapperPath, content);
    return {
      kind: "nixos",
      clang,
      wrapperPath,
      pathAdditions: [gcc.wrapperBinDir, path.dirname(clang)],
      glibc,
      gcc,
    };
  }

  let clang = which("clang", env);
  if (!clang && process.platform === "linux") {
    clang = findSystemClang();
  }
  if (!clang && process.platform === "darwin") {
    clang = findXcrunClang();
  }
  if (!clang) {
    throw new Error(
      "clang not found on PATH. Install clang (Linux: apt-get install clang lld; macOS: xcode-select --install).",
    );
  }
  const fallbackDirs =
    process.platform === "linux" ? [...new Set([path.dirname(clang), "/usr/bin"])] : [];
  const pathFallback = fallbackDirs
    .map(
      (dir) =>
        `case ":$PATH:" in\n  *:${shQuote(dir)}:*) ;;\n  *) PATH="\${PATH:+$PATH:}"${shQuote(dir)}; export PATH ;;\nesac`,
    )
    .join("\n");
  const content = `#!/bin/sh
# Generated by blood-env.cjs. Thin clang wrapper for ${process.platform}.
${pathFallback ? `${pathFallback}\n` : ""}exec ${shQuote(clang)} "$@"
`;
  writeWrapper(wrapperPath, content);
  return {
    kind: process.platform === "darwin" ? "darwin" : "system",
    clang,
    wrapperPath,
    pathAdditions: path.dirname(clang) === "/usr/bin" ? [] : [path.dirname(clang)],
  };
}

function findNixWasmLd() {
  const candidates = [];
  for (const entry of nixStoreEntries()) {
    const base = storeBaseName(entry);
    const match = base && /^lld-(\d+(?:\.\d+)*)$/.exec(base);
    if (!match) continue;
    const bin = path.join("/nix/store", entry, "bin", "wasm-ld");
    if (isExecutableFile(bin)) candidates.push({ version: match[1], bin });
  }
  candidates.sort((a, b) => compareVersions(b.version, a.version));
  return candidates.length ? candidates[0].bin : null;
}

function findUsrWasmLd() {
  let entries = [];
  try {
    entries = fs.readdirSync("/usr/bin");
  } catch {
    return null;
  }
  const candidates = entries
    .filter((name) => /^wasm-ld-\d+$/.test(name))
    .map((name) => path.join("/usr/bin", name))
    .filter(isExecutableFile)
    .sort();
  return candidates.length ? candidates[candidates.length - 1] : null;
}

function locateWasmLd(opts = {}) {
  const env = opts.env || process.env;
  const explicit = opts.wasmLd !== undefined ? opts.wasmLd : env.BLOOD_WASM_LD;
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!isExecutableFile(resolved)) {
      throw new Error(`BLOOD_WASM_LD is set to ${explicit} but it is not an executable file`);
    }
    return resolved;
  }
  for (const name of WASM_LD_NAMES) {
    const found = which(name, env);
    if (found) return found;
  }
  const fromUsr = findUsrWasmLd();
  if (fromUsr) return fromUsr;
  const fromNix = findNixWasmLd();
  if (fromNix) return fromNix;

  if (opts.attemptNixBuild !== false) {
    const nix = which("nix", env);
    if (nix) {
      const result = spawnSync(
        nix,
        [
          "build",
          "--no-link",
          "--print-out-paths",
          "--extra-experimental-features",
          "nix-command flakes",
          "nixpkgs#lld",
        ],
        { encoding: "utf8", env, timeout: 180000 },
      );
      if (!result.error && result.status === 0) {
        const outPath = (result.stdout || "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .pop();
        if (outPath) {
          const candidate = path.join(outPath, "bin", "wasm-ld");
          if (isExecutableFile(candidate)) return candidate;
        }
      }
    }
  }
  return null;
}

function deriveEnv(opts = {}) {
  const baseEnv = opts.env || process.env;
  const blood = opts.bloodBin
    ? { bin: path.resolve(opts.bloodBin), source: "option" }
    : locateBlood({ env: baseEnv, version: opts.version, dest: opts.dest });
  if (!isExecutableFile(blood.bin)) {
    throw new Error(`Blood binary is not executable: ${blood.bin}`);
  }

  const cc = prepareCC({ env: baseEnv, cacheDir: opts.cacheDir });
  const wasmLd = locateWasmLd({ env: baseEnv, wasmLd: opts.wasmLd });

  const pathAdditions = [];
  const pushUnique = (dir) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    if (!pathAdditions.includes(resolved)) pathAdditions.push(resolved);
  };
  for (const dir of cc.pathAdditions || []) pushUnique(dir);
  if (wasmLd) pushUnique(path.dirname(wasmLd));

  const PATH = [...pathAdditions, baseEnv.PATH || ""].filter(Boolean).join(path.delimiter);

  const env = {
    ...baseEnv,
    PATH,
    BLOOD_BIN: blood.bin,
    BLOOD_CC: cc.wrapperPath,
  };
  if (wasmLd) {
    env.BLOOD_WASM_LD = wasmLd;
  } else {
    delete env.BLOOD_WASM_LD;
  }

  return {
    env,
    bloodBin: blood.bin,
    bloodSource: blood.source,
    ccWrapper: cc.wrapperPath,
    clang: cc.clang,
    ccKind: cc.kind,
    wasmLd,
    pathAdditions,
    nixos: isNixOS(baseEnv),
    cacheDir: resolveCacheDir(opts),
  };
}

module.exports = {
  which,
  readPinnedVersion,
  parseBloodBinLine,
  locateBlood,
  locateWasmLd,
  prepareCC,
  deriveEnv,
  isNixOS,
  compareVersions,
};
