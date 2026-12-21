import { rgbaToBitmap } from "./protocol.ts";
import type { Bitmap, FitMode, PlacedBitmap, PrintOptions, RgbaImage, Rotation } from "./types.ts";

export type PlacementRect = {
  rotatedW: number;
  rotatedH: number;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
};

export function computePlacement(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  fit: FitMode,
  rotation: Rotation,
): PlacementRect {
  const clockwise = rotation === 90 || rotation === 270;
  const rotatedW = clockwise ? srcH : srcW;
  const rotatedH = clockwise ? srcW : srcH;
  if (fit === "stretch") {
    return { rotatedW, rotatedH, drawX: 0, drawY: 0, drawW: dstW, drawH: dstH };
  }
  if (rotatedW <= 0 || rotatedH <= 0 || dstW <= 0 || dstH <= 0) {
    return { rotatedW, rotatedH, drawX: 0, drawY: 0, drawW: 0, drawH: 0 };
  }
  const scale =
    fit === "cover"
      ? Math.max(dstW / rotatedW, dstH / rotatedH)
      : Math.min(dstW / rotatedW, dstH / rotatedH);
  const drawW = rotatedW * scale;
  const drawH = rotatedH * scale;
  return {
    rotatedW,
    rotatedH,
    drawX: (dstW - drawW) / 2,
    drawY: (dstH - drawH) / 2,
    drawW,
    drawH,
  };
}

export function rotateRgba(image: RgbaImage, rotation: Rotation): RgbaImage {
  const { width: sw, height: sh, data } = image;
  if (rotation === 0) {
    return { width: sw, height: sh, data: new Uint8ClampedArray(data) };
  }
  const rotated = rotation === 90 || rotation === 270;
  const dw = rotated ? sh : sw;
  const dh = rotated ? sw : sh;
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let dx: number;
      let dy: number;
      if (rotation === 90) {
        dx = sh - 1 - y;
        dy = x;
      } else if (rotation === 180) {
        dx = sw - 1 - x;
        dy = sh - 1 - y;
      } else {
        dx = y;
        dy = sw - 1 - x;
      }
      const si = (y * sw + x) * 4;
      const di = (dy * dw + dx) * 4;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
      out[di + 3] = data[si + 3];
    }
  }
  return { width: dw, height: dh, data: out };
}

function clampInt(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function compositeOverWhite(r: number, g: number, b: number, a: number): [number, number, number] {
  const alpha = a / 255;
  return [
    r * alpha + 255 * (1 - alpha),
    g * alpha + 255 * (1 - alpha),
    b * alpha + 255 * (1 - alpha),
  ];
}

export function fitRgbaToTarget(
  image: RgbaImage,
  targetW: number,
  targetH: number,
  fit: FitMode,
  rotation: Rotation,
): RgbaImage {
  const width = Math.max(0, targetW);
  const height = Math.max(0, targetH);
  const out = new Uint8ClampedArray(width * height * 4);
  out.fill(255);
  if (width === 0 || height === 0) {
    return { width, height, data: out };
  }

  const rotated = rotateRgba(image, rotation);
  const placement = computePlacement(image.width, image.height, width, height, fit, rotation);
  const { drawX, drawY, drawW, drawH } = placement;
  const sw = rotated.width;
  const sh = rotated.height;
  const src = rotated.data;
  if (drawW <= 0 || drawH <= 0 || sw <= 0 || sh <= 0) {
    return { width, height, data: out };
  }

  const isIdentityScale =
    drawW === sw && drawH === sh && Number.isInteger(drawX) && Number.isInteger(drawY);
  if (isIdentityScale) {
    const sxStart = Math.max(0, -drawX);
    const sxEnd = Math.min(sw, width - drawX);
    const syStart = Math.max(0, -drawY);
    const syEnd = Math.min(sh, height - drawY);
    for (let sy = syStart; sy < syEnd; sy++) {
      const dy = sy + drawY;
      for (let sx = sxStart; sx < sxEnd; sx++) {
        const dx = sx + drawX;
        const si = (sy * sw + sx) * 4;
        const di = (dy * width + dx) * 4;
        if (src[si + 3] === 255) {
          out[di] = src[si];
          out[di + 1] = src[si + 1];
          out[di + 2] = src[si + 2];
        } else {
          const [r, g, b] = compositeOverWhite(src[si], src[si + 1], src[si + 2], src[si + 3]);
          out[di] = r;
          out[di + 1] = g;
          out[di + 2] = b;
        }
        out[di + 3] = 255;
      }
    }
    return { width, height, data: out };
  }

  const xStart = Math.max(0, Math.floor(drawX));
  const xEnd = Math.min(width, Math.ceil(drawX + drawW));
  const yStart = Math.max(0, Math.floor(drawY));
  const yEnd = Math.min(height, Math.ceil(drawY + drawH));
  for (let py = yStart; py < yEnd; py++) {
    const cy = py + 0.5;
    if (cy < drawY || cy > drawY + drawH) continue;
    const v = ((cy - drawY) / drawH) * sh - 0.5;
    const y0 = Math.floor(v);
    const ty = v - y0;
    const sy0 = clampInt(y0, 0, sh - 1);
    const sy1 = clampInt(y0 + 1, 0, sh - 1);
    const row0 = sy0 * sw;
    const row1 = sy1 * sw;
    for (let px = xStart; px < xEnd; px++) {
      const cx = px + 0.5;
      if (cx < drawX || cx > drawX + drawW) continue;
      const u = ((cx - drawX) / drawW) * sw - 0.5;
      const x0 = Math.floor(u);
      const tx = u - x0;
      const sx0 = clampInt(x0, 0, sw - 1);
      const sx1 = clampInt(x0 + 1, 0, sw - 1);
      const i00 = (row0 + sx0) * 4;
      const i10 = (row0 + sx1) * 4;
      const i01 = (row1 + sx0) * 4;
      const i11 = (row1 + sx1) * 4;
      const c00 = compositeOverWhite(src[i00], src[i00 + 1], src[i00 + 2], src[i00 + 3]);
      const c10 = compositeOverWhite(src[i10], src[i10 + 1], src[i10 + 2], src[i10 + 3]);
      const c01 = compositeOverWhite(src[i01], src[i01 + 1], src[i01 + 2], src[i01 + 3]);
      const c11 = compositeOverWhite(src[i11], src[i11 + 1], src[i11 + 2], src[i11 + 3]);
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      const di = (py * width + px) * 4;
      out[di] = c00[0] * w00 + c10[0] * w10 + c01[0] * w01 + c11[0] * w11;
      out[di + 1] = c00[1] * w00 + c10[1] * w10 + c01[1] * w01 + c11[1] * w11;
      out[di + 2] = c00[2] * w00 + c10[2] * w10 + c01[2] * w01 + c11[2] * w11;
      out[di + 3] = 255;
    }
  }
  return { width, height, data: out };
}

export function rasterizeRgbaToBitmap(image: RgbaImage, options: PrintOptions): PlacedBitmap {
  const fitted = fitRgbaToTarget(
    image,
    options.widthDots,
    options.heightDots,
    options.fit,
    options.rotation,
  );
  const bitmap = rgbaToBitmap(fitted, options.mono, options.threshold);
  return { ...bitmap, x: options.offsetX, y: options.offsetY };
}

function drawSourceToRgba(source: CanvasImageSource, width: number, height: number): RgbaImage {
  if (width <= 0 || height <= 0) throw new Error("Image has no pixels");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("2D canvas context is unavailable");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(source, 0, 0, width, height);
  const data = context.getImageData(0, 0, width, height).data;
  canvas.width = 0;
  canvas.height = 0;
  return { width, height, data };
}

export async function loadImageFile(file: Blob): Promise<RgbaImage> {
  let bitmapError: unknown;
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      try {
        return drawSourceToRgba(bitmap, bitmap.width, bitmap.height);
      } finally {
        bitmap.close();
      }
    } catch (error) {
      bitmapError = error;
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(bitmapError ?? new Error("Unable to decode image file"));
      element.src = url;
    });
    return drawSourceToRgba(image, image.naturalWidth, image.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function bitmapToCanvas(bitmap: Bitmap): HTMLCanvasElement {
  const { width, height, stride, bytes } = bitmap;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2D canvas context is unavailable");
  const imageData = context.createImageData(width, height);
  const out = imageData.data;
  for (let y = 0; y < height; y++) {
    const rowOffset = y * stride;
    for (let x = 0; x < width; x++) {
      const bit = (bytes[rowOffset + (x >> 3)] >> (7 - (x & 7))) & 1;
      const o = (y * width + x) * 4;
      if (bit === 1) {
        out[o] = 255;
        out[o + 1] = 254;
        out[o + 2] = 251;
      } else {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
      }
      out[o + 3] = 255;
    }
  }
  context.putImageData(imageData, 0, 0);
  return canvas;
}

export function bitmapToThumbnailDataUrl(bitmap: Bitmap, maxDim = 96): string {
  const source = bitmapToCanvas(bitmap);
  const longest = Math.max(bitmap.width, bitmap.height, 1);
  const scale = Math.min(1, maxDim / longest);
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return source.toDataURL("image/png");
  context.fillStyle = "#fffefb";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = false;
  context.drawImage(source, 0, 0, width, height);
  return canvas.toDataURL("image/png");
}
