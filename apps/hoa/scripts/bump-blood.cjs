#!/usr/bin/env node
"use strict";

// Zero-dependency Blood toolchain bump helper for THE HOA.
// Node 24 built-ins only so it can run before pnpm install in CI.
//
// Usage:
//   node bump-blood.cjs (--version X.Y.Z | --latest) [--force] [--out FILE]
//
// Flow:
//   1. Resolve target version (explicit or GitHub releases/latest).
//   2. If already pinned and not --force: print "Already at <ver>" and exit 0.
//   3. Write target version to blood-version.json.
//   4. Install that exact version into an isolated temp directory using
//      install-blood.cjs (never touches ~/.blood or ~/.local/share/hoa-blood).
//   5. Derive BLOOD_BIN/BLOOD_CC/BLOOD_WASM_LD via blood-env.cjs and run either
//      <scriptDir>/run-blood-gate.cjs --root <hoaDir> when present, or a
//      built-in Blood physics+JSON smoke gate.
//   6. On failure restore blood-version.json and exit 1 with the log tail.
//   7. On success print a markdown summary to stdout (and --out file if given).

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPT_DIR = __dirname;
const VERSION_FILE = path.join(SCRIPT_DIR, "blood-version.json");
const INSTALLER = path.join(SCRIPT_DIR, "install-blood.cjs");
const GATE_SCRIPT = path.join(SCRIPT_DIR, "run-blood-gate.cjs");
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const RELEASES_PAGE = "https://github.com/anomalyco/blood/releases/tag";
const LATEST_API_URL = "https://api.github.com/repos/anomalyco/blood/releases/latest";

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function tail(text, lineCount = 80) {
  const lines = String(text || "")
    .replace(/\r\n/g, "\n")
    .trimEnd()
    .split("\n");
  return lines.slice(-lineCount).join("\n");
}

function validateVersion(version, source) {
  if (typeof version !== "string" || !VERSION_RE.test(version)) {
    throw new Error(
      `Invalid Blood version ${JSON.stringify(version)} from ${source}; expected X.Y.Z`,
    );
  }
  return version;
}

function parseArgs(argv) {
  const opts = { version: null, latest: false, force: false, out: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--version") {
      const value = argv[i + 1];
      if (!value) throw new Error("--version requires a value");
      opts.version = value;
      i += 1;
    } else if (arg.startsWith("--version=")) {
      opts.version = arg.slice("--version=".length);
      if (!opts.version) throw new Error("--version requires a value");
    } else if (arg === "--latest") {
      opts.latest = true;
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg === "--out") {
      const value = argv[i + 1];
      if (!value) throw new Error("--out requires a file path");
      opts.out = value;
      i += 1;
    } else if (arg.startsWith("--out=")) {
      opts.out = arg.slice("--out=".length);
      if (!opts.out) throw new Error("--out requires a file path");
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (opts.version && opts.latest) {
    throw new Error("Pass either --version X.Y.Z or --latest, not both");
  }
  if (!opts.version && !opts.latest && !opts.help) {
    throw new Error("One of --version X.Y.Z or --latest is required");
  }
  return opts;
}

function printHelp() {
  console.log(`Usage: node bump-blood.cjs (--version X.Y.Z | --latest) [--force] [--out FILE]

Options:
  --version X.Y.Z   Bump to an explicit Blood release version
  --latest          Resolve the target from GitHub releases/latest
  --force           Re-run install and verification even if already pinned
  --out FILE        Write the markdown summary to FILE as well as stdout
  --help            Show this help

Environment:
  GITHUB_TOKEN      Optional token sent to the GitHub API for --latest
`);
}

function readVersionFile() {
  let raw;
  try {
    raw = fs.readFileSync(VERSION_FILE, "utf8");
  } catch (err) {
    throw new Error(`Cannot read ${VERSION_FILE}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Cannot parse ${VERSION_FILE}: ${err.message}`);
  }
  return {
    raw,
    version: validateVersion(parsed && parsed.version, VERSION_FILE),
  };
}

async function fetchLatestRelease() {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "hoa-bump-blood",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  let res;
  try {
    res = await fetch(LATEST_API_URL, { headers, redirect: "follow" });
  } catch (err) {
    throw new Error(`GitHub API request failed: ${err.message}`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const detail = body ? `: ${body.slice(0, 300).replace(/\s+/g, " ")}` : "";
    throw new Error(`GitHub API returned HTTP ${res.status} ${res.statusText}${detail}`);
  }
  const data = await res.json();
  const tag = typeof data.tag_name === "string" ? data.tag_name : "";
  const version = validateVersion(tag.replace(/^v/, ""), "GitHub releases/latest tag_name");
  return {
    version,
    releaseUrl: typeof data.html_url === "string" ? data.html_url : `${RELEASES_PAGE}/v${version}`,
    publishedAt: typeof data.published_at === "string" ? data.published_at : null,
  };
}

function parseBloodBin(stdout) {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].startsWith("BLOOD_BIN=")) {
      const value = lines[i].slice("BLOOD_BIN=".length).trim();
      if (value) return value;
    }
  }
  return null;
}

function runCapture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  return {
    status: result.status,
    signal: result.signal,
    error: result.error || null,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    output,
    ok: !result.error && result.status === 0,
  };
}

function smokeBloodSource() {
  const lines = [
    "namespace smoke",
    "",
    "@derive(Copy, Eq, Show, std.Json)",
    "pub struct Vec2 {",
    "    pub x: f64 = 0.0",
    "    pub y: f64 = 0.0",
    "}",
    "",
    "@derive(Copy, Eq, Show, std.Json)",
    "pub struct Projectile {",
    "    pub pos: Vec2",
    "    pub vel: Vec2",
    "    pub active: bool = true",
    "}",
    "",
    "@derive(Eq, Show, std.Json)",
    "pub struct GameState {",
    "    pub time: f64 = 0.0",
    "    pub gravity: f64 = -10.0",
    "    pub ground_y: f64 = 0.0",
    "    pub shots: Vec<Projectile> = [],",
    "}",
    "",
    "pub fn GameState.spawn(mut g: GameState, x: f64, y: f64, vx: f64, vy: f64) {",
    "    g.shots.push(Projectile { pos: Vec2 { x, y }, vel: Vec2 { x: vx, y: vy } })",
    "}",
    "",
    "pub fn GameState.step(mut g: GameState, dt: f64) {",
    "    if dt <= 0.0 { return }",
    "    g.time += dt",
    "    for p in mut g.shots {",
    "        step_projectile(mut p, dt, g.gravity, g.ground_y)",
    "    }",
    "}",
    "",
    "fn step_projectile(mut p: Projectile, dt: f64, gravity: f64, ground_y: f64) {",
    "    if !p.active { return }",
    "    p.vel.y += gravity * dt",
    "    p.pos.x += p.vel.x * dt",
    "    p.pos.y += p.vel.y * dt",
    "    if p.pos.y < ground_y {",
    "        p.pos.y = ground_y",
    "        if p.vel.y < 0.0 { p.vel.y = 0.0 }",
    "    }",
    "}",
    "",
    "pub fn main() needs { std.sys.Stdio } fails { std.sys.IoError } {",
    "    let g = GameState {}",
    "    g.spawn(1.0, 5.0, 2.0, 0.0)",
    "    g.step(0.5)",
    '    std.sys.Stdio.write_out("blood-smoke: ${g.shots.len()} shot(s), y=${g.shots[0].pos.y}\\n")?',
    "}",
    "",
    "priv fn approx(a: f64, b: f64) -> bool {",
    "    (a - b).abs() < 1e-9",
    "}",
    "",
    'test "step integrates velocity and gravity" {',
    "    let g = GameState {}",
    "    g.spawn(0.0, 10.0, 2.0, 0.0)",
    "    g.step(0.5)",
    "    let p = g.shots[0]",
    "    assert approx(g.time, 0.5)",
    "    assert approx(p.vel.y, -5.0)",
    "    assert approx(p.pos.x, 1.0)",
    "    assert approx(p.pos.y, 7.5)",
    "}",
    "",
    'test "ground collision clamps position and zeroes downward velocity" {',
    "    let g = GameState {}",
    "    g.spawn(0.0, 1.0, 3.0, -4.0)",
    "    g.step(1.0)",
    "    let p = g.shots[0]",
    "    assert approx(p.pos.y, 0.0)",
    "    assert approx(p.vel.y, 0.0)",
    "    assert approx(p.pos.x, 3.0)",
    "    assert p.pos.y >= g.ground_y",
    "}",
    "",
    'test "zero dt leaves state unchanged" {',
    "    let g = GameState {}",
    "    g.spawn(0.0, 5.0, 1.0, 2.0)",
    "    g.step(0.0)",
    "    let p = g.shots[0]",
    "    assert g.time == 0.0 && approx(p.pos.y, 5.0) && approx(p.vel.y, 2.0)",
    "}",
    "",
    'test "no projectile ever penetrates the ground" {',
    "    let g = GameState {}",
    "    g.spawn(-5.0, 20.0, 4.0, 3.0)",
    "    g.spawn(5.0, 3.0, -1.0, -6.0)",
    "    g.spawn(0.0, 0.5, 0.0, 0.0)",
    "    let steps: u64 = 120",
    "    for _ in 0..steps {",
    "        g.step(1.0 / 60.0)",
    "        assert g.shots.len() == 3",
    "        for p in g.shots {",
    "            assert p.pos.y >= g.ground_y",
    "            if p.pos.y == g.ground_y { assert p.vel.y >= 0.0 }",
    "        }",
    "    }",
    "    assert g.time > 1.9 && g.time < 2.1",
    "}",
    "",
    'test "json derive roundtrip" {',
    "    let g = GameState {}",
    "    g.shots.push(Projectile { pos: Vec2 { x: 1.5, y: 2.5 }, vel: Vec2 { x: 3.0, y: 4.0 } })",
    "    let text = std.json.encode(g)",
    "    assert text.len() > 10",
    "    let back: GameState = std.json.decode(text)?",
    "    assert back.time == 0.0 && back.gravity == -10.0",
    "    assert back.shots.len() == 1",
    "    assert back.shots[0].pos.x == 1.5 && back.shots[0].vel.y == 4.0",
    "}",
    "",
  ];
  return lines.join("\n");
}

function runSmokeGate({ bloodBin, env, workDir }) {
  const smokeDir = path.join(workDir, "smoke");
  fs.mkdirSync(smokeDir, { recursive: true });
  fs.writeFileSync(
    path.join(smokeDir, "package.blood"),
    [
      "Package {",
      '    name: "blood-smoke"',
      '    version: "0.1.0"',
      '    entry: "smoke.main"',
      "}",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(smokeDir, "main.blood"), smokeBloodSource());

  const steps = [];
  let log = "";
  const runStep = (name, command, args, options = {}) => {
    const result = runCapture(command, args, { cwd: smokeDir, env, ...options });
    log += `\n$ ${command} ${args.join(" ")}\n${result.output}`;
    return result;
  };

  // 1. blood check
  {
    const result = runStep("blood check", bloodBin, ["check"]);
    steps.push({ name: "blood check", ok: result.ok });
    if (!result.ok) return { ok: false, steps, log, failedStep: "blood check" };
  }

  // 2. blood test
  {
    const result = runStep("blood test", bloodBin, ["test"]);
    const passed = result.ok && /failed=0/.test(result.output);
    steps.push({ name: "blood test", ok: passed });
    if (!passed) return { ok: false, steps, log, failedStep: "blood test" };
  }

  // 3. native build + execute
  {
    const binOut = path.join(workDir, "blood-smoke-bin");
    const build = runStep("blood build native", bloodBin, ["build", "smoke.main", "-o", binOut]);
    if (!build.ok) {
      steps.push({ name: "blood build (native)", ok: false });
      return { ok: false, steps, log, failedStep: "blood build (native)" };
    }
    const executed = runCapture(binOut, [], { env, cwd: workDir });
    log += `\n$ ${binOut}\n${executed.output}`;
    const ran = executed.ok && /blood-smoke: 1 shot\(s\)/.test(executed.stdout);
    steps.push({ name: "blood build (native) + run", ok: ran });
    if (!ran) return { ok: false, steps, log, failedStep: "native smoke binary run" };
  }

  // 4. wasm32 build (when a wasm linker is available)
  if (env.BLOOD_WASM_LD && isFile(env.BLOOD_WASM_LD)) {
    const wasmOut = path.join(workDir, "blood-smoke.wasm");
    const build = runStep("blood build wasm32", bloodBin, [
      "build",
      "smoke.main",
      "--target",
      "wasm32-unknown-unknown",
      "-o",
      wasmOut,
    ]);
    let wasmOk = false;
    if (build.ok) {
      try {
        const data = fs.readFileSync(wasmOut);
        wasmOk =
          data.length >= 8 &&
          data[0] === 0x00 &&
          data[1] === 0x61 &&
          data[2] === 0x73 &&
          data[3] === 0x6d;
      } catch {
        wasmOk = false;
      }
    }
    steps.push({ name: "blood build (wasm32-unknown-unknown)", ok: wasmOk });
    if (!wasmOk)
      return { ok: false, steps, log, failedStep: "blood build (wasm32-unknown-unknown)" };
  } else {
    steps.push({
      name: "blood build (wasm32-unknown-unknown)",
      ok: true,
      skipped: true,
      detail: "BLOOD_WASM_LD not found",
    });
  }

  return { ok: true, steps, log };
}

function buildSummary({
  oldVersion,
  newVersion,
  releaseUrl,
  publishedAt,
  gateMode,
  gateSteps,
  gateLog,
  forced,
}) {
  const lines = [];
  lines.push(`## Blood toolchain bump: v${oldVersion} -> v${newVersion}`);
  lines.push("");
  lines.push(`- Previous version: \`${oldVersion}\``);
  lines.push(`- New version: \`${newVersion}\``);
  lines.push(`- Release: ${releaseUrl}`);
  if (publishedAt) lines.push(`- Published: ${publishedAt}`);
  if (forced && oldVersion === newVersion) {
    lines.push("- Mode: forced re-verification of the already-pinned version");
  }
  lines.push("");
  lines.push("### Verification");
  lines.push("");
  if (gateMode === "run-blood-gate.cjs") {
    lines.push("- `node apps/hoa/scripts/run-blood-gate.cjs --root apps/hoa`: passed (exit 0)");
  } else {
    lines.push("- Built-in smoke gate (physics + JSON snippet): passed");
    for (const step of gateSteps || []) {
      const status = step.skipped ? `skipped (${step.detail})` : step.ok ? "passed" : "failed";
      lines.push(`  - \`${step.name}\`: ${status}`);
    }
  }
  lines.push("");
  lines.push("### Notes");
  lines.push("");
  lines.push(
    "- Compiler installed in an isolated temporary directory; global `~/.blood` untouched.",
  );
  lines.push(`- \`blood-version.json\` updated to \`${newVersion}\`.`);
  if (gateLog) {
    const summaryTail = tail(gateLog, 8).replace(/```/g, "``\\`");
    lines.push("");
    lines.push("<details><summary>Last gate output lines</summary>");
    lines.push("");
    lines.push("```text");
    lines.push(summaryTail);
    lines.push("```");
    lines.push("");
    lines.push("</details>");
  }
  lines.push("");
  return lines.join("\n");
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`bump-blood: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  if (opts.help) {
    printHelp();
    return;
  }

  let current;
  try {
    current = readVersionFile();
  } catch (err) {
    console.error(`bump-blood: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  let targetVersion;
  let releaseUrl;
  let publishedAt = null;
  try {
    if (opts.latest) {
      const release = await fetchLatestRelease();
      targetVersion = release.version;
      releaseUrl = release.releaseUrl;
      publishedAt = release.publishedAt;
    } else {
      targetVersion = validateVersion(opts.version, "--version");
      releaseUrl = `${RELEASES_PAGE}/v${targetVersion}`;
    }
  } catch (err) {
    console.error(`bump-blood: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  const oldVersion = current.version;
  if (targetVersion === oldVersion && !opts.force) {
    console.log(`Already at ${targetVersion}`);
    return;
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hoa-blood-bump-"));
  let restored = false;
  const restore = () => {
    if (restored) return;
    fs.writeFileSync(VERSION_FILE, current.raw);
    restored = true;
  };

  try {
    console.error(`Bumping Blood ${oldVersion} -> ${targetVersion}`);
    const formatted = JSON.stringify({ version: targetVersion }).replace('":"', '": "');
    fs.writeFileSync(VERSION_FILE, `${formatted}\n`);

    const bumpRoot = path.join(tempRoot, "blood-bump");
    const installDest = path.join(bumpRoot, targetVersion);
    const installResult = runCapture(
      process.execPath,
      [INSTALLER, "--version", targetVersion, "--dest", installDest, "--print-bin"],
      { env: process.env },
    );
    if (installResult.output) process.stderr.write(installResult.output);
    if (!installResult.ok) {
      throw new Error(
        `install-blood.cjs failed for ${targetVersion} (exit ${installResult.status})\n${tail(
          installResult.output,
        )}`,
      );
    }
    const newBin = parseBloodBin(installResult.stdout);
    if (!newBin || !isFile(newBin)) {
      throw new Error(`install-blood.cjs did not report a usable BLOOD_BIN for ${targetVersion}`);
    }

    const bloodEnv = require(path.join(SCRIPT_DIR, "blood-env.cjs"));
    const cacheDir = process.env.HOA_BLOOD_CACHE || path.join(tempRoot, "cache");
    const derived = bloodEnv.deriveEnv({
      env: process.env,
      bloodBin: newBin,
      cacheDir,
    });

    let gateMode;
    let gateSteps = null;
    let gateLog = "";
    const hoaDir = path.resolve(SCRIPT_DIR, "..");

    if (isFile(GATE_SCRIPT)) {
      gateMode = "run-blood-gate.cjs";
      console.error(`Running Blood gate: ${GATE_SCRIPT} --root ${hoaDir}`);
      const gate = runCapture(process.execPath, [GATE_SCRIPT, "--root", hoaDir], {
        env: derived.env,
      });
      gateLog = gate.output;
      if (gateLog) process.stderr.write(gateLog);
      if (!gate.ok) {
        throw new Error(
          `run-blood-gate.cjs failed for ${targetVersion} (exit ${gate.status})\n${tail(gateLog)}`,
        );
      }
    } else {
      gateMode = "built-in smoke gate";
      console.error(
        "run-blood-gate.cjs not found next to bump-blood.cjs; running built-in smoke gate",
      );
      const smoke = runSmokeGate({ bloodBin: newBin, env: derived.env, workDir: tempRoot });
      gateSteps = smoke.steps;
      gateLog = smoke.log;
      if (gateLog) process.stderr.write(gateLog);
      if (!smoke.ok) {
        throw new Error(
          `Built-in smoke gate failed for ${targetVersion} at step "${smoke.failedStep}"\n${tail(
            smoke.log,
          )}`,
        );
      }
    }

    const summary = buildSummary({
      oldVersion,
      newVersion: targetVersion,
      releaseUrl,
      publishedAt,
      gateMode,
      gateSteps,
      gateLog,
      forced: opts.force,
    });

    if (opts.out) {
      const outPath = path.resolve(opts.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, summary);
    }
    process.stdout.write(summary);
  } catch (err) {
    restore();
    console.error(`bump-blood: FAILED, restored blood-version.json to ${oldVersion}`);
    console.error(err && err.message ? err.message : String(err));
    process.exitCode = 1;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`bump-blood: ${err && err.message ? err.message : String(err)}`);
  process.exitCode = 1;
});
