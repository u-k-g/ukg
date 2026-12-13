import { getR7Description } from "./r7-descriptions";
import rawDb from "./schemas.json";

export interface ModelMeta {
  id: number;
  name: string;
  fw_model_str: string;
  bt: boolean;
  wifi: boolean;
  old_gpsdb_key: number;
}

export interface NvFieldSpec {
  o: number;
  m: number;
  s: number;
  b?: number;
  rs?: number;
  v?: Record<string, number>;
}

export interface CompactMenu {
  i: number;
  t: number;
  a: number;
  n: string;
  d: number;
  p: number;
  mp?: number[];
  src?: string | string[];
  f: NvFieldSpec[];
}

export interface CompactSchema {
  nvLen: number;
  ver: number;
  kLevelModes: number[];
  bandBlock: Record<
    string,
    {
      raw_to_level_ranges: [number, number, number][];
      level_to_raw: number[];
    }
  >;
  hwRevBytes: number[];
  menus: CompactMenu[];
}

type OptPoolEntry = { v: number[]; s: string[] } | { r: [number, number, number, string] };

interface SchemaDb {
  models: Record<string, ModelMeta>;
  modelChains: Record<string, string[]>;
  opts: OptPoolEntry[];
  descs: string[];
  schemas: Record<string, CompactSchema>;
}

const db = rawDb as unknown as SchemaDb;

export const MENU_TABS = [
  { id: 0, label: "User Preference" },
  { id: 1, label: "Band Setting" },
  { id: 2, label: "GPS" },
  { id: 3, label: "Sound" },
  { id: 4, label: "Display" },
] as const;

export function getModelMeta(modelId: number): ModelMeta | undefined {
  const key = `0x${modelId.toString(16).padStart(2, "0")}`;
  return db.models[key];
}

export function listAllSchemas(): { name: string; schema: CompactSchema }[] {
  return Object.entries(db.schemas).map(([name, schema]) => ({ name, schema }));
}

export function selectSchemaForDevice(
  modelId: number,
  versionUi: number,
): { name: string; schema: CompactSchema } | null {
  const key = `0x${modelId.toString(16).padStart(2, "0")}`;
  const chain = db.modelChains[key];
  if (!chain || chain.length === 0) return null;
  let chosen = chain[0];
  for (const clsName of chain) {
    const sc = db.schemas[clsName];
    if (sc && sc.ver <= versionUi) {
      chosen = clsName;
    }
  }
  const schema = db.schemas[chosen];
  return schema ? { name: chosen, schema } : null;
}

export function getSchemaByName(name: string): CompactSchema | null {
  return db.schemas[name] ?? null;
}

export function getDescription(menu: CompactMenu, schemaName?: string): string {
  if (schemaName?.startsWith("R7_")) {
    const custom = getR7Description(menu.n);
    if (custom) return custom;
  }
  return db.descs[menu.d] ?? "";
}

export interface OptionList {
  values: number[];
  labels: string[];
}

const expandedPoolCache = new Map<number, OptionList>();

export function resolveOptPool(poolIdx: number): OptionList {
  const cached = expandedPoolCache.get(poolIdx);
  if (cached) return cached;
  const entry = db.opts[poolIdx];
  if (!entry) return { values: [], labels: [] };
  if ("r" in entry) {
    const [start, end, step, suffix] = entry.r;
    const values: number[] = [];
    const labels: string[] = [];
    for (let v = start; v <= end; v += step) {
      values.push(v);
      labels.push(`${(v / 1000).toFixed(3)}${suffix}`);
    }
    const res = { values, labels };
    expandedPoolCache.set(poolIdx, res);
    return res;
  }
  const res = { values: entry.v, labels: entry.s };
  expandedPoolCache.set(poolIdx, res);
  return res;
}

export function getActiveOptions(
  schema: CompactSchema,
  menu: CompactMenu,
  values: number[],
): OptionList {
  // Unit-dependent speed (a=1) or distance (a=2)
  if ((menu.a === 1 || menu.a === 2) && menu.mp && menu.mp.length > 0) {
    const unitMenu = schema.menus.find((m) => m.n === "Speed Unit" || m.n === "Unit");
    let isMetric = false;
    if (unitMenu) {
      const unitOpts = resolveOptPool(unitMenu.p);
      const valIdx = unitOpts.values.indexOf(values[unitMenu.i]);
      const label = valIdx >= 0 ? unitOpts.labels[valIdx].toLowerCase() : "";
      isMetric = label.includes("km");
    }
    if (menu.mp.length >= 2) {
      return resolveOptPool(isMetric ? menu.mp[1] : menu.mp[0]);
    }
    if (isMetric) {
      return resolveOptPool(menu.mp[0]);
    }
  }
  // K-block / Ka-block mode (a=3 or a=4)
  if ((menu.a === 3 || menu.a === 4) && menu.mp && menu.mp.length > 0) {
    const srcName = Array.isArray(menu.src) ? menu.src[0] : menu.src;
    if (srcName) {
      const srcMenu = schema.menus.find((m) => m.n === srcName);
      if (srcMenu) {
        const srcVal = values[srcMenu.i];
        if (menu.a === 3 && schema.kLevelModes.includes(srcVal)) {
          return resolveOptPool(menu.mp[0]);
        }
      }
    }
  }
  return resolveOptPool(menu.p);
}

export function createDefaultValues(schema: CompactSchema): number[] {
  return schema.menus.map((m) => {
    const opts = resolveOptPool(m.p);
    if (opts.values.length > 0) return opts.values[0];
    if (m.mp && m.mp.length > 0) {
      const mp0 = resolveOptPool(m.mp[0]);
      if (mp0.values.length > 0) return mp0.values[0];
    }
    return 0;
  });
}

function decodeMenuFromNv(menu: CompactMenu, nv: Uint8Array, fallback: number): number {
  if (menu.f.length === 0) return fallback;

  // Single-field fast path
  if (menu.f.length === 1) {
    const f = menu.f[0];
    if (f.o >= nv.length) return fallback;
    const raw = (nv[f.o] & f.m) >> f.s;
    if (f.v) {
      for (const [valStr, bits] of Object.entries(f.v)) {
        if (bits === raw) return Number(valStr);
      }
      return fallback;
    }
    if (f.b !== undefined) {
      return f.b + (raw << (f.rs ?? 0));
    }
    return raw;
  }

  // Multi-field (e.g. 9-bit / 12-bit frequencies or split fields)
  let base: number | undefined;
  let accum = 0;
  let matchedByValueMap = true;
  const rawParts: number[] = [];

  for (const f of menu.f) {
    const raw = f.o < nv.length ? (nv[f.o] & f.m) >> f.s : 0;
    rawParts.push(raw);
    if (f.b !== undefined) {
      base = f.b;
      accum |= raw << (f.rs ?? 0);
      matchedByValueMap = false;
    } else if (!f.v) {
      matchedByValueMap = false;
    }
  }

  if (base !== undefined) {
    return base + accum;
  }

  if (matchedByValueMap) {
    const first = menu.f[0].v!;
    for (const valStr of Object.keys(first)) {
      let ok = true;
      for (let k = 0; k < menu.f.length; k++) {
        if (menu.f[k].v?.[valStr] !== rawParts[k]) {
          ok = false;
          break;
        }
      }
      if (ok) return Number(valStr);
    }
  }

  return fallback;
}

export function decodeNvToSettings(schema: CompactSchema, nv: Uint8Array): number[] {
  const defaults = createDefaultValues(schema);
  return schema.menus.map((m, idx) => decodeMenuFromNv(m, nv, defaults[idx]));
}

export function encodeSettingsToNv(
  schema: CompactSchema,
  values: number[],
  origNv?: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(schema.nvLen);
  if (origNv) {
    out.set(origNv.subarray(0, Math.min(origNv.length, out.length)));
  }

  for (const menu of schema.menus) {
    const val = values[menu.i] ?? 0;
    const valStr = String(val);
    for (const f of menu.f) {
      if (f.o >= out.length) continue;
      let fieldBits: number;
      if (f.v && valStr in f.v) {
        fieldBits = f.v[valStr];
      } else if (f.b !== undefined) {
        fieldBits = ((val - f.b) >> (f.rs ?? 0)) & (f.m >> f.s);
      } else {
        fieldBits = val & (f.m >> f.s);
      }
      out[f.o] = (out[f.o] & ~f.m) | ((fieldBits << f.s) & f.m);
    }
  }
  return out;
}
