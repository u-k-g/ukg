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
