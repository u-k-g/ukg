// QR matrix helpers backed by the vendored MIT qrcode-generator.

import qrcode from "./vendor/qrcode.js";

export interface QrMatrix {
  size: number;
  modules: boolean[][];
}

export function makeQrMatrix(text: string): QrMatrix {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const modules: boolean[][] = [];
  for (let r = 0; r < n; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
    modules.push(row);
  }
  return { size: n, modules };
}

export function drawQrToCanvas(canvas: HTMLCanvasElement, text: string, cssSize: number): void {
  const matrix = makeQrMatrix(text);
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const px = Math.round(cssSize * dpr);
  canvas.width = px;
  canvas.height = px;
  canvas.style.width = `${cssSize}px`;
  canvas.style.height = `${cssSize}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, px, px);
  const quiet = 4;
  const total = matrix.size + quiet * 2;
  const cell = Math.max(1, Math.floor(px / total));
  const drawn = cell * total;
  const off = Math.floor((px - drawn) / 2);
  ctx.fillStyle = "#141a20";
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (matrix.modules[r]![c]) {
        ctx.fillRect(off + (c + quiet) * cell, off + (r + quiet) * cell, cell, cell);
      }
    }
  }
}

// Verifies the three 7x7 finder patterns at top-left, top-right, bottom-left.
export function hasFinderPatterns(matrix: QrMatrix): boolean {
  const n = matrix.size;
  if (n < 21) return false;
  const check = (ox: number, oy: number): boolean => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const border = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const expected = border || core;
        if (Boolean(matrix.modules[oy + r]?.[ox + c]) !== expected) return false;
      }
    }
    return true;
  };
  return check(0, 0) && check(n - 7, 0) && check(0, n - 7);
}
