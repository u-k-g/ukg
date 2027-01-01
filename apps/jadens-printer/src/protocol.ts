import {
  DPI,
  type Bitmap,
  type MonoMode,
  type PlacedBitmap,
  type PrintOptions,
  type RgbaImage,
} from "./types.ts";

export function mmToDots(mm: number): number {
  return Math.max(1, Math.round((mm / 25.4) * DPI));
}

export function inToMm(inches: number): number {
  return inches * 25.4;
}

export function mmToIn(mm: number): number {
  return mm / 25.4;
}

export function formatTsplNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  if (!Number.isFinite(normalized)) return String(normalized);
  const fixed = normalized.toFixed(2).replace(/\.?0+$/, "");
  return fixed === "-0" || fixed === "" ? "0" : fixed;
}

export function rgbaToGrayscale(image: RgbaImage): Uint8Array {
  const { width, height, data } = image;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const alpha = data[p + 3] / 255;
    const r = data[p] * alpha + 255 * (1 - alpha);
    const g = data[p + 1] * alpha + 255 * (1 - alpha);
    const b = data[p + 2] * alpha + 255 * (1 - alpha);
    const luma = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    out[i] = Math.max(0, Math.min(255, luma));
  }
  return out;
}

export function pack1bpp(ink: Uint8Array, width: number, height: number): Bitmap {
  const stride = Math.ceil(width / 8);
  const bytes = new Uint8Array(stride * height);
  bytes.fill(0xff);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * stride;
    const inkRow = y * width;
    for (let x = 0; x < width; x++) {
      if (ink[inkRow + x]) {
        bytes[rowOffset + (x >> 3)] &= ~(0x80 >> (x & 7));
      }
    }
  }
  return { width, height, stride, bytes };
}

export function unpack1bpp(bitmap: Bitmap): Uint8ClampedArray {
  const width = bitmap.stride * 8;
  const height = bitmap.height;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * bitmap.stride;
    for (let x = 0; x < width; x++) {
      const bit = (bitmap.bytes[rowOffset + (x >> 3)] >> (7 - (x & 7))) & 1;
      const o = (y * width + x) * 4;
      const value = bit === 1 ? 255 : 0;
      out[o] = value;
      out[o + 1] = value;
      out[o + 2] = value;
      out[o + 3] = 255;
    }
  }
  return out;
}

export function thresholdToBitmap(image: RgbaImage, threshold: number): Bitmap {
  const gray = rgbaToGrayscale(image);
  const ink = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    ink[i] = gray[i] < threshold ? 1 : 0;
  }
  return pack1bpp(ink, image.width, image.height);
}

export function ditherToBitmap(image: RgbaImage, threshold = 128): Bitmap {
  const { width, height, data } = image;
  const luma = new Float32Array(width * height);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
    const alpha = data[p + 3] / 255;
    const r = data[p] * alpha + 255 * (1 - alpha);
    const g = data[p + 1] * alpha + 255 * (1 - alpha);
    const b = data[p + 2] * alpha + 255 * (1 - alpha);
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const oldValue = luma[i];
      const newValue = oldValue < threshold ? 0 : 255;
      luma[i] = newValue;
      ink[i] = newValue === 0 ? 1 : 0;
      const error = oldValue - newValue;
      if (x + 1 < width) luma[i + 1] += error * (7 / 16);
      if (y + 1 < height) {
        if (x > 0) luma[i + width - 1] += error * (3 / 16);
        luma[i + width] += error * (5 / 16);
        if (x + 1 < width) luma[i + width + 1] += error * (1 / 16);
      }
    }
  }
  return pack1bpp(ink, width, height);
}

export function rgbaToBitmap(image: RgbaImage, mono: MonoMode, threshold: number): Bitmap {
  return mono === "dither" ? ditherToBitmap(image, threshold) : thresholdToBitmap(image, threshold);
}

export function buildTsplHeader(options: PrintOptions): string {
  const lines: string[] = [
    `SIZE ${formatTsplNumber(options.widthMm)} mm,${formatTsplNumber(options.heightMm)} mm`,
  ];
  switch (options.reg) {
    case "gap":
      lines.push(`GAP ${formatTsplNumber(options.gapMm)} mm,0 mm`);
      break;
    case "bline":
      lines.push(`BLINE ${formatTsplNumber(options.gapMm)} mm,0 mm`);
      break;
    case "continuous":
      lines.push("GAP 0 mm,0 mm");
      break;
    case "current":
      break;
  }
  lines.push(`SPEED ${formatTsplNumber(options.speed)}`);
  lines.push(`DENSITY ${formatTsplNumber(options.density)}`);
  lines.push(`DIRECTION ${options.direction},0`);
  lines.push("CLS");
  return `${lines.join("\r\n")}\r\n`;
}

function encodeAscii(text: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(text);
  const out = new Uint8Array(encoded.length);
  out.set(encoded);
  return out;
}

function concatBytes(parts: readonly Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function buildTsplJob(
  options: PrintOptions,
  bitmap: PlacedBitmap | null,
): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array<ArrayBuffer>[] = [encodeAscii(buildTsplHeader(options))];
  if (bitmap) {
    parts.push(encodeAscii(`BITMAP ${bitmap.x},${bitmap.y},${bitmap.stride},${bitmap.height},0,`));
    parts.push(bitmap.bytes);
    parts.push(encodeAscii("\r\n"));
  }
  parts.push(encodeAscii(`PRINT ${options.copies},1\r\n`));
  return concatBytes(parts);
}

export function formatTsplPreview(options: PrintOptions, bitmap: PlacedBitmap | null): string {
  let text = buildTsplHeader(options);
  if (bitmap) {
    text += `BITMAP ${bitmap.x},${bitmap.y},${bitmap.stride},${bitmap.height},0,<${bitmap.bytes.length} bytes of 1-bit bitmap data>\r\n`;
  }
  text += `PRINT ${options.copies},1\r\n`;
  return text;
}

export function buildTestPatternBitmap(widthDots: number, heightDots: number): Bitmap {
  const width = Math.max(1, Math.floor(widthDots));
  const height = Math.max(1, Math.floor(heightDots));
  const ink = new Uint8Array(width * height);

  const setPixel = (x: number, y: number): void => {
    if (x >= 0 && x < width && y >= 0 && y < height) ink[y * width + x] = 1;
  };

  const fillRect = (x: number, y: number, w: number, h: number): void => {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(width, Math.floor(x + w));
    const y1 = Math.min(height, Math.floor(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) ink[yy * width + xx] = 1;
    }
  };

  const drawLine = (x0: number, y0: number, x1: number, y1: number, thick = false): void => {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = Math.round(x0 + (x1 - x0) * t);
      const y = Math.round(y0 + (y1 - y0) * t);
      setPixel(x, y);
      if (thick) {
        setPixel(x + 1, y);
        setPixel(x, y + 1);
      }
    }
  };

  const inset = 8;
  const border = 2;
  fillRect(inset, inset, width - inset * 2, border);
  fillRect(inset, height - inset - border, width - inset * 2, border);
  fillRect(inset, inset, border, height - inset * 2);
  fillRect(width - inset - border, inset, border, height - inset * 2);

  const bracketInset = 14;
  const arm = Math.min(18, Math.floor(Math.min(width, height) / 6));
  const bt = 3;
  if (arm > bt) {
    // Top-left
    fillRect(bracketInset, bracketInset, arm, bt);
    fillRect(bracketInset, bracketInset, bt, arm);
    // Top-right
    fillRect(width - bracketInset - arm, bracketInset, arm, bt);
    fillRect(width - bracketInset - bt, bracketInset, bt, arm);
    // Bottom-left
    fillRect(bracketInset, height - bracketInset - bt, arm, bt);
    fillRect(bracketInset, height - bracketInset - arm, bt, arm);
    // Bottom-right
    fillRect(width - bracketInset - arm, height - bracketInset - bt, arm, bt);
    fillRect(width - bracketInset - bt, height - bracketInset - arm, bt, arm);
  }

  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  const crossSpan = Math.max(8, Math.floor(Math.min(width, height) * 0.12));
  fillRect(cx - crossSpan, cy - 1, crossSpan * 2, 2);
  fillRect(cx - 1, cy - crossSpan, 2, crossSpan * 2);

  const diagInset = inset + bt + 4;
  const diagPad = Math.min(diagInset, Math.floor(Math.min(width, height) / 4));
  const dx0 = diagPad;
  const dy0 = diagPad;
  const dx1 = width - 1 - diagPad;
  const dy1 = height - 1 - diagPad;
  if (dx1 > dx0 && dy1 > dy0) {
    const stations = [0.125, 0.25, 0.375, 0.625, 0.75, 0.875];
    for (const t of stations) {
      const ax = dx0 + (dx1 - dx0) * t;
      const ay = dy0 + (dy1 - dy0) * t;
      const bx = dx1 - (dx1 - dx0) * t;
      const by = ay;
      for (const [px, py, dirX, dirY] of [
        [ax, ay, 1, 1],
        [bx, by, -1, 1],
      ] as const) {
        const len = Math.hypot(dirX * (dx1 - dx0), dirY * (dy1 - dy0));
        const nx = (-dirY * (dy1 - dy0)) / len;
        const ny = (dirX * (dx1 - dx0)) / len;
        const tickHalf = 5;
        drawLine(
          px - nx * tickHalf,
          py - ny * tickHalf,
          px + nx * tickHalf,
          py + ny * tickHalf,
          true,
        );
      }
    }
  }

  const barMaxWidth = Math.max(0, width - 2 * (inset + border + 8));
  const barWidth = Math.min(barMaxWidth, Math.floor(width * 0.6));
  const barHeight = Math.min(24, Math.max(6, Math.floor(height * 0.08)));
  const barX = Math.floor((width - barWidth) / 2);
  const barY = height - inset - border - 6 - barHeight;
  if (barWidth >= 8 && barHeight >= 4 && barY >= inset + border + 2) {
    const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
    const densities = [1, 0.875, 0.75, 0.625, 0.5, 0.375, 0.25, 0.125];
    for (let segment = 0; segment < densities.length; segment++) {
      const sx0 = barX + Math.round((segment * barWidth) / densities.length);
      const sx1 = barX + Math.round(((segment + 1) * barWidth) / densities.length);
      const density = densities[segment];
      for (let y = barY; y < barY + barHeight; y++) {
        for (let x = sx0; x < sx1; x++) {
          const threshold = (bayer[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
          if (threshold < density) setPixel(x, y);
        }
      }
    }
  }

  return pack1bpp(ink, width, height);
}

export function buildTestPrintJob(options: PrintOptions): Uint8Array<ArrayBuffer> {
  const pattern = buildTestPatternBitmap(options.widthDots, options.heightDots);
  const bitmap: PlacedBitmap = { ...pattern, x: 0, y: 0 };
  return buildTsplJob({ ...options, copies: 1, offsetX: 0, offsetY: 0 }, bitmap);
}
