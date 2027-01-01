import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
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

const LOADER_DTS = `export function createWorker(
  wasmModuleOrBytes: WebAssembly.Module | Promise<WebAssembly.Module> | ArrayBuffer | Uint8Array | Response,
  options?: Record<string, unknown>,
): {
  fetch(request: Request, env?: Record<string, unknown>, ctx?: unknown): Promise<Response>;
};
`;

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
  const gen = path.join(appRoot, "worker", "gen");
  mkdirSync(gen, { recursive: true });
  const loaderDest = path.join(gen, "blood-worker.min.js");
  rmSync(loaderDest, { force: true });
  cpSync(path.join(vendor, "js", "blood-worker.min.js"), loaderDest);
  chmodSync(loaderDest, 0o644);
  writeFileSync(path.join(gen, "blood-worker.min.d.ts"), LOADER_DTS);
}

function tsrsBinary(): string {
  const repoRoot = path.resolve(appRoot, "..", "..");
  const tsrsDir = realpathSync(path.join(repoRoot, "node_modules", "tsrs"));
  const req = createRequire(path.join(tsrsDir, "package.json"));
  const pkg = JSON.parse(readFileSync(path.join(tsrsDir, "package.json"), "utf8")) as {
    optionalDependencies?: Record<string, string>;
  };
  const wanted = pkg.optionalDependencies ?? {};
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const platformKey = Object.keys(wanted).find((key) =>
    key.startsWith(`@tsrs/${process.platform}-${arch}`),
  );
  if (!platformKey) {
    throw new Error(`No tsrs binary package for ${process.platform}-${arch}`);
  }
  try {
    const pkgDir = path.dirname(req.resolve(`${platformKey}/package.json`));
    return path.join(pkgDir, process.platform === "win32" ? "tsrs.exe" : "tsrs");
  } catch {
    return path.join(repoRoot, "node_modules", ".bin", "tsrs");
  }
}

export function tsrsArgs(args: string[]): void {
  run(tsrsBinary(), args, appRoot);
}

export function compileBridge(emit: boolean): void {
  run(
    tsrsBinary(),
    emit ? ["-p", "tsconfig.json"] : ["-p", "tsconfig.json", "--noEmit"],
    path.join(appRoot, "bridge"),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  prepare();
  console.log("prepared blood-web vendor tree");
}
