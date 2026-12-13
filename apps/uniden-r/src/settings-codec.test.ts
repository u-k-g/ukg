// Round-trip checks for the settings codec: values written to an NV block
// must read back unchanged. Run with `node src/settings-codec.test.ts`.

import assert from "node:assert/strict";
import { SCHEMAS } from "./models.ts";
import { PRESETS, applyPreset } from "./presets.ts";
import type { Schema } from "./schema.ts";
import { decodeNvToSettings, encodeSettingsToNv } from "./settings-codec.ts";

// Deterministic PRNG so failures reproduce.
let seed = 0x1234567;
function rand(n: number): number {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return (seed >>> 8) % n;
}

function randomNv(schema: Schema): Uint8Array {
  return Uint8Array.from({ length: schema.nvLen }, () => rand(256));
}

function index(schema: Schema, name: string): number {
  const i = schema.settings.findIndex((s) => s.name === name);
  assert.ok(i >= 0, `${schema.name} has no setting "${name}"`);
  return i;
}

function diff(schema: Schema, want: number[], got: number[]): string[] {
  return schema.settings
    .map((s, i) => (want[i] === got[i] ? "" : `${s.name}: ${want[i]} -> ${got[i]}`))
    .filter(Boolean);
}

for (const schema of SCHEMAS) {
  const names = schema.settings.map((s) => s.name);
  assert.equal(new Set(names).size, names.length, `${schema.name} has duplicate setting names`);

  // Bytes read from a detector survive a read, write, read cycle.
  for (let t = 0; t < 300; t++) {
    const nv = randomNv(schema);
    const read = decodeNvToSettings(schema, nv);
    const again = decodeNvToSettings(schema, encodeSettingsToNv(schema, read, nv));
    assert.deepEqual(diff(schema, read, again), [], `${schema.name} read/write/read`);
  }
}

// Every preset writes and reads back on its schema, whatever Detection Mode
// the detector starts in (K block levels depend on it).
for (const preset of PRESETS) {
  for (const schema of SCHEMAS.filter((s) => s.name.startsWith(preset.schemaPrefix))) {
    for (const name of Object.keys(preset.values)) index(schema, name);
    for (let dm = 0; dm < 3; dm++) {
      const nv = randomNv(schema);
      const start = decodeNvToSettings(schema, nv);
      start[index(schema, "Detection Mode")] = dm;
      const { next } = applyPreset(schema, start, preset);
      const back = decodeNvToSettings(schema, encodeSettingsToNv(schema, next, nv));
      assert.deepEqual(diff(schema, next, back), [], `${preset.id} on ${schema.name}`);
    }
  }
}

// Every K block level writes and reads back on every model with known level
// tables, in every Detection Mode (Auto City included).
for (const schema of SCHEMAS.filter((s) => s.kLevelRaw)) {
  const dm = index(schema, "Detection Mode");
  const modes = schema.settings.filter((s) => s.kLevel);
  assert.ok(modes.length > 0, `${schema.name} has level tables but no K filter modes`);
  for (const mode of schema.settings[dm].options.values) {
    for (const setting of modes) {
      const i = schema.settings.indexOf(setting);
      for (const level of setting.options.values.filter((v) => v >= 8)) {
        const nv = randomNv(schema);
        const values = decodeNvToSettings(schema, nv);
        values[dm] = mode;
        values[i] = level;
        const back = decodeNvToSettings(schema, encodeSettingsToNv(schema, values, nv));
        assert.equal(back[i], level, `${schema.name} ${setting.name} level ${level} mode ${mode}`);
      }
    }
  }
}

// Raw strengths from band_block_get_raw_strength in Uniden R Series Tool v2.27:
// City uses the first table, every other Detection Mode the second.
function kBlock1Raw(name: string, mode: number, level: number): number {
  const schema = SCHEMAS.find((s) => s.name === name)!;
  const values = decodeNvToSettings(schema, new Uint8Array(schema.nvLen));
  values[index(schema, "Detection Mode")] = mode;
  values[index(schema, "K Block1 Filter Mode")] = level;
  const nv = encodeSettingsToNv(schema, values);
  const b = schema.settings[index(schema, "K Block1 Filter Mode")].fields[0].byte;
  assert.equal((nv[b] >> 4) & 0x07, 0, `${name} level stores mode 0`);
  return (nv[b - 1] >> 2) | ((nv[b] & 0x03) << 6);
}
assert.equal(kBlock1Raw("R4_v142", 0, 11), 0x6f); // City, Level 2.0
assert.equal(kBlock1Raw("R4_v142", 3, 11), 0x4a); // Auto City, Level 2.0
assert.equal(kBlock1Raw("R8_v144", 0, 8), 0x60); // City, Level 0.5
assert.equal(kBlock1Raw("R8W_v142", 1, 23), 0xff); // Highway, Level 8.0
assert.equal(kBlock1Raw("Unknown3_v100", 2, 12), 0x63); // Advanced, Level 2.5

// R7 encodings confirmed against Uniden R Series Tool v2.27.
{
  const r7 = SCHEMAS.find((s) => s.name === "R7_v151")!;
  const values = decodeNvToSettings(r7, new Uint8Array(r7.nvLen));
  values[index(r7, "Detection Mode")] = 2; // Advanced
  values[index(r7, "K Block1 Filter Mode")] = 12; // Level 2.5
  const nv = encodeSettingsToNv(r7, values);

  // Advanced clears byte 11 bit 6.
  assert.equal(nv[11] & 0x40, 0);
  // Level 2.5 in Advanced stores raw strength 0x63 in K block 1 (bytes 56..59).
  assert.equal((nv[59] >> 4) & 0x07, 0);
  assert.equal((nv[58] >> 2) | ((nv[59] & 0x03) << 6), 0x63);

  // The firmware leaves the City/Highway bit set while Advanced.
  nv[8] |= 0x08;
  assert.equal(decodeNvToSettings(r7, nv)[index(r7, "Detection Mode")], 2);
}

console.log("settings codec tests passed");
