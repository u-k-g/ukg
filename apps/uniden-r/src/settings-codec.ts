// Converts between setting values (one number per Schema.settings entry) and
// the detector's NV settings block.

import type { Field, Options, Schema, Setting } from "./schema.ts";

const DETECTION_MODE = "Detection Mode";
const LEVEL_MIN = 8;

function isMetric(schema: Schema, values: number[]): boolean {
  const i = schema.settings.findIndex((s) => s.name === "Speed Unit" || s.name === "Unit");
  if (i < 0) return false;
  const { values: vs, labels } = schema.settings[i].options;
  return (labels[vs.indexOf(values[i])] ?? "").toLowerCase().includes("km");
}

/** Options to show for a setting given the other current values. */
export function getActiveOptions(schema: Schema, setting: Setting, values: number[]): Options {
  if (setting.metricOptions && isMetric(schema, values)) return setting.metricOptions;
  return setting.options;
}

export function createDefaultValues(schema: Schema): number[] {
  return schema.settings.map((s) => s.options.values[0] ?? 0);
}

const mask = (f: Field) => ((1 << f.width) - 1) << f.shift;

function fieldBits(f: Field, val: number): number {
  return f.map?.[val] ?? val & ((1 << f.width) - 1);
}

function readField(f: Field, nv: Uint8Array): number {
  return f.byte < nv.length ? (nv[f.byte] & mask(f)) >> f.shift : 0;
}

function allValues(setting: Setting): number[] {
  const vs = [...setting.options.values, ...(setting.metricOptions?.values ?? [])];
  return [...new Set(vs)];
}

function decodeSetting(setting: Setting, nv: Uint8Array, fallback: number): number {
  const { fields } = setting;
  if (setting.offset !== undefined) {
    let accum = 0;
    let at = 0;
    for (const f of fields) {
      accum |= readField(f, nv) << at;
      at += f.width;
    }
    return setting.offset + accum;
  }
  if (fields.length === 1 && !fields[0].map) return readField(fields[0], nv);

  // Find the option whose encoding matches the stored bits. Mapped fields are
  // flags that must match. Raw fields can hold a stale value the firmware
  // ignores (Detection Mode keeps the City/Highway bit while Advanced), so
  // they only break ties.
  const raw = fields.map((f) => readField(f, nv));
  let flagsOnly: number | undefined;
  for (const val of allValues(setting)) {
    let flagsMatch = true;
    let allMatch = true;
    fields.forEach((f, k) => {
      if (fieldBits(f, val) === raw[k]) return;
      allMatch = false;
      if (f.map) flagsMatch = false;
    });
    if (allMatch) return val;
    if (flagsMatch && flagsOnly === undefined) flagsOnly = val;
  }
  return flagsOnly ?? fallback;
}

function kLevelTable(schema: Schema, values: number[]): number[] {
  const [city, other] = schema.kLevelRaw!;
  const dm = schema.settings.findIndex((s) => s.name === DETECTION_MODE);
  return dm >= 0 && values[dm] !== 0 ? other : city;
}

// A K block is 4 bytes ending at the mode byte. Its raw strength is bits
// 18..25 of the little-endian word: byte o-1 bits 2..7, byte o bits 0..1.
function readKRaw(nv: Uint8Array, modeByte: number): number {
  return (nv[modeByte - 1] >> 2) | ((nv[modeByte] & 0x03) << 6);
}

function writeKRaw(nv: Uint8Array, modeByte: number, raw: number): void {
  nv[modeByte - 1] = (nv[modeByte - 1] & 0x03) | ((raw & 0x3f) << 2);
  nv[modeByte] = (nv[modeByte] & ~0x03) | ((raw >> 6) & 0x03);
}

export function decodeNvToSettings(schema: Schema, nv: Uint8Array): number[] {
  const defaults = createDefaultValues(schema);
  const values = schema.settings.map((s, i) => decodeSetting(s, nv, defaults[i]));
  if (!schema.kLevelRaw) return values;
  schema.settings.forEach((s, i) => {
    if (!s.kLevel || readField(s.fields[0], nv) !== 0) return;
    const raw = readKRaw(nv, s.fields[0].byte);
    const table = kLevelTable(schema, values);
    const idx = table.findIndex((t) => raw <= t);
    values[i] = LEVEL_MIN + (idx < 0 ? table.length - 1 : idx);
  });
  return values;
}

export function encodeSettingsToNv(
  schema: Schema,
  values: number[],
  origNv?: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(schema.nvLen);
  if (origNv) out.set(origNv.subarray(0, Math.min(origNv.length, out.length)));

  schema.settings.forEach((s, i) => {
    const val = values[i] ?? 0;
    let at = 0;
    for (const f of s.fields) {
      if (f.byte >= out.length) continue;
      const v = s.offset !== undefined ? (val - s.offset) >> at : val;
      const b = s.offset !== undefined ? v & ((1 << f.width) - 1) : fieldBits(f, v);
      out[f.byte] = (out[f.byte] & ~mask(f)) | ((b << f.shift) & mask(f));
      at += f.width;
    }
    if (s.kLevel && schema.kLevelRaw && val >= LEVEL_MIN) {
      const raw = kLevelTable(schema, values)[val - LEVEL_MIN];
      if (raw !== undefined) writeKRaw(out, s.fields[0].byte, raw);
    }
  });
  return out;
}
