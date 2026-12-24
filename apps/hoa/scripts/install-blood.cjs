#!/usr/bin/env node
"use strict";

// Zero-dependency installer for the pinned Blood toolchain.
// Node 24 built-ins only so it runs before pnpm install in CI.
//
// Usage:
//   node install-blood.cjs [--version X.Y.Z] [--dest DIR] [--check] [--print-bin]
//
// Output convention (last stdout line):
//   BLOOD_BIN=<absolute path to blood executable>

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { Readable } = require("node:stream");
const { createWriteStream } = require("node:fs");
const { pipeline } = require("node:stream/promises");

const SCRIPT_DIR = __dirname;
const VERSION_FILE = path.join(SCRIPT_DIR, "blood-version.json");
const RELEASES_BASE_URL = "https://github.com/anomalyco/blood/releases/download";
const VERSION_RE = /^\d+\.\d+\.\d+$/;

function fail(message) {
  const err = new Error(message);
  err.userFacing = true;
  throw err;
}

function validateVersion(version, source) {
  if (typeof version !== "string" || !VERSION_RE.test(version)) {
    fail(
      `Invalid Blood version ${JSON.stringify(version)} from ${source}; expected X.Y.Z (for example 0.0.20)`,
    );
  }
  return version;
}

function readPinnedVersion() {
  let raw;
  try {
    raw = fs.readFileSync(VERSION_FILE, "utf8");
  } catch (err) {
    fail(`Cannot read ${VERSION_FILE}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    fail(`Cannot parse ${VERSION_FILE}: ${err.message}`);
  }
  return validateVersion(parsed && parsed.version, VERSION_FILE);
}

function parseArgs(argv) {
  const opts = {
    version: null,
    dest: null,
    check: false,
    printBin: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--version") {
      const value = argv[i + 1];
      if (!value) fail("--version requires a value");
      opts.version = value;
      i += 1;
    } else if (arg.startsWith("--version=")) {
      opts.version = arg.slice("--version=".length);
      if (!opts.version) fail("--version requires a value");
    } else if (arg === "--dest") {
      const value = argv[i + 1];
      if (!value) fail("--dest requires a directory");
      opts.dest = value;
      i += 1;
    } else if (arg.startsWith("--dest=")) {
      opts.dest = arg.slice("--dest=".length);
      if (!opts.dest) fail("--dest requires a directory");
    } else if (arg === "--check") {
      opts.check = true;
    } else if (arg === "--print-bin") {
      opts.printBin = true;
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      fail(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`Usage: node install-blood.cjs [options]

Options:
  --version X.Y.Z   Override the pinned version in blood-version.json
  --dest DIR        Install root (default: $HOME/.local/share/hoa-blood/<version>)
  --check           Verify the installed toolchain without downloading anything
  --print-bin       Print BLOOD_BIN=<path> as the last stdout line (always printed)
  --help            Show this help

Environment:
  HOA_BLOOD_DEST    Optional default install root overriding $HOME/.local/share/hoa-blood
`);
}

function resolveAssetPlatform(platform = process.platform, arch = process.arch) {
  if (platform === "linux" && arch === "x64") return "linux-x86_64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  if (platform === "darwin" && arch === "arm64") return "macos-arm64";
  fail(
    `Unsupported platform ${platform}/${arch}. Blood prebuilt archives exist for ` +
      "linux-x64, linux-arm64 and darwin-arm64.",
  );
}

function defaultDest(version) {
  const configured = process.env.HOA_BLOOD_DEST;
  if (configured && configured.trim()) {
    return path.resolve(configured, version);
  }
  return path.join(os.homedir(), ".local", "share", "hoa-blood", version);
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function hasBloodTree(dir) {
  return isFile(path.join(dir, "blood")) && isFile(path.join(dir, "std-store", "sysroot.k2"));
}

async function fetchWithStatus(url) {
  let res;
  try {
    res = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": "hoa-install-blood" },
    });
  } catch (err) {
    fail(`Download request failed for ${url}: ${err.message}`);
  }
  if (!res.ok) {
    fail(`Download failed: ${url} returned HTTP ${res.status} ${res.statusText}`);
  }
  return res;
}

async function downloadToFile(url, destPath) {
  const res = await fetchWithStatus(url);
  if (!res.body) fail(`Download failed: ${url} returned an empty response body`);
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(destPath));
  } catch (err) {
    fail(`Download failed while reading ${url}: ${err.message}`);
  }
}

async function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

function lookupChecksum(checksumText, assetName) {
  for (const rawLine of checksumText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-fA-F]{64})[ \t]+\*?(.+?)[ \t]*$/.exec(line);
    if (!match) continue;
    const digest = match[1].toLowerCase();
    const name = match[2].trim();
    if (name === assetName || path.posix.basename(name) === assetName) {
      return digest;
    }
  }
  return null;
}

function assertTarAvailable() {
  const check = spawnSync("tar", ["--version"], { encoding: "utf8" });
  if (check.error || check.status !== 0) {
    fail(
      "System `tar` is required to extract the Blood archive but was not found or failed to run",
    );
  }
}

function extractArchive(archivePath, extractDir) {
  fs.mkdirSync(extractDir, { recursive: true });
  const result = spawnSync("tar", ["-xzf", archivePath, "-C", extractDir], { encoding: "utf8" });
  if (result.error) {
    fail(`Failed to run tar: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim().split("\n").slice(-5).join("\n");
    fail(`tar extraction failed (exit ${result.status})${detail ? `:\n${detail}` : ""}`);
  }
}

function findExtractedRoot(extractDir) {
  if (hasBloodTree(extractDir)) return extractDir;
  const top = fs
    .readdirSync(extractDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(extractDir, entry.name));

  for (const dir of top) {
    if (hasBloodTree(dir)) return dir;
  }
  for (const dir of top) {
    let children = [];
    try {
      children = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(dir, entry.name));
    } catch {
      children = [];
    }
    for (const child of children) {
      if (hasBloodTree(child)) return child;
    }
  }
  fail(
    "Extracted Blood archive does not contain both `blood` and `std-store/sysroot.k2` " +
      "(checked archive root, single top-level directory and one nested directory)",
  );
}

function moveTreeIntoPlace(sourceRoot, dest) {
  const parent = path.dirname(dest);
  fs.mkdirSync(parent, { recursive: true });
  const unique = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const staging = path.join(parent, `.blood-staging-${unique}`);
  try {
    fs.cpSync(sourceRoot, staging, { recursive: true, verbatimSymlinks: true });
    fs.chmodSync(path.join(staging, "blood"), 0o755);
    if (!hasBloodTree(staging)) {
      fail(`Internal error: staged install at ${staging} is incomplete`);
    }

    let backup = null;
    if (fs.existsSync(dest)) {
      backup = path.join(parent, `.blood-old-${unique}`);
      fs.renameSync(dest, backup);
    }
    try {
      fs.renameSync(staging, dest);
    } catch (err) {
      if (backup && fs.existsSync(backup) && !fs.existsSync(dest)) {
        try {
          fs.renameSync(backup, dest);
        } catch {
          // Keep the original rename error; backup remains next to dest.
        }
      }
      throw err;
    }
    if (backup) {
      fs.rmSync(backup, { recursive: true, force: true });
    }
  } finally {
    if (fs.existsSync(staging)) {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  fs.chmodSync(path.join(dest, "blood"), 0o755);
}

function verifyInstallation(dest, expectedVersion) {
  const binPath = path.join(dest, "blood");
  if (!hasBloodTree(dest)) {
    fail(`Blood installation at ${dest} is missing blood or std-store/sysroot.k2`);
  }
  const result = spawnSync(binPath, ["--version"], {
    encoding: "utf8",
    timeout: 30000,
    cwd: dest,
  });
  if (result.error) {
    fail(`Failed to run ${binPath} --version: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    fail(`${binPath} --version exited with code ${result.status}${detail ? `: ${detail}` : ""}`);
  }
  const stdout = result.stdout || "";
  if (!stdout.includes(expectedVersion)) {
    fail(
      `Version check failed: expected ${binPath} --version to mention ${expectedVersion}, ` +
        `got ${JSON.stringify(stdout.trim())}`,
    );
  }
  return { binPath, stdout };
}

function printVerified(binPath, stdout) {
  process.stdout.write(stdout.endsWith("\n") ? stdout : `${stdout}\n`);
  console.log(`BLOOD_BIN=${binPath}`);
}

async function install(version, dest) {
  const assetPlatform = resolveAssetPlatform();
  const assetName = `blood-${version}-${assetPlatform}.tar.gz`;
  const baseUrl = `${RELEASES_BASE_URL}/v${version}`;
  const assetUrl = `${baseUrl}/${assetName}`;
  const checksumsUrl = `${baseUrl}/SHA256SUMS.txt`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-blood-install-"));

  try {
    const archivePath = path.join(tmpDir, assetName);
    const checksumsPath = path.join(tmpDir, "SHA256SUMS.txt");

    console.log(`Downloading ${assetName} from ${assetUrl}`);
    await downloadToFile(assetUrl, archivePath);
    console.log(`Downloading SHA256SUMS.txt from ${checksumsUrl}`);
    await downloadToFile(checksumsUrl, checksumsPath);

    const checksumText = fs.readFileSync(checksumsPath, "utf8");
    const expected = lookupChecksum(checksumText, assetName);
    if (!expected) {
      fail(`Refusing to install: no SHA-256 entry for ${assetName} in SHA256SUMS.txt`);
    }
    const actual = await sha256File(archivePath);
    if (actual !== expected) {
      fail(
        `Refusing to install: SHA-256 mismatch for ${assetName}\n` +
          `  expected ${expected}\n  actual   ${actual}`,
      );
    }
    console.log(`Verified SHA-256 ${actual} for ${assetName}`);

    assertTarAvailable();
    const extractDir = path.join(tmpDir, "extract");
    extractArchive(archivePath, extractDir);
    const sourceRoot = findExtractedRoot(extractDir);
    console.log(`Installing Blood ${version} into ${dest}`);
    moveTreeIntoPlace(sourceRoot, dest);

    const verified = verifyInstallation(dest, version);
    printVerified(verified.binPath, verified.stdout);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const version = opts.version ? validateVersion(opts.version, "--version") : readPinnedVersion();
  const dest = opts.dest ? path.resolve(opts.dest) : defaultDest(version);

  if (opts.check) {
    const verified = verifyInstallation(dest, version);
    console.log(`Checked Blood ${version} at ${dest}`);
    printVerified(verified.binPath, verified.stdout);
    return;
  }

  if (hasBloodTree(dest)) {
    try {
      const verified = verifyInstallation(dest, version);
      console.log(`Using cached Blood ${version} at ${dest}`);
      printVerified(verified.binPath, verified.stdout);
      return;
    } catch (err) {
      console.log(`Cached Blood at ${dest} failed verification (${err.message}); reinstalling`);
    }
  }

  await install(version, dest);
}

main().catch((err) => {
  console.error(`install-blood: ${err && err.message ? err.message : String(err)}`);
  process.exitCode = 1;
});
