export const DPI = 203;
export const MAX_HEAD_WIDTH_MM = 108;

export type Unit = "in" | "mm";
export type RegMode = "gap" | "bline" | "continuous" | "current";
export type FitMode = "contain" | "cover" | "stretch";
export type MonoMode = "threshold" | "dither";
export type Rotation = 0 | 90 | 180 | 270;
export type TransportKind = "bluetooth" | "usb";
export type FileKind = "pdf" | "image";
export type Direction = 0 | 1;

export type Bitmap = {
  stride: number;
  height: number;
  width: number;
  bytes: Uint8Array<ArrayBuffer>;
};

export type PlacedBitmap = Bitmap & {
  x: number;
  y: number;
};

export type RgbaImage = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

export type Settings = {
  unit: string;
  width: string;
  height: string;
  reg: string;
  gap: string;
  speed: string;
  density: string;
  direction: string;
  rotation: string;
  fit: string;
  mono: string;
  threshold: string;
  offsetX: string;
  offsetY: string;
  copies: string;
};

export type PrintOptions = {
  widthMm: number;
  heightMm: number;
  widthDots: number;
  heightDots: number;
  reg: RegMode;
  gapMm: number;
  speed: number;
  density: number;
  direction: Direction;
  rotation: Rotation;
  fit: FitMode;
  mono: MonoMode;
  threshold: number;
  offsetX: number;
  offsetY: number;
  copies: number;
};

export type PrintRecord = {
  id: string;
  sha256: string;
  name: string;
  kind: FileKind;
  size: number;
  pages: number[];
  copies: number;
  transport: TransportKind;
  printedAt: number;
  settings: {
    widthMm: number;
    heightMm: number;
    reg: RegMode;
  };
  thumbnail?: string;
};

export type DuplicateSummary = {
  sha256: string;
  count: number;
  latest: PrintRecord;
  records: PrintRecord[];
};

export type LabelPreset = {
  id: string;
  label: string;
  unit: Unit;
  width: string;
  height: string;
  gap: string;
};

export interface PrinterTransport {
  readonly kind: TransportKind;
  readonly label: string;
  readonly isOpen: boolean;
  write(bytes: Uint8Array, onProgress?: (sent: number, total: number) => void): Promise<void>;
  close(): Promise<void>;
}
