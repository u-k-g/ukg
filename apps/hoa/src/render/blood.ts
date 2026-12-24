// Blood Mode Canvas2D helpers: cached rough stamps, halftone orb sprites,
// glow sprites, blood drop icon, color-remap context proxy and glitch slices.
// All sprites are baked once per size/color key and cached in Maps.

import { BLOOD_COLORS, bayerAt, bloodRemapColor, hashString, stampPolygon } from "../blood-core";

type Ctx = CanvasRenderingContext2D;

function spriteDpr(): number {
  try {
    return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  } catch {
    return 1;
  }
}

// ---------- Rough rubber-stamp swatches / strips ----------

const stampCache = new Map<string, HTMLCanvasElement>();

export function getStampSprite(
  w: number,
  h: number,
  color: string = BLOOD_COLORS.red,
  seed = 1,
  jitter = 2.2,
  speckles = true,
): HTMLCanvasElement {
  const W = Math.max(2, Math.round(w));
  const H = Math.max(2, Math.round(h));
  const dpr = spriteDpr();
  const key = `stamp|${W}|${H}|${color}|${seed}|${jitter.toFixed(2)}|${speckles ? 1 : 0}|${dpr}`;
  const hit = stampCache.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(W * dpr);
  canvas.height = Math.ceil(H * dpr);
  const g = canvas.getContext("2d");
  if (!g) {
    stampCache.set(key, canvas);
    return canvas;
  }
  g.scale(dpr, dpr);
  const polySeed = (seed * 7919 + W * 31 + H * 17 + hashString(color)) >>> 0;
  const pts = stampPolygon(W, H, polySeed, Math.min(jitter, H * 0.22, W * 0.1));
  g.beginPath();
  g.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i]![0], pts[i]![1]);
  g.closePath();
  g.fillStyle = color;
  g.fill();
  // Subtle top sheen band to give the ink some body.
  g.save();
  g.clip();
  g.fillStyle = "rgba(255,255,255,0.07)";
  g.fillRect(0, 0, W, Math.max(1, H * 0.22));
  g.fillStyle = "rgba(0,0,0,0.1)";
  g.fillRect(0, H - Math.max(1, H * 0.16), W, H * 0.16);
  g.restore();
  if (speckles && W * H > 1400) {
    const rng = (() => {
      let a = (polySeed ^ 0x9e3779b9) >>> 0;
      return () => {
        a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
        return a / 4294967296;
      };
    })();
    const count = Math.max(2, Math.min(9, Math.round((W * H) / 2800)));
    g.save();
    g.globalCompositeOperation = "destination-out";
    for (let i = 0; i < count; i++) {
      // Keep speckles mostly away from the exact center so text stays clean.
      let sx = rng() * W;
      let sy = rng() * H;
      if (rng() < 0.55) {
        // Bias toward edges for a distressed stamp border.
        if (rng() < 0.5) sy = rng() < 0.5 ? rng() * H * 0.16 : H - rng() * H * 0.16;
        else sx = rng() < 0.5 ? rng() * W * 0.08 : W - rng() * W * 0.08;
      }
      const rr = 0.7 + rng() * Math.min(2.4, Math.max(0.9, H * 0.09));
      g.globalAlpha = 0.6 + rng() * 0.35;
      g.beginPath();
      g.ellipse(sx, sy, rr * (1 + rng() * 0.7), rr, rng() * Math.PI, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }
  stampCache.set(key, canvas);
  return canvas;
}

export function getRoughStrip(
  w: number,
  thickness: number,
  color: string = BLOOD_COLORS.red,
  seed = 1,
): HTMLCanvasElement {
  const T = Math.max(2, Math.round(thickness));
  return getStampSprite(w, T, color, seed, Math.max(0.5, T * 0.22), false);
}

export function drawStamp(
  ctx: Ctx,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string = BLOOD_COLORS.red,
  seed = 1,
  jitter = 2.2,
): void {
  const sprite = getStampSprite(w, h, color, seed, jitter, true);
  ctx.drawImage(sprite, x, y, Math.round(w), Math.round(h));
}

// Draws a rough ragged strip aligned with an arbitrary edge.
export function drawRoughEdge(
  ctx: Ctx,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  thickness: number,
  color: string = BLOOD_COLORS.red,
  seed = 1,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 2) return;
  const sprite = getRoughStrip(Math.min(1024, Math.ceil(len)), thickness, color, seed);
  const ang = Math.atan2(dy, dx);
  ctx.save();
  ctx.translate(x1, y1);
  ctx.rotate(ang);
  ctx.drawImage(sprite, 0, -Math.round(thickness) / 2, len, Math.max(2, Math.round(thickness)));
  ctx.restore();
}

// ---------- Soft glow sprites ----------

const glowCache = new Map<string, HTMLCanvasElement>();

export function getGlowSprite(
  size: number,
  color: string = BLOOD_COLORS.redBright,
): HTMLCanvasElement {
  const S = Math.max(16, Math.round(size / 8) * 8);
  const key = `glow|${S}|${color}`;
  const hit = glowCache.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const g = canvas.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    grad.addColorStop(0, hexA(color, 0.62));
    grad.addColorStop(0.45, hexA(color, 0.28));
    grad.addColorStop(1, hexA(color, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, S, S);
  }
  glowCache.set(key, canvas);
  return canvas;
}

export function drawGlow(
  ctx: Ctx,
  cx: number,
  cy: number,
  size: number,
  color: string = BLOOD_COLORS.redBright,
  alpha = 1,
): void {
  const sprite = getGlowSprite(size, color);
  const S = sprite.width;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.drawImage(sprite, cx - size / 2, cy - size / 2, size, size);
  ctx.restore();
  void S;
}

function hexA(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

// ---------- Halftone-dithered crimson spheres ----------

const orbCache = new Map<string, HTMLCanvasElement>();

export function getHalftoneOrbSprite(size: number, variant = 0): HTMLCanvasElement {
  const S = Math.max(32, Math.round(size / 16) * 16);
  const key = `orb|${S}|${variant}`;
  const hit = orbCache.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const g = canvas.getContext("2d");
  if (g) {
    const cx = S / 2;
    const cy = S / 2;
    const R = S * 0.46;
    const base = g.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.05, cx, cy, R);
    base.addColorStop(0, "#7a1020");
    base.addColorStop(0.55, "#3c0811");
    base.addColorStop(1, "#120306");
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.fillStyle = base;
    g.fill();
    // Bayer-dithered halftone dots lit from the upper-left.
    const cells = 24;
    const cell = (R * 2) / cells;
    for (let gy = 0; gy < cells; gy++) {
      for (let gx = 0; gx < cells; gx++) {
        const px = cx - R + (gx + 0.5) * cell;
        const py = cy - R + (gy + 0.5) * cell;
        const dx = (px - cx) / R;
        const dy = (py - cy) / R;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0.94) continue;
        const nz = Math.sqrt(Math.max(0, 1 - d2));
        const light = Math.max(0, Math.min(1, 0.16 + (-dx * 0.5 - dy * 0.62 + nz * 0.6) * 0.98));
        const threshold = (bayerAt(gx + variant, gy + variant) + 0.5) / 16;
        if (light < threshold * 0.96) continue;
        const rr = cell * (0.2 + light * 0.32);
        let col = "#7c1020";
        if (light > 0.8) col = "#ff7382";
        else if (light > 0.58) col = "#ff4057";
        else if (light > 0.32) col = "#dc1f3a";
        else if (light > 0.16) col = "#a01427";
        g.beginPath();
        g.arc(px, py, rr, 0, Math.PI * 2);
        g.fillStyle = col;
        g.fill();
      }
    }
    // Glossy highlight crescent.
    g.save();
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.clip();
    g.beginPath();
    g.ellipse(cx - R * 0.34, cy - R * 0.4, R * 0.24, R * 0.1, -0.62, 0, Math.PI * 2);
    g.fillStyle = "rgba(255,188,194,0.44)";
    g.fill();
    g.restore();
    // Rim.
    g.beginPath();
    g.arc(cx, cy, R - 1, 0, Math.PI * 2);
    g.strokeStyle = "rgba(255,64,87,0.5)";
    g.lineWidth = Math.max(1, S * 0.014);
    g.stroke();
  }
  orbCache.set(key, canvas);
  return canvas;
}

export function drawHalftoneOrb(
  ctx: Ctx,
  cx: number,
  cy: number,
  diameter: number,
  variant = 0,
  alpha = 1,
): void {
  const sprite = getHalftoneOrbSprite(diameter, variant);
  const S = sprite.width;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.drawImage(sprite, cx - S / 2, cy - S / 2, S, S);
  ctx.restore();
}

// ---------- Blood drop icon (bezier teardrop) ----------

export function drawBloodDrop(
  ctx: Ctx,
  cx: number,
  cy: number,
  r: number,
  color: string = BLOOD_COLORS.red,
  highlight = true,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx, cy - r * 1.28);
  ctx.bezierCurveTo(
    cx + r * 0.14,
    cy - r * 0.78,
    cx + r * 0.84,
    cy - r * 0.26,
    cx + r * 0.84,
    cy + r * 0.24,
  );
  ctx.bezierCurveTo(cx + r * 0.84, cy + r * 0.74, cx + r * 0.44, cy + r * 1.02, cx, cy + r * 1.02);
  ctx.bezierCurveTo(
    cx - r * 0.44,
    cy + r * 1.02,
    cx - r * 0.84,
    cy + r * 0.74,
    cx - r * 0.84,
    cy + r * 0.24,
  );
  ctx.bezierCurveTo(cx - r * 0.84, cy - r * 0.26, cx - r * 0.14, cy - r * 0.78, cx, cy - r * 1.28);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  if (highlight && color !== "#0a0a0a" && color !== "#000000") {
    ctx.beginPath();
    ctx.ellipse(cx - r * 0.3, cy + r * 0.26, r * 0.17, r * 0.3, 0.42, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,232,232,0.38)";
    ctx.fill();
  }
  ctx.restore();
}

export function paintBloodDropCanvas(
  canvas: HTMLCanvasElement,
  color: string = BLOOD_COLORS.red,
): void {
  const cssSize = Math.max(
    12,
    canvas.clientWidth || Number(canvas.dataset.size) || canvas.width || 32,
  );
  const dpr = spriteDpr();
  const px = Math.round(cssSize * dpr);
  if (canvas.width !== px || canvas.height !== px) {
    canvas.width = px;
    canvas.height = px;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssSize, cssSize);
  drawBloodDrop(ctx, cssSize / 2, cssSize / 2 + cssSize * 0.02, cssSize * 0.36, color);
}

export function paintAllBloodDrops(root: ParentNode = document): void {
  for (const canvas of Array.from(
    root.querySelectorAll<HTMLCanvasElement>("canvas[data-blood-drop]"),
  )) {
    paintBloodDropCanvas(canvas, canvas.dataset.dropColor || BLOOD_COLORS.red);
  }
}

// ---------- Color-remap Canvas2D proxy ----------

const proxyCache = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>();

export function bloodCtx(ctx: CanvasRenderingContext2D): CanvasRenderingContext2D {
  const hit = proxyCache.get(ctx);
  if (hit) return hit;
  const methodCache = new Map<PropertyKey, (...args: unknown[]) => unknown>();
  const proxy = new Proxy(ctx, {
    get(target, prop) {
      const value = (target as unknown as Record<PropertyKey, unknown>)[prop];
      if (typeof value === "function") {
        let wrapped = methodCache.get(prop);
        if (!wrapped) {
          wrapped = (...args: unknown[]) =>
            (value as (...a: unknown[]) => unknown).apply(target, args);
          methodCache.set(prop, wrapped);
        }
        return wrapped;
      }
      return value;
    },
    set(target, prop, value) {
      if (prop === "fillStyle" || prop === "strokeStyle" || prop === "shadowColor") {
        (target as unknown as Record<PropertyKey, unknown>)[prop] =
          typeof value === "string" ? bloodRemapColor(value) : value;
        return true;
      }
      (target as unknown as Record<PropertyKey, unknown>)[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  proxyCache.set(ctx, proxy);
  return proxy;
}

let activeIrisFlag = false;

export function setBloodActiveIris(on: boolean): void {
  activeIrisFlag = on;
}

export function bloodActiveIris(): boolean {
  return activeIrisFlag;
}

// ---------- Glitch slice post-process ----------

let scratchCanvas: HTMLCanvasElement | null = null;

export function applyGlitchSlices(
  ctx: Ctx,
  canvas: HTMLCanvasElement,
  strength: number,
  seed: number,
): void {
  if (strength <= 0.01) return;
  if (typeof document === "undefined") return;
  if (!scratchCanvas) scratchCanvas = document.createElement("canvas");
  const pw = canvas.width;
  const ph = canvas.height;
  if (pw < 4 || ph < 4) return;
  if (scratchCanvas.width !== pw || scratchCanvas.height !== ph) {
    scratchCanvas.width = pw;
    scratchCanvas.height = ph;
  }
  const sg = scratchCanvas.getContext("2d");
  if (!sg) return;
  sg.setTransform(1, 0, 0, 1, 0, 0);
  sg.clearRect(0, 0, pw, ph);
  sg.drawImage(canvas, 0, 0);
  let state = seed >>> 0 || 1;
  const rnd = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const bands = 5;
  for (let i = 0; i < bands; i++) {
    const y = Math.floor(rnd() * ph * 0.9);
    const h = Math.max(2, Math.floor((0.008 + rnd() * 0.034) * ph));
    const shift = (rnd() * 2 - 1) * strength * pw * 0.048;
    ctx.drawImage(scratchCanvas, 0, y, pw, h, Math.round(shift), y, pw, h);
    if (i % 2 === 0) {
      ctx.fillStyle = `rgba(255,64,87,${0.16 * strength})`;
      ctx.fillRect(0, y, pw, Math.max(1, h * 0.22));
    }
  }
  ctx.restore();
}
