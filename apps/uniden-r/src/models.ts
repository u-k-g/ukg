import type { Schema } from "./schema.ts";
import r1 from "./schemas/r1.ts";
import r3 from "./schemas/r3.ts";
import r4 from "./schemas/r4.ts";
import r4nz from "./schemas/r4nz.ts";
import r4w from "./schemas/r4w.ts";
import r7 from "./schemas/r7.ts";
import r8 from "./schemas/r8.ts";
import r8nz from "./schemas/r8nz.ts";
import r8w from "./schemas/r8w.ts";
import unknown3 from "./schemas/unknown3.ts";

export interface ModelMeta {
  id: number;
  name: string;
  /** Download slug on uniden.info, empty for regional variants. */
  fwSlug: string;
  bt: boolean;
  wifi: boolean;
  oldGpsDbKey: number;
  /** Settings layout for the latest firmware. Older firmware is not supported. */
  schema?: Schema;
}

function model(
  id: number,
  name: string,
  fwSlug: string,
  bt: boolean,
  wifi: boolean,
  schema?: Schema,
): ModelMeta {
  return { id, name, fwSlug, bt, wifi, oldGpsDbKey: 0, schema };
}

// Model IDs from Uniden R Series Tool v2.27.
const MODELS: ModelMeta[] = [
  model(0x01, "R1", "R1", false, false, r1),
  model(0x03, "R3", "R3", false, false, r3),
  model(0x04, "R3 NZ", "", false, false, r3),
  model(0x05, "R3 NZ K", "", false, false, r3),
  model(0x07, "R7", "R7", false, false, r7),
  model(0x08, "R7 NZ", "", false, false, r7),
  model(0x09, "R7 IL", "", false, false, r7),
  model(0x0e, "R4", "R4", true, false, r4),
  model(0x0f, "R4 NZ", "", true, false, r4nz),
  model(0x10, "R4 IL", "", true, false, r4),
  model(0x11, "R4 EU", "", true, false, r4),
  model(0x12, "R8", "R8", true, false, r8),
  model(0x13, "R8 NZ", "", true, false, r8nz),
  model(0x14, "R8 IL", "", true, false, r8),
  model(0x15, "R8 EU", "", true, false, r8),
  model(0x18, "R4w", "R4W", true, true, r4w),
  model(0x1c, "R8w", "R8w", true, true, r8w),
  model(0x22, "Unknown1", "Unknown1", true, true),
  model(0x24, "Unknown3", "Unknown3", false, false, unknown3),
  model(0x26, "Unknown2", "Unknown2", true, true),
  model(0x40, "R3", "R3", false, false, r3),
  model(0x41, "R3 NZ K", "", false, false, r3),
  model(0xec, "DB EU", "", false, false),
  model(0xed, "DB IL", "", false, false),
  model(0xee, "DB US", "", false, false),
  model(0xef, "DB NZ", "", false, false),
];

export const SCHEMAS: Schema[] = [r1, r3, r4, r4nz, r4w, r7, r8, r8nz, r8w, unknown3];

export function getModelMeta(modelId: number): ModelMeta | undefined {
  return MODELS.find((m) => m.id === modelId);
}

export function getSchemaByName(name: string): Schema | undefined {
  return SCHEMAS.find((s) => s.name === name);
}

export type SchemaMatch =
  | { ok: true; schema: Schema }
  | { ok: false; reason: "unknown-model" }
  | { ok: false; reason: "old-firmware"; schema: Schema };

/** Settings layout for a detector, or why it has none. */
export function schemaForDevice(modelId: number, versionUi: number): SchemaMatch {
  const schema = getModelMeta(modelId)?.schema;
  if (!schema) return { ok: false, reason: "unknown-model" };
  if (versionUi < schema.version) return { ok: false, reason: "old-firmware", schema };
  return { ok: true, schema };
}
