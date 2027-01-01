import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function run(command: string, args: string[], cwd = appRoot, env = process.env): void {
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(" ")} failed with exit ${result.status}`);
}

function bloodWebRoot(): string {
  let res = spawnSync("blood-web-root", [], { cwd: appRoot, encoding: "utf8" });
  if (res.status !== 0 || !res.stdout.trim()) {
    res = spawnSync("thorn", ["run", "--", "blood-web-root"], { cwd: appRoot, encoding: "utf8" });
  }
  if (res.status !== 0) {
    throw new Error(`blood-web-root failed: ${res.stderr || res.stdout || res.error}`);
  }
  return res.stdout.trim();
}

function makeWritable(dir: string): void {
  const stat = lstatSync(dir);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    try {
      chmodSync(dir, 0o755);
    } catch {}
    for (const entry of readdirSync(dir)) makeWritable(path.join(dir, entry));
  } else {
    try {
      chmodSync(dir, 0o644);
    } catch {}
  }
}

function removeTree(dir: string): void {
  if (!existsSync(dir)) return;
  try {
    makeWritable(dir);
  } catch {}
  rmSync(dir, { recursive: true, force: true });
}

export function prepare(): void {
  const root = bloodWebRoot();
  const vendor = path.join(appRoot, "vendor", "blood-web");
  const marker = path.join(vendor, ".root");
  const current = existsSync(marker) ? readFileSync(marker, "utf8").trim() : "";
  const valid = current === root && existsSync(path.join(vendor, "pkg", "web", "package.blood"));
  if (!valid) {
    removeTree(vendor);
    mkdirSync(path.dirname(vendor), { recursive: true });
    cpSync(root, vendor, { recursive: true });
    makeWritable(vendor);
    writeFileSync(marker, root + "\n");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  prepare();
  console.log("prepared blood-web vendor tree");
}
