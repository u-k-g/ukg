#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

type HunkLine = { kind: " " | "+" | "-"; text: string };
type Hunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: HunkLine[];
};
type FilePatch = { oldPath: string; newPath: string; hunks: Hunk[] };

function patchPath(raw: string): string {
  const path = raw.split("\t")[0].trim();
  if (path === "/dev/null") return path;
  return path.replace(/^[ab]\//, "");
}

function parsePatch(text: string): FilePatch[] {
  const lines = text.split(/\r?\n/);
  const files: FilePatch[] = [];
  let current: FilePatch | null = null;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("--- ")) {
      if (i + 1 >= lines.length || !lines[i + 1].startsWith("+++ ")) {
        throw new Error(`line ${i + 1}: missing +++ header after --- header`);
      }
      current = {
        oldPath: patchPath(line.slice(4)),
        newPath: patchPath(lines[i + 1].slice(4)),
        hunks: [],
      };
      files.push(current);
      i += 2;
      continue;
    }

    if (line.startsWith("@@ ")) {
      if (!current) throw new Error(`line ${i + 1}: hunk without a file header`);
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!match) throw new Error(`line ${i + 1}: invalid hunk header: ${line}`);
      const hunk: Hunk = {
        oldStart: Number(match[1]),
        oldLines: match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]),
        newLines: match[4] === undefined ? 1 : Number(match[4]),
        lines: [],
      };
      i++;
      let oldRemain = hunk.oldLines;
      let newRemain = hunk.newLines;
      while (oldRemain > 0 || newRemain > 0) {
        if (i >= lines.length) throw new Error(`line ${i + 1}: unexpected end of patch in hunk`);
        const body = lines[i];
        if (body.startsWith("\\")) {
          i++;
          continue;
        }
        const kind = body[0];
        if (kind !== " " && kind !== "+" && kind !== "-") {
          throw new Error(`line ${i + 1}: invalid hunk line: ${JSON.stringify(body)}`);
        }
        if (kind !== "+") oldRemain--;
        if (kind !== "-") newRemain--;
        if (oldRemain < 0 || newRemain < 0) {
          throw new Error(`line ${i + 1}: hunk line counts do not match the hunk header`);
        }
        hunk.lines.push({ kind, text: body.slice(1) });
        i++;
      }
      while (i < lines.length && lines[i].startsWith("\\")) i++;
      current.hunks.push(hunk);
      continue;
    }
    i++;
  }

  return files;
}

function splitLines(text: string): { lines: string[]; trailingNewline: boolean } {
  if (text === "") return { lines: [], trailingNewline: false };
  const trailingNewline = text.endsWith("\n");
  const lines = text.split("\n");
  if (trailingNewline) lines.pop();
  return { lines, trailingNewline };
}

function applyFilePatch(file: FilePatch, root: string): void {
  const target = resolve(root, file.newPath === "/dev/null" ? file.oldPath : file.newPath);
  if (!target.startsWith(root + "/") && target !== root) {
    throw new Error(`refusing to write outside ${root}: ${target}`);
  }

  if (file.newPath === "/dev/null") {
    if (!existsSync(target)) throw new Error(`cannot delete missing file: ${file.newPath}`);
    unlinkSync(target);
    return;
  }

  const existed = existsSync(target);
  const original = existed ? readFileSync(target, "utf8") : "";
  if (file.oldPath !== "/dev/null" && !existed) {
    throw new Error(`missing file to patch: ${file.oldPath}`);
  }
  const { lines, trailingNewline } = splitLines(original);
  let offset = 0;

  for (const hunk of file.hunks) {
    const start = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1;
    const index = start + offset;
    if (index < 0 || index > lines.length) {
      throw new Error(`${file.newPath}: hunk starts outside file at line ${hunk.oldStart}`);
    }
    const replacement: string[] = [];
    let sourceIndex = index;

    for (const line of hunk.lines) {
      if (line.kind === " " || line.kind === "-") {
        const actual = lines[sourceIndex];
        if (actual === undefined || actual !== line.text) {
          const want = JSON.stringify(line.text);
          const got = actual === undefined ? "<end of file>" : JSON.stringify(actual);
          throw new Error(
            `${file.newPath}:${sourceIndex + 1}: hunk context mismatch, expected ${want} but found ${got}`,
          );
        }
        if (line.kind === " ") replacement.push(line.text);
        sourceIndex++;
      } else {
        replacement.push(line.text);
      }
    }

    const removed = sourceIndex - index;
    if (removed !== hunk.oldLines) {
      throw new Error(`${file.newPath}: hunk removed ${removed} lines, expected ${hunk.oldLines}`);
    }
    lines.splice(index, removed, ...replacement);
    offset += replacement.length - removed;
  }

  const output = lines.join("\n") + (lines.length > 0 && trailingNewline ? "\n" : "");
  if (!existed) mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, output, "utf8");
}

const patchArgument = process.argv[2];
if (!patchArgument) {
  console.error("usage: bun apply-patch.ts <patch> [root]");
  process.exit(2);
}

const patchFile = resolve(patchArgument);
const root = resolve(process.argv[3] ?? ".");
const files = parsePatch(readFileSync(patchFile, "utf8"));
if (files.length === 0) throw new Error(`no file changes in ${patchFile}`);

for (const file of files) applyFilePatch(file, root);
console.log(`applied ${files.length} file(s) from ${patchFile} to ${root}`);
