import { DPI, MAX_HEAD_WIDTH_MM } from "./types.ts";
import type {
  Direction,
  FitMode,
  LabelPreset,
  MonoMode,
  PrintOptions,
  RegMode,
  Rotation,
  Settings,
  Unit,
} from "./types.ts";

export const SETTINGS_KEY = "ukg.jadens-printer.settings.v1";

export const LABEL_PRESETS: readonly LabelPreset[] = [
  { id: "4x6", label: "4 × 6 in", unit: "in", width: "4", height: "6", gap: "0.08" },
  { id: "4x4", label: "4 × 4 in", unit: "in", width: "4", height: "4", gap: "0.08" },
  { id: "3x2", label: "3 × 2 in", unit: "in", width: "3", height: "2", gap: "0.08" },
  { id: "2x1", label: "2 × 1 in", unit: "in", width: "2", height: "1", gap: "0.08" },
  { id: "100x150", label: "100 × 150 mm", unit: "mm", width: "100", height: "150", gap: "2" },
  { id: "60x40", label: "60 × 40 mm", unit: "mm", width: "60", height: "40", gap: "2" },
];

export const defaults: Settings = {
  unit: "in",
  width: "4",
  height: "6",
  reg: "gap",
  gap: "0.08",
  speed: "4",
  density: "8",
  direction: "1",
  rotation: "0",
  fit: "contain",
  mono: "threshold",
  threshold: "160",
  offsetX: "0",
  offsetY: "0",
  copies: "1",
};

export const choices = {
  unit: ["in", "mm"],
  reg: ["gap", "bline", "continuous", "current"],
  speed: ["2", "3", "4", "5", "6"],
  direction: ["1", "0"],
  rotation: ["0", "90", "180", "270"],
  fit: ["contain", "cover", "stretch"],
  mono: ["threshold", "dither"],
} as const satisfies Record<string, readonly string[]>;

export const numericLimits = {
  width: [0.1, 1000],
  height: [0.1, 1000],
  gap: [0, 1000],
  density: [0, 15],
  threshold: [0, 255],
  offsetX: [0, 4096],
  offsetY: [0, 4096],
  copies: [1, 999],
} as const satisfies Record<string, readonly [number, number]>;

type ChoiceKey = keyof typeof choices;
type NumericKey = keyof typeof numericLimits;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error === null || error === undefined) return "Unknown error";
  try {
    return String(error);
  } catch {
    return "Unknown error";
  }
}

function isChoiceKey(key: keyof Settings): key is ChoiceKey {
  return key in choices;
}

function isNumericKey(key: keyof Settings): key is NumericKey {
  return key in numericLimits;
}

function parseNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function settingNumber(value: string, fallback: number): number {
  const parsed = parseNumber(value);
  return parsed === null ? fallback : parsed;
}

function formatNumber(value: number): string {
  return String(Number(value.toFixed(3)));
}

function canUseGlobalStorage(): boolean {
  try {
    return typeof globalThis.localStorage !== "undefined" && globalThis.localStorage !== null;
  } catch {
    return false;
  }
}

function getStorage(): Storage | null {
  if (!canUseGlobalStorage()) return null;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function normalizeReg(value: string): RegMode {
  switch (value) {
    case "gap":
    case "bline":
    case "continuous":
    case "current":
      return value;
    default:
      return "gap";
  }
}

function normalizeFit(value: string): FitMode {
  switch (value) {
    case "contain":
    case "cover":
    case "stretch":
      return value;
    default:
      return "contain";
  }
}

function normalizeMono(value: string): MonoMode {
  switch (value) {
    case "threshold":
    case "dither":
      return value;
    default:
      return "threshold";
  }
}

function normalizeRotation(value: number): Rotation {
  const rounded = Math.round(value);
  switch (rounded) {
    case 0:
    case 90:
    case 180:
    case 270:
      return rounded;
    default:
      return 0;
  }
}

export function normalizeOptions(settings: Settings): PrintOptions {
  const unit: Unit = settings.unit === "mm" ? "mm" : "in";
  const factor = unit === "in" ? 25.4 : 1;

  const rawWidth = settingNumber(settings.width, Number(defaults.width));
  const rawHeight = settingNumber(settings.height, Number(defaults.height));
  const rawGap = settingNumber(settings.gap, Number(defaults.gap));

  const widthMm = clamp(rawWidth * factor, 10, MAX_HEAD_WIDTH_MM);
  const heightMm = clamp(rawHeight * factor, 10, 300);
  const gapMm = clamp(rawGap * factor, 0, 25.4);

  const widthDots = Math.max(1, Math.round((widthMm / 25.4) * DPI));
  const heightDots = Math.max(1, Math.round((heightMm / 25.4) * DPI));

  const speed = clamp(Math.round(settingNumber(settings.speed, Number(defaults.speed))), 2, 6);
  const density = clamp(
    Math.round(settingNumber(settings.density, Number(defaults.density))),
    0,
    15,
  );
  const direction: Direction = settings.direction === "0" ? 0 : settings.direction === "1" ? 1 : 1;
  const rotation = normalizeRotation(settingNumber(settings.rotation, Number(defaults.rotation)));
  const threshold = clamp(
    Math.round(settingNumber(settings.threshold, Number(defaults.threshold))),
    0,
    255,
  );
  const offsetX = clamp(
    Math.round(settingNumber(settings.offsetX, Number(defaults.offsetX))),
    0,
    4096,
  );
  const offsetY = clamp(
    Math.round(settingNumber(settings.offsetY, Number(defaults.offsetY))),
    0,
    4096,
  );
  const copies = clamp(Math.round(settingNumber(settings.copies, Number(defaults.copies))), 1, 999);

  return {
    widthMm,
    heightMm,
    widthDots,
    heightDots,
    reg: normalizeReg(settings.reg),
    gapMm,
    speed,
    density,
    direction,
    rotation,
    fit: normalizeFit(settings.fit),
    mono: normalizeMono(settings.mono),
    threshold,
    offsetX,
    offsetY,
    copies,
  };
}

export function convertUnitSettings(settings: Settings, nextUnit: Unit): Settings {
  if (settings.unit === nextUnit) return { ...settings };
  const toMm = nextUnit === "mm";
  const convert = (value: string, fallback: string): string => {
    const parsed = settingNumber(value, Number(fallback));
    const converted = toMm ? parsed * 25.4 : parsed / 25.4;
    return formatNumber(converted);
  };

  return {
    ...settings,
    unit: nextUnit,
    width: convert(settings.width, defaults.width),
    height: convert(settings.height, defaults.height),
    gap: convert(settings.gap, defaults.gap),
  };
}

export function decodeSettings(raw: string): Settings {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Settings must be a JSON object");
  }

  const source = parsed as Record<string, unknown>;
  const result: Settings = { ...defaults };

  for (const key of Object.keys(defaults) as (keyof Settings)[]) {
    const value = source[key];
    if (typeof value !== "string") continue;

    if (isChoiceKey(key)) {
      const allowed: readonly string[] = choices[key];
      if (allowed.includes(value)) result[key] = value;
    } else if (isNumericKey(key)) {
      const numeric = parseNumber(value);
      if (numeric === null) continue;
      const [min, max] = numericLimits[key];
      if (numeric >= min && numeric <= max) result[key] = value.trim();
    }
  }

  return result;
}

export function encodeSettings(settings: Settings): string {
  return JSON.stringify(settings);
}

export function loadSettings(storage?: Pick<Storage, "getItem">): Settings {
  const target = storage ?? getStorage();
  if (!target) return { ...defaults };

  try {
    const raw = target.getItem(SETTINGS_KEY);
    if (raw === null || raw === undefined) return { ...defaults };
    return decodeSettings(raw);
  } catch {
    return { ...defaults };
  }
}

export function saveSettings(settings: Settings, storage?: Pick<Storage, "setItem">): void {
  const target = storage ?? getStorage();
  if (!target) return;

  try {
    target.setItem(SETTINGS_KEY, encodeSettings(settings));
  } catch {
    // Storage may be unavailable, full, or blocked; settings stay in memory.
  }
}
