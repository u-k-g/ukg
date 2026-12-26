// Custom zero-dependency WebGL2 instanced 2D world renderer for THE HOA.
// Renders sky, parallax scenery, tiled ground, grass, blocks (with cached
// damage cracks & ghosting), characters, gravestones, launchers, aim/trajectory,
// bullets + trails, FX particles/rings/puddles/orbs, and layout previews in
// ~5-6 gl.drawArraysInstanced calls per frame with zero per-frame allocations.

import { BLOOD_COLORS, bloodRemapColor, bloodTeamColor } from "../blood-core";
import { GROUND_Y, computeGlobalFit } from "../camera";
import type { LiveFrame } from "../frame-state";
import type { PreviewLayout } from "../lobby-preview";
import { CHAR_IDS, CHARACTERS, TEAM_COLORS, type LayoutSlot } from "../protocol";
import { BODY_STRIDE, CHAR_STRIDE } from "../wasm-core";
import { getGlowSprite, getHalftoneOrbSprite } from "./blood";
import { BLOOD_BULLET_COLORS, BULLET_COLORS, bulletVisualRadius, drawBullet } from "./bullets";
import {
  getCharacterSprite,
  getGravestoneSprite,
  getLauncherSprite,
  type CachedCharSprite,
} from "./characters";
import { clamp, drawStar, fillCircle, fillRoundRect, type ViewTransform } from "./common";
import type { FxSystem } from "./fx";
import { layoutTrajectoryBin, trajectoryDotOutline, trajectoryDotRadius } from "./trajectory";
import {
  BLOCK_SPRITE_SCALE,
  GHOST_ALPHA,
  GROUND_TILE_H,
  GROUND_TILE_W,
  blockDamageBucket,
  computeBlockNumericKey,
  drawBlockGeometry,
  getGroundTileCanvas,
  getSceneryCanvases,
  type BloodRipple,
  type SceneryView,
} from "./world";

export interface BulletRenderItem {
  kind: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  fromAngle: number;
  toAngle: number;
  scale: number;
  boosted: boolean;
  start: number;
  interpMs: number;
  trail: ReadonlyArray<{ x: number; y: number }>;
}

export interface TapRippleItem {
  x: number;
  y: number;
  life: number;
  maxLife: number;
}

export interface WebGLRenderStats {
  drawCalls: number;
  instances: number;
  atlasSprites: number;
  atlasUsedPx: number;
  atlasCapacityPx: number;
}

export interface WebGLWorldRenderParams {
  cssW: number;
  cssH: number;
  dpr: number;
  time: number;
  nowMs: number;
  blood: boolean;
  flipped: boolean;
  horizonY: number;
  sceneryView: SceneryView;
  tWorld: ViewTransform;
  tUnflipped: ViewTransform;
  frame: LiveFrame | null;
  lobbyOnly: boolean;
  previewActive: boolean;
  previewLayout: PreviewLayout | null;
  previewSlot: LayoutSlot | null;
  previewTransform: ViewTransform | null;
  previewBodyRows: readonly (readonly number[])[] | null;
  ghostTeam: number | null;
  bullets: ReadonlyArray<BulletRenderItem>;
  fx: FxSystem;
  bloodRipples?: ReadonlyArray<BloodRipple>;
  tapRipples: ReadonlyArray<TapRippleItem>;
  glitchStrength: number;
  glitchSeed: number;
}

// Instance layout: 16 floats = 64 bytes per instance.
// [0..3]  aPosScale: cx, cy, w, h (CSS px)
// [4..7]  aRotUV0:   cosA, sinA, u0, v0
// [8..11] aUV1Param: u1, v1, param0, mode
// [12..15] aColor:   r, g, b, a
const FLOATS_PER_INST = 16;
const MODE_TEX = 0;
const MODE_RECT = 1;
const MODE_CIRCLE = 2;
const MODE_RING = 3;
const MODE_CAPSULE = 4;
const MODE_GRASS = 5;

const ATLAS_W = 2048;
const ATLAS_H = 1024;
const CHAR_VISUAL_SCALE = 1.45;
const BULLET_CANONICAL_R = 28;
const BULLET_SPRITE_CSS = 84;

const VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aQuad;
layout(location = 1) in vec4 aPosScale;
layout(location = 2) in vec4 aRotUV0;
layout(location = 3) in vec4 aUV1Param;
layout(location = 4) in vec4 aColor;

uniform vec2 uViewport;
uniform float uGlitchActive;
uniform vec4 uGlitchBands[5];

out vec2 vLocal;
out vec2 vSize;
out vec2 vUv;
out vec4 vColor;
out float vParam;
out float vMode;

void main() {
  vec2 size = aPosScale.zw;
  vec2 localPx = aQuad * size;
  float c = aRotUV0.x;
  float s = aRotUV0.y;
  vec2 rotPx = vec2(localPx.x * c - localPx.y * s, localPx.x * s + localPx.y * c);
  vec2 pos = aPosScale.xy + rotPx;

  if (uGlitchActive > 0.5) {
    float cy = aPosScale.y;
    for (int i = 0; i < 5; i++) {
      vec4 b = uGlitchBands[i];
      if (cy >= b.x && cy <= b.y) {
        pos.x += b.z;
        break;
      }
    }
  }

  vec2 ndc = vec2((pos.x / uViewport.x) * 2.0 - 1.0, 1.0 - (pos.y / uViewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  vLocal = aQuad;
  vSize = size;
  vUv = mix(aRotUV0.zw, aUV1Param.xy, aQuad + 0.5);
  vColor = aColor;
  vParam = aUV1Param.z;
  vMode = aUV1Param.w;
}
`;

const FRAG_SRC = `#version 300 es
precision mediump float;

in vec2 vLocal;
in vec2 vSize;
in vec2 vUv;
in vec4 vColor;
in float vParam;
in float vMode;

uniform sampler2D uTex;

out vec4 outColor;

void main() {
  if (vMode < 0.5) {
    vec4 tex = texture(uTex, vUv);
    float a = tex.a * vColor.a;
    if (a < 0.002) discard;
    outColor = vec4(tex.rgb * vColor.rgb * vColor.a, a);
    return;
  }

  float cov = 1.0;
  if (vMode < 1.5) {
    // Solid or rounded rectangle
    float r = clamp(vParam, 0.0, min(vSize.x, vSize.y) * 0.5);
    if (r > 0.25) {
      vec2 p = abs(vLocal * vSize) - (vSize * 0.5 - vec2(r));
      float dist = length(max(p, 0.0)) + min(max(p.x, p.y), 0.0) - r;
      cov = 1.0 - smoothstep(-0.6, 0.6, dist);
    }
  } else if (vMode < 2.5) {
    // Filled circle or ellipse (first-order Euclidean pixel distance)
    vec2 e = vLocal * 2.0;
    float d2 = dot(e, e);
    vec2 invR = 1.0 / max(vec2(0.5), vSize * 0.5);
    float gLen = length(e * invR);
    float distPx = (d2 - 1.0) / max(0.0001, 2.0 * gLen);
    cov = 1.0 - smoothstep(-0.65, 0.65, distPx);
  } else if (vMode < 3.5) {
    // Stroked ring or ellipse
    vec2 e = vLocal * 2.0;
    float d2 = dot(e, e);
    vec2 invR = 1.0 / max(vec2(0.5), vSize * 0.5);
    float gLen = length(e * invR);
    float distPx = (d2 - 1.0) / max(0.0001, 2.0 * gLen);
    float halfW = max(0.5, vParam * 0.5);
    float ringDist = abs(distPx + halfW) - halfW;
    cov = 1.0 - smoothstep(-0.65, 0.65, ringDist);
  } else if (vMode < 4.5) {
    // Capsule / rounded line segment
    vec2 p = vLocal * vSize;
    float r = vSize.y * 0.5;
    float halfSeg = max(0.0, (vSize.x - vSize.y) * 0.5);
    vec2 q = vec2(max(abs(p.x) - halfSeg, 0.0), p.y);
    float distPx = length(q) - r;
    cov = 1.0 - smoothstep(-0.65, 0.65, distPx);
  } else {
    // Swaying grass triangle (tip at top, base at bottom)
    float u = vLocal.x + 0.5;
    float v = vLocal.y + 0.5;
    float tipX = 0.5 + vParam;
    float xL = mix(tipX, 0.0, v);
    float xR = mix(tipX, 1.0, v);
    float aa = 1.0 / max(1.0, vSize.x);
    cov = smoothstep(xL - aa, xL + aa, u) * (1.0 - smoothstep(xR - aa, xR + aa, u));
  }

  float a = vColor.a * cov;
  if (a < 0.002) discard;
  outColor = vec4(vColor.rgb * a, a);
}
`;

// Minimal zero-branch textured shader for large background/ground passes (no discard -> full-rate HSR).
const FAST_TEX_VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aQuad;
layout(location = 1) in vec4 aPosScale;
layout(location = 2) in vec4 aRotUV0;
layout(location = 3) in vec4 aUV1Param;

uniform vec2 uViewport;

out vec2 vUv;

void main() {
  vec2 pos = aPosScale.xy + aQuad * aPosScale.zw;
  vec2 ndc = vec2((pos.x / uViewport.x) * 2.0 - 1.0, 1.0 - (pos.y / uViewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = mix(aRotUV0.zw, aUV1Param.xy, aQuad + 0.5);
}
`;

const FAST_TEX_FRAG_SRC = `#version 300 es
precision mediump float;

in vec2 vUv;
uniform sampler2D uTex;
out vec4 outColor;

void main() {
  outColor = texture(uTex, vUv);
}
`;

interface AtlasSlot {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  drawW: number;
  drawH: number;
  baseW: number;
  baseH: number;
}

type Rgba01 = readonly [number, number, number, number];
const colorCache = new Map<string, Rgba01>();
const WHITE_RGBA: Rgba01 = [1, 1, 1, 1];

function parseColor01(css: string): Rgba01 {
  const hit = colorCache.get(css);
  if (hit) return hit;
  let r = 1;
  let g = 1;
  let b = 1;
  let a = 1;
  if (css.charCodeAt(0) === 35) {
    const h = css.slice(1);
    if (h.length === 3) {
      r = parseInt(h[0]! + h[0]!, 16) / 255;
      g = parseInt(h[1]! + h[1]!, 16) / 255;
      b = parseInt(h[2]! + h[2]!, 16) / 255;
    } else if (h.length >= 6) {
      r = parseInt(h.slice(0, 2), 16) / 255;
      g = parseInt(h.slice(2, 4), 16) / 255;
      b = parseInt(h.slice(4, 6), 16) / 255;
      if (h.length === 8) a = parseInt(h.slice(6, 8), 16) / 255;
    }
  } else {
    const m = css.match(
      /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/,
    );
    if (m) {
      r = Number(m[1]) / 255;
      g = Number(m[2]) / 255;
      b = Number(m[3]) / 255;
      if (m[4] !== undefined) a = Number(m[4]);
    }
  }
  const out: Rgba01 = [
    Number.isFinite(r) ? clamp(r, 0, 1) : 1,
    Number.isFinite(g) ? clamp(g, 0, 1) : 1,
    Number.isFinite(b) ? clamp(b, 0, 1) : 1,
    Number.isFinite(a) ? clamp(a, 0, 1) : 1,
  ];
  if (colorCache.size >= 512) colorCache.clear();
  colorCache.set(css, out);
  return out;
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.warn("THE HOA WebGL2 shader compile failed:", gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string,
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.warn("THE HOA WebGL2 program link failed:", gl.getProgramInfoLog(prog));
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function rand01(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export class WebGLWorldRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private fastTexProgram: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private quadVbo: WebGLBuffer | null = null;
  private instVbo: WebGLBuffer | null = null;
  private uViewport: WebGLUniformLocation | null = null;
  private uTex: WebGLUniformLocation | null = null;
  private uGlitchActive: WebGLUniformLocation | null = null;
  private uGlitchBands: WebGLUniformLocation | null = null;
  private uFastViewport: WebGLUniformLocation | null = null;
  private uFastTex: WebGLUniformLocation | null = null;

  private skyTex: WebGLTexture | null = null;
  private fgTex: WebGLTexture | null = null;
  private groundTex: WebGLTexture | null = null;
  private atlasTex: WebGLTexture | null = null;

  private skySource: HTMLCanvasElement | null = null;
  private fgSource: HTMLCanvasElement | null = null;
  private groundSource: HTMLCanvasElement | null = null;

  // Dynamic shelf-packed GPU sprite atlas (2048x1024)
  private atlasX = 0;
  private atlasY = 0;
  private atlasRowH = 0;
  private atlasDpr = 0;
  private atlasUsedPx = 0;
  private readonly blockSlots = new Map<number, AtlasSlot>();
  private readonly namedSlots = new Map<string, AtlasSlot>();
  private scratchCanvas: HTMLCanvasElement | null = null;
  private scratchCtx: CanvasRenderingContext2D | null = null;

  // Reusable per-frame instance buffer (zero GC allocations)
  private instBuf = new Float32Array(2048 * FLOATS_PER_INST);
  private instCap = 2048;
  private instCount = 0;
  private readonly ghostOffsets = new Int32Array(512);
  private readonly trajDots = new Float32Array(256);
  private readonly glitchUniform = new Float32Array(20);

  private frameDrawCalls = 0;
  private frameInstances = 0;
  private contextLost = false;
  private readonly onLost: (ev: Event) => void;
  private readonly onRestored: () => void;

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    this.onLost = (ev) => {
      ev.preventDefault();
      this.contextLost = true;
    };
    this.onRestored = () => {
      this.contextLost = false;
      this.initResources();
    };
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onRestored);
  }

  static tryCreate(canvas: HTMLCanvasElement): WebGLWorldRenderer | null {
    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance",
      });
    } catch {
      return null;
    }
    if (!gl) return null;
    const renderer = new WebGLWorldRenderer(canvas, gl);
    if (!renderer.initResources()) {
      renderer.dispose();
      return null;
    }
    return renderer;
  }

  isLost(): boolean {
    return this.contextLost || !this.gl || this.gl.isContextLost();
  }

  getStats(): WebGLRenderStats {
    return {
      drawCalls: this.frameDrawCalls,
      instances: this.frameInstances,
      atlasSprites: this.blockSlots.size + this.namedSlots.size,
      atlasUsedPx: this.atlasUsedPx,
      atlasCapacityPx: ATLAS_W * ATLAS_H,
    };
  }

  private initResources(): boolean {
    const gl = this.gl;
    if (!gl) return false;
    const program = createProgram(gl, VERT_SRC, FRAG_SRC);
    const fastTexProgram = createProgram(gl, FAST_TEX_VERT_SRC, FAST_TEX_FRAG_SRC);
    if (!program || !fastTexProgram) return false;
    this.program = program;
    this.fastTexProgram = fastTexProgram;
    this.uViewport = gl.getUniformLocation(program, "uViewport");
    this.uTex = gl.getUniformLocation(program, "uTex");
    this.uGlitchActive = gl.getUniformLocation(program, "uGlitchActive");
    this.uGlitchBands = gl.getUniformLocation(program, "uGlitchBands");
    this.uFastViewport = gl.getUniformLocation(fastTexProgram, "uViewport");
    this.uFastTex = gl.getUniformLocation(fastTexProgram, "uTex");

    const vao = gl.createVertexArray();
    const quadVbo = gl.createBuffer();
    const instVbo = gl.createBuffer();
    if (!vao || !quadVbo || !instVbo) return false;
    this.vao = vao;
    this.quadVbo = quadVbo;
    this.instVbo = instVbo;

    gl.bindVertexArray(vao);
    const quadVerts = new Float32Array([
      -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5,
    ]);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, instVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.instCap * FLOATS_PER_INST * 4, gl.STREAM_DRAW);
    const stride = FLOATS_PER_INST * 4;
    for (let loc = 1; loc <= 4; loc++) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, stride, (loc - 1) * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);

    this.skyTex = this.makeTexture(gl.CLAMP_TO_EDGE);
    this.fgTex = this.makeTexture(gl.CLAMP_TO_EDGE);
    this.groundTex = this.makeTexture(gl.REPEAT);
    this.atlasTex = this.makeTexture(gl.CLAMP_TO_EDGE);
    if (!this.skyTex || !this.fgTex || !this.groundTex || !this.atlasTex) return false;

    this.skySource = null;
    this.fgSource = null;
    this.groundSource = null;
    this.resetAtlas(0);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
    return true;
  }

  private makeTexture(wrap: number): WebGLTexture | null {
    const gl = this.gl;
    if (!gl) return null;
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return tex;
  }

  private resetAtlas(dpr: number): void {
    this.blockSlots.clear();
    this.namedSlots.clear();
    this.atlasX = 0;
    this.atlasY = 0;
    this.atlasRowH = 0;
    this.atlasUsedPx = 0;
    this.atlasDpr = dpr;
    const gl = this.gl;
    if (!gl || !this.atlasTex) return;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS_W, ATLAS_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }

  clearCaches(): void {
    this.skySource = null;
    this.fgSource = null;
    this.groundSource = null;
    this.resetAtlas(0);
  }

  dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    const gl = this.gl;
    if (gl) {
      if (this.program) gl.deleteProgram(this.program);
      if (this.fastTexProgram) gl.deleteProgram(this.fastTexProgram);
      if (this.vao) gl.deleteVertexArray(this.vao);
      if (this.quadVbo) gl.deleteBuffer(this.quadVbo);
      if (this.instVbo) gl.deleteBuffer(this.instVbo);
      if (this.skyTex) gl.deleteTexture(this.skyTex);
      if (this.fgTex) gl.deleteTexture(this.fgTex);
      if (this.groundTex) gl.deleteTexture(this.groundTex);
      if (this.atlasTex) gl.deleteTexture(this.atlasTex);
    }
    this.gl = null;
    this.program = null;
    this.fastTexProgram = null;
    this.vao = null;
  }

  // ---------- Instance batching ----------

  private ensureInstSpace(extra = 1): void {
    if (this.instCount + extra <= this.instCap) return;
    let nextCap = this.instCap * 2;
    while (nextCap < this.instCount + extra) nextCap *= 2;
    const next = new Float32Array(nextCap * FLOATS_PER_INST);
    next.set(this.instBuf.subarray(0, this.instCount * FLOATS_PER_INST));
    this.instBuf = next;
    this.instCap = nextCap;
  }

  private pushRaw(
    cx: number,
    cy: number,
    w: number,
    h: number,
    cosA: number,
    sinA: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    param0: number,
    mode: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    this.ensureInstSpace(1);
    const o = this.instCount * FLOATS_PER_INST;
    const buf = this.instBuf;
    buf[o] = cx;
    buf[o + 1] = cy;
    buf[o + 2] = w;
    buf[o + 3] = h;
    buf[o + 4] = cosA;
    buf[o + 5] = sinA;
    buf[o + 6] = u0;
    buf[o + 7] = v0;
    buf[o + 8] = u1;
    buf[o + 9] = v1;
    buf[o + 10] = param0;
    buf[o + 11] = mode;
    buf[o + 12] = r;
    buf[o + 13] = g;
    buf[o + 14] = b;
    buf[o + 15] = a;
    this.instCount++;
  }

  private pushRect(
    x: number,
    y: number,
    w: number,
    h: number,
    col: Rgba01,
    alphaMul = 1,
    radiusPx = 0,
    cosA = 1,
    sinA = 0,
  ): void {
    this.pushRaw(
      x + w * 0.5,
      y + h * 0.5,
      w,
      h,
      cosA,
      sinA,
      0,
      0,
      1,
      1,
      radiusPx,
      MODE_RECT,
      col[0],
      col[1],
      col[2],
      col[3] * alphaMul,
    );
  }

  private pushCircle(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    col: Rgba01,
    alphaMul = 1,
  ): void {
    this.pushRaw(
      cx,
      cy,
      rx * 2,
      ry * 2,
      1,
      0,
      0,
      0,
      1,
      1,
      0,
      MODE_CIRCLE,
      col[0],
      col[1],
      col[2],
      col[3] * alphaMul,
    );
  }

  private pushRing(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    strokeW: number,
    col: Rgba01,
    alphaMul = 1,
  ): void {
    const pad = strokeW * 0.5;
    this.pushRaw(
      cx,
      cy,
      (rx + pad) * 2,
      (ry + pad) * 2,
      1,
      0,
      0,
      0,
      1,
      1,
      strokeW,
      MODE_RING,
      col[0],
      col[1],
      col[2],
      col[3] * alphaMul,
    );
  }

  private pushCapsule(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    thickness: number,
    col: Rgba01,
    alphaMul = 1,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    const cosA = len > 1e-4 ? dx / len : 1;
    const sinA = len > 1e-4 ? dy / len : 0;
    this.pushRaw(
      (x0 + x1) * 0.5,
      (y0 + y1) * 0.5,
      len + thickness,
      thickness,
      cosA,
      sinA,
      0,
      0,
      1,
      1,
      0,
      MODE_CAPSULE,
      col[0],
      col[1],
      col[2],
      col[3] * alphaMul,
    );
  }

  private pushSprite(
    slot: AtlasSlot,
    cx: number,
    cy: number,
    w: number,
    h: number,
    cosA: number,
    sinA: number,
    flipX: boolean,
    flipY: boolean,
    alpha = 1,
    tint: Rgba01 = WHITE_RGBA,
  ): void {
    const u0 = flipX ? slot.u1 : slot.u0;
    const u1 = flipX ? slot.u0 : slot.u1;
    const v0 = flipY ? slot.v1 : slot.v0;
    const v1 = flipY ? slot.v0 : slot.v1;
    this.pushRaw(
      cx,
      cy,
      w,
      h,
      cosA,
      sinA,
      u0,
      v0,
      u1,
      v1,
      0,
      MODE_TEX,
      tint[0],
      tint[1],
      tint[2],
      tint[3] * alpha,
    );
  }

  private flushBatch(tex: WebGLTexture | null): void {
    const count = this.instCount;
    if (count === 0) return;
    this.instCount = 0;
    const gl = this.gl;
    if (!gl || !this.instVbo) return;
    const neededFloats = count * FLOATS_PER_INST;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.instBuf, gl.STREAM_DRAW, 0, neededFloats);
    if (tex) gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    this.frameDrawCalls++;
    this.frameInstances += count;
  }

  // ---------- Atlas packing & lazy GPU upload ----------

  private getScratch(
    pw: number,
    ph: number,
  ): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    if (typeof document === "undefined") return null;
    if (!this.scratchCanvas) {
      this.scratchCanvas = document.createElement("canvas");
      this.scratchCtx = this.scratchCanvas.getContext("2d");
    }
    if (this.scratchCanvas.width !== pw || this.scratchCanvas.height !== ph) {
      this.scratchCanvas.width = pw;
      this.scratchCanvas.height = ph;
      this.scratchCtx = this.scratchCanvas.getContext("2d");
    }
    if (!this.scratchCtx) return null;
    this.scratchCtx.setTransform(1, 0, 0, 1, 0, 0);
    this.scratchCtx.clearRect(0, 0, pw, ph);
    return { canvas: this.scratchCanvas, ctx: this.scratchCtx };
  }

  private packCanvasIntoAtlas(
    src: HTMLCanvasElement,
    drawW: number,
    drawH: number,
    baseW: number,
    baseH: number,
    dpr: number,
  ): AtlasSlot | null {
    const gl = this.gl;
    if (!gl || !this.atlasTex) return null;
    const pw = src.width;
    const ph = src.height;
    if (pw < 1 || ph < 1 || pw > ATLAS_W - 2 || ph > ATLAS_H - 2) return null;
    if (this.atlasX + pw + 2 > ATLAS_W) {
      this.atlasX = 0;
      this.atlasY += this.atlasRowH + 2;
      this.atlasRowH = 0;
    }
    if (this.atlasY + ph + 2 > ATLAS_H) {
      // Flush any already-queued instances referencing earlier atlas slots before
      // clearing and reusing the texture from (0, 0).
      if (this.instCount > 0) this.flushBatch(this.atlasTex);
      this.resetAtlas(dpr);
    }
    const sx = this.atlasX;
    const sy = this.atlasY;
    this.atlasX += pw + 2;
    if (ph > this.atlasRowH) this.atlasRowH = ph;
    this.atlasUsedPx += pw * ph;

    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, sx, sy, gl.RGBA, gl.UNSIGNED_BYTE, src);

    return {
      u0: sx / ATLAS_W,
      v0: sy / ATLAS_H,
      u1: (sx + pw) / ATLAS_W,
      v1: (sy + ph) / ATLAS_H,
      drawW,
      drawH,
      baseW,
      baseH,
    };
  }

  private getBlockSlot(
    id: number,
    worldW: number,
    worldH: number,
    shape: number,
    mat: number,
    hpFrac: number,
    flags: number,
    team: number,
    blood: boolean,
    dpr: number,
    time: number,
  ): AtlasSlot | null {
    const isBounce = (flags & 16) !== 0;
    const dmgBucket =
      shape === 1 || (flags & (2 | 4 | 8 | 16 | 64 | 128)) !== 0
        ? 0
        : blockDamageBucket(hpFrac, blood);
    const wWorld = Math.max(0.05, Math.round(worldW * 20) / 20);
    const hWorld = Math.max(0.05, Math.round(worldH * 20) / 20);
    const wBase = wWorld * BLOCK_SPRITE_SCALE;
    const hBase = shape === 1 ? wBase : hWorld * BLOCK_SPRITE_SCALE;
    const effH = flags & 128 && !(flags & 64) ? Math.max(2, hBase) : hBase;
    const wQ2 = Math.max(2, Math.round(wBase * 2));
    const hQ2 = Math.max(2, Math.round(effH * 2));
    const wQ = wQ2 * 0.5;
    const hQ = hQ2 * 0.5;
    let variantId = 0;
    if (isBounce) {
      variantId = Math.floor(time * 4) & 3;
    } else if (dmgBucket > 0) {
      variantId = id & 3;
    } else if (flags & 128 && !(flags & 64)) {
      variantId = id & 1;
    } else if ((flags & (2 | 4 | 8 | 64)) === 0) {
      if (mat === 0) variantId = ((id % 3) + 3) % 3;
      else if (mat === 3 || mat === 5 || mat === 6) variantId = id & 3;
    }
    const key = computeBlockNumericKey(
      blood,
      flags,
      shape,
      mat,
      dmgBucket,
      team,
      variantId,
      wQ2,
      hQ2,
    );
    const hit = this.blockSlots.get(key);
    if (hit) return hit;

    const pad = 2;
    const baseW = shape === 1 ? wQ * 2 : wQ;
    const baseH = shape === 1 ? wQ * 2 : hQ;
    const drawW = baseW + pad * 2;
    const drawH = baseH + pad * 2;
    // Clamp rasterized pixel size so oversized blocks still fit cleanly in atlas.
    const rasterScale = Math.min(dpr, 256 / Math.max(1, drawW), 256 / Math.max(1, drawH));
    const pw = Math.max(2, Math.ceil(drawW * rasterScale));
    const ph = Math.max(2, Math.ceil(drawH * rasterScale));
    const sc = this.getScratch(pw, ph);
    if (!sc) return null;
    const canonicalHp = dmgBucket === 2 ? 0.2 : dmgBucket === 1 ? 0.65 : 1;
    const canonicalId = variantId + 1;
    const bounceTime = isBounce ? (variantId / 4) * Math.PI : 0;
    sc.ctx.setTransform(rasterScale, 0, 0, rasterScale, pw * 0.5, ph * 0.5);
    drawBlockGeometry(
      sc.ctx,
      canonicalId,
      wQ,
      hQ,
      shape,
      mat,
      canonicalHp,
      flags,
      team,
      blood,
      bounceTime,
    );
    const slot = this.packCanvasIntoAtlas(sc.canvas, drawW, drawH, baseW, baseH, dpr);
    if (slot) this.blockSlots.set(key, slot);
    return slot;
  }

  private getCharAtlasSlot(
    charIdx: number,
    team: number,
    stateIdx: number,
    blood: boolean,
    active: boolean,
    dpr: number,
  ): AtlasSlot | null {
    const key = `ch:${charIdx}:${team}:${stateIdx}:${blood ? 1 : 0}:${active ? 1 : 0}`;
    const hit = this.namedSlots.get(key);
    if (hit) return hit;
    const sp: CachedCharSprite | null = getCharacterSprite(charIdx, team, stateIdx, blood, active);
    if (!sp) return null;
    const slot = this.packCanvasIntoAtlas(sp.canvas, sp.cssW, sp.cssH, sp.baseH, sp.baseH, dpr);
    if (slot) this.namedSlots.set(key, slot);
    return slot;
  }

  private getGravestoneSlot(blood: boolean, dpr: number): AtlasSlot | null {
    const key = `grave:${blood ? 1 : 0}`;
    const hit = this.namedSlots.get(key);
    if (hit) return hit;
    const sp = getGravestoneSprite(blood);
    if (!sp) return null;
    const slot = this.packCanvasIntoAtlas(sp.canvas, sp.cssW, sp.cssH, sp.baseH, sp.baseH, dpr);
    if (slot) this.namedSlots.set(key, slot);
    return slot;
  }

  private getLauncherSlot(weaponId: string, blood: boolean, dpr: number): AtlasSlot | null {
    const key = `lnch:${weaponId}:${blood ? 1 : 0}`;
    const hit = this.namedSlots.get(key);
    if (hit) return hit;
    const sp = getLauncherSprite(weaponId, blood);
    if (!sp) return null;
    const slot = this.packCanvasIntoAtlas(sp.canvas, sp.cssW, sp.cssH, sp.baseH, sp.baseH, dpr);
    if (slot) this.namedSlots.set(key, slot);
    return slot;
  }

  private getBulletSlot(kind: number, blood: boolean, dpr: number): AtlasSlot | null {
    const key = `bul:${kind}:${blood ? 1 : 0}`;
    const hit = this.namedSlots.get(key);
    if (hit) return hit;
    const css = BULLET_SPRITE_CSS;
    const pw = Math.ceil(css * dpr);
    const ph = Math.ceil(css * dpr);
    const sc = this.getScratch(pw, ph);
    if (!sc) return null;
    sc.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Bake at radius = BULLET_CANONICAL_R by choosing pxPerWorld so bulletVisualRadius == BULLET_CANONICAL_R
    const refR = bulletVisualRadius(kind, 1, 1);
    const pxPerWorld = BULLET_CANONICAL_R / Math.max(0.1, refR);
    drawBullet(sc.ctx, kind, {
      x: css * 0.5,
      y: css * 0.5,
      angleDeg: 0,
      scale: 1,
      boosted: 0,
      time: 0,
      pxPerWorld,
      blood,
    });
    const slot = this.packCanvasIntoAtlas(
      sc.canvas,
      css,
      css,
      BULLET_CANONICAL_R,
      BULLET_CANONICAL_R,
      dpr,
    );
    if (slot) this.namedSlots.set(key, slot);
    return slot;
  }

  private getCloudSlot(dpr: number): AtlasSlot | null {
    const key = "fx:cloud";
    const hit = this.namedSlots.get(key);
    if (hit) return hit;
    const cssW = 148;
    const cssH = 82;
    const pw = Math.ceil(cssW * dpr);
    const ph = Math.ceil(cssH * dpr);
    const sc = this.getScratch(pw, ph);
    if (!sc) return null;
    sc.ctx.setTransform(dpr, 0, 0, dpr, cssW * 0.5 * dpr, cssH * 0.65 * dpr);
    fillRoundRect(sc.ctx, -64, -14, 128, 30, 15, "#ffffff");
    fillCircle(sc.ctx, -30, -16, 22, "#ffffff");
    fillCircle(sc.ctx, 4, -24, 28, "#ffffff");
    fillCircle(sc.ctx, 36, -12, 18, "#ffffff");
    const slot = this.packCanvasIntoAtlas(sc.canvas, cssW, cssH, cssW, cssH, dpr);
    if (slot) this.namedSlots.set(key, slot);
    return slot;
  }

  private getOrbSlot(variant: number, dpr: number): AtlasSlot | null {
    const v = variant & 1;
    const key = `orb:${v}`;
    const hit = this.namedSlots.get(key);
    if (hit) return hit;
    const src = getHalftoneOrbSprite(128, v);
    const slot = this.packCanvasIntoAtlas(src, src.width, src.height, src.width, src.height, dpr);
    if (slot) this.namedSlots.set(key, slot);
    return slot;
  }

  private getGlowSlot(color: string, dpr: number): AtlasSlot | null {
    const key = `glow:${color}`;
    const hit = this.namedSlots.get(key);
    if (hit) return hit;
    const src = getGlowSprite(128, color);
    const slot = this.packCanvasIntoAtlas(src, src.width, src.height, src.width, src.height, dpr);
    if (slot) this.namedSlots.set(key, slot);
    return slot;
  }

  private getStarSlot(dpr: number): AtlasSlot | null {
    const key = "fx:star";
    const hit = this.namedSlots.get(key);
    if (hit) return hit;
    const css = 32;
    const pw = Math.ceil(css * dpr);
    const sc = this.getScratch(pw, pw);
    if (!sc) return null;
    sc.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawStar(sc.ctx, css * 0.5, css * 0.5, css * 0.44, css * 0.2, 5, "#ffffff");
    const slot = this.packCanvasIntoAtlas(sc.canvas, css, css, css * 0.44, css * 0.44, dpr);
    if (slot) this.namedSlots.set(key, slot);
    return slot;
  }

  private getDropSlot(dpr: number): AtlasSlot | null {
    const key = "fx:drop";
    const hit = this.namedSlots.get(key);
    if (hit) return hit;
    const css = 32;
    const pw = Math.ceil(css * dpr);
    const sc = this.getScratch(pw, pw);
    if (!sc) return null;
    const g = sc.ctx;
    g.setTransform(dpr, 0, 0, dpr, css * 0.5 * dpr, css * 0.55 * dpr);
    const sz = 8;
    g.fillStyle = "#ffffff";
    g.beginPath();
    g.moveTo(0, -sz * 1.7);
    g.bezierCurveTo(sz * 0.7, -sz * 0.4, sz * 0.95, sz * 0.2, 0, sz);
    g.bezierCurveTo(-sz * 0.95, sz * 0.2, -sz * 0.7, -sz * 0.4, 0, -sz * 1.7);
    g.closePath();
    g.fill();
    const slot = this.packCanvasIntoAtlas(sc.canvas, css, css, sz, sz, dpr);
    if (slot) this.namedSlots.set(key, slot);
    return slot;
  }

  private syncTexture(
    tex: WebGLTexture | null,
    src: HTMLCanvasElement,
    prev: HTMLCanvasElement | null,
  ): HTMLCanvasElement {
    if (src === prev || !this.gl || !tex) return src;
    this.gl.bindTexture(this.gl.TEXTURE_2D, tex);
    this.gl.texImage2D(
      this.gl.TEXTURE_2D,
      0,
      this.gl.RGBA,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      src,
    );
    return src;
  }

  // ---------- Main frame render ----------

  renderWorld(p: WebGLWorldRenderParams): void {
    const gl = this.gl;
    if (!gl || !this.program || !this.vao || this.isLost()) return;

    this.frameDrawCalls = 0;
    this.frameInstances = 0;
    this.instCount = 0;
    const dpr = p.dpr;
    if (this.atlasDpr !== dpr) this.resetAtlas(dpr);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    if (p.blood) gl.clearColor(9 / 255, 9 / 255, 9 / 255, 1);
    else gl.clearColor(159 / 255, 220 / 255, 247 / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform2f(this.uViewport, p.cssW, p.cssH);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.uTex, 0);

    // Glitch slice setup (Blood Mode only, zero FBO copy!)
    const glitchOn = p.blood && p.glitchStrength > 0.01;
    gl.uniform1f(this.uGlitchActive, glitchOn ? 1 : 0);
    if (glitchOn) {
      let state = p.glitchSeed >>> 0 || 1;
      const rnd = (): number => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
      };
      for (let i = 0; i < 5; i++) {
        const y0 = rnd() * p.cssH * 0.9;
        const h = Math.max(4, (0.012 + rnd() * 0.04) * p.cssH);
        const shift = (rnd() * 2 - 1) * p.glitchStrength * p.cssW * 0.048;
        this.glitchUniform[i * 4] = y0;
        this.glitchUniform[i * 4 + 1] = y0 + h;
        this.glitchUniform[i * 4 + 2] = shift;
        this.glitchUniform[i * 4 + 3] = 1;
      }
      gl.uniform4fv(this.uGlitchBands, this.glitchUniform);
    }

    const gy = p.tWorld.sy(GROUND_Y);
    const fitScale = computeGlobalFit(p.cssW, p.cssH).scale;
    const detailZoom = clamp(p.tWorld.scale / Math.max(0.001, fitScale), 0.55, 3.2);
    const ox = p.tWorld.sx(0);
    const skyClipBot = clamp(gy + 2, 0, p.cssH);

    // Prepare fast zero-branch textured shader for background/ground passes.
    const fastProg = !glitchOn ? this.fastTexProgram : null;
    if (fastProg) {
      gl.useProgram(fastProg);
      gl.uniform2f(this.uFastViewport, p.cssW, p.cssH);
      gl.uniform1i(this.uFastTex, 0);
    }

    // ---- Pass 1: Sky background (opaque, clipped above ground, zero-branch shader) ----
    const refHy = Number.isFinite(p.sceneryView.refHorizonY)
      ? p.sceneryView.refHorizonY
      : p.horizonY;
    const scenery = getSceneryCanvases(p.cssW, p.cssH, refHy, p.flipped, p.blood);
    if (scenery && skyClipBot > 0) {
      this.skySource = this.syncTexture(this.skyTex, scenery.sky, this.skySource);
      gl.disable(gl.BLEND);
      this.pushRaw(
        p.cssW * 0.5,
        skyClipBot * 0.5,
        p.cssW,
        skyClipBot,
        1,
        0,
        0,
        0,
        1,
        skyClipBot / Math.max(1, p.cssH),
        0,
        MODE_TEX,
        1,
        1,
        1,
        1,
      );
      this.flushBatch(this.skyTex);
      gl.enable(gl.BLEND);
    }

    // ---- Pass 2: Sun/Clouds or Blood Moon/Ripples (1 draw call with atlasTex) ----
    if (fastProg) gl.useProgram(this.program);
    if (p.blood) {
      this.emitBloodMoonAndRipples(p, refHy);
    } else {
      this.emitNormalSunAndClouds(p, refHy);
    }
    this.flushBatch(this.atlasTex);

    // ---- Pass 3: Foreground Scenery (clipped vertically to non-empty hill/skyline band) ----
    if (scenery && skyClipBot > 0) {
      this.fgSource = this.syncTexture(this.fgTex, scenery.fg, this.fgSource);
      const zoom = clamp(p.sceneryView.zoom, 0.1, 20);
      const bgZoom = Math.max(1, 1 + (zoom - 1) * 0.35);
      const maxPan = (bgZoom - 1) * p.cssW * 0.5;
      const shakeX = p.sceneryView.shakeX ?? 0;
      const rawPanX = -p.sceneryView.camX * p.sceneryView.baseScale * 0.15 * bgZoom + shakeX;
      const panX = maxPan > 0 ? clamp(rawPanX, -maxPan, maxPan) : 0;
      const fgW = p.cssW * bgZoom;
      const fgH = p.cssH * bgZoom;
      const fgCx = p.cssW * 0.5 + panX;
      const fgCy = p.horizonY + (p.cssH * 0.5 - refHy) * bgZoom;
      const fgTop = fgCy - fgH * 0.5;
      const fgBot = fgCy + fgH * 0.5;
      // Hills/skyline never rise more than ~180 CSS px above horizonY in fg canvas.
      const fgContentTop = p.horizonY - 190 * bgZoom;
      const clipTop = Math.max(0, fgTop, fgContentTop);
      const clipBot = Math.min(skyClipBot, fgBot);
      if (clipBot > clipTop) {
        if (fastProg) gl.useProgram(fastProg);
        const v0 = (clipTop - fgTop) / fgH;
        const v1 = (clipBot - fgTop) / fgH;
        this.pushRaw(
          fgCx,
          (clipTop + clipBot) * 0.5,
          fgW,
          clipBot - clipTop,
          1,
          0,
          0,
          v0,
          1,
          v1,
          0,
          MODE_TEX,
          1,
          1,
          1,
          1,
        );
        this.flushBatch(this.fgTex);
      }
    }

    // ---- Pass 4: Opaque tiled soil texture (zero-branch shader, no blend) ----
    let groundStripTop = 0;
    let groundStripH = 0;
    if (gy <= p.cssH + 40) {
      const groundTile = getGroundTileCanvas(p.blood);
      const topY = Math.max(0, gy);
      const patternTop = gy + 22 * detailZoom;
      if (groundTile) {
        this.groundSource = this.syncTexture(this.groundTex, groundTile.canvas, this.groundSource);
        const stripBot = Math.min(p.cssH, Math.max(topY, patternTop + 1));
        if (stripBot > topY) {
          groundStripTop = topY;
          groundStripH = stripBot - topY;
        }
        const tileStartY = Math.max(0, patternTop);
        if (tileStartY < p.cssH) {
          if (fastProg) gl.useProgram(fastProg);
          gl.disable(gl.BLEND);
          const tileW = GROUND_TILE_W * detailZoom;
          const tileH = GROUND_TILE_H * detailZoom;
          const ph = p.cssH - tileStartY;
          const u0 = -ox / tileW;
          const u1 = (p.cssW - ox) / tileW;
          const v0 = (tileStartY - patternTop) / tileH;
          const v1 = v0 + ph / tileH;
          this.pushRaw(
            p.cssW * 0.5,
            tileStartY + ph * 0.5,
            p.cssW,
            ph,
            1,
            0,
            u0,
            v0,
            u1,
            v1,
            0,
            MODE_TEX,
            1,
            1,
            1,
            1,
          );
          this.flushBatch(this.groundTex);
          gl.enable(gl.BLEND);
        }
      } else if (topY < p.cssH) {
        groundStripTop = topY;
        groundStripH = p.cssH - topY;
      }
    }

    // ---- Pass 5: Everything else in ONE unified atlas+SDF instanced batch! ----
    if (fastProg) gl.useProgram(this.program);
    if (groundStripH > 0) {
      const baseCol = parseColor01(p.blood ? BLOOD_COLORS.ground : "#8a5a3b");
      this.pushRect(0, groundStripTop, p.cssW, groundStripH, baseCol);
    }
    // 5a) Ground lip & swaying grass
    if (gy <= p.cssH + 40) {
      this.emitGroundLipAndGrass(p.cssW, p.cssH, gy, ox, detailZoom, p.time, p.blood);
    }

    // 5b) World content (preview OR live game)
    if (p.previewActive) {
      if (p.previewLayout && p.previewTransform && p.previewBodyRows) {
        this.emitPreviewBodies(
          p.previewBodyRows,
          p.previewTransform,
          p.cssW,
          p.cssH,
          p.blood,
          dpr,
          p.time,
        );
        this.emitPreviewSpawns(
          p.previewLayout,
          p.previewTransform,
          p.previewSlot ?? "central",
          p.blood,
        );
      }
    } else if (p.frame && p.frame.hasData && !p.lobbyOnly) {
      this.emitFrameBodies(p.frame, p.tWorld, p.cssW, p.cssH, p.blood, p.ghostTeam, dpr, p.time);
      this.emitFrameCharacters(p.frame, p.tWorld, p.blood, dpr);
      this.emitFrameLauncher(p.frame, p.tWorld, p.blood, dpr);
      this.emitAimAndTraj(p.frame, p.tWorld, p.cssW, p.blood, dpr);
      this.emitBullets(p.bullets, p.tWorld, p.nowMs, p.time, p.blood, dpr);
      this.emitFx(p.fx, p.tWorld, p.blood, dpr);
    } else {
      this.emitFx(p.fx, p.tUnflipped, p.blood, dpr);
    }

    // 5c) Tap ripples
    if (p.tapRipples.length > 0) {
      const ripCol = parseColor01(p.blood ? "#ff4057" : "#ffcc01");
      const maxAlpha = p.blood ? 0.85 : 0.9;
      for (let i = 0; i < p.tapRipples.length; i++) {
        const rip = p.tapRipples[i]!;
        const k = 1 - Math.max(0, rip.life) / rip.maxLife;
        const r = 14 + k * 46;
        this.pushRing(rip.x, rip.y, r, r, 4, ripCol, (1 - k) * maxAlpha);
      }
    }

    // 5d) Blood Mode glitch crimson tint scan bars
    if (glitchOn) {
      const tint = parseColor01("#ff4057");
      for (let i = 0; i < 5; i += 2) {
        const y0 = this.glitchUniform[i * 4]!;
        const h = this.glitchUniform[i * 4 + 1]! - y0;
        this.pushRect(0, y0, p.cssW, Math.max(1, h * 0.22), tint, 0.16 * p.glitchStrength);
      }
    }

    this.flushBatch(this.atlasTex);
    gl.bindVertexArray(null);
  }

  private emitNormalSunAndClouds(p: WebGLWorldRenderParams, refHy: number): void {
    const w = p.cssW;
    const h = p.cssH;
    const camX = p.sceneryView.camX;
    const baseScale = p.sceneryView.baseScale;
    const shakeX = p.sceneryView.shakeX ?? 0;

    const sunR = clamp(w * 0.042, 30, 82);
    const sunPanX = clamp(-camX * baseScale * 0.06, -w * 0.1, w * 0.1) + shakeX * 0.25;
    const sunBaseX = (p.flipped ? 0.2 : 0.8) * w;
    const sunX = clamp(sunBaseX + sunPanX, sunR * 1.4, w - sunR * 1.4);
    const sunBaseY = Math.max(66, Math.min(h * 0.22, 168));
    const sunShiftY = clamp((p.horizonY - refHy) * 0.06, -h * 0.05, h * 0.1);
    const sunY = clamp(sunBaseY + sunShiftY, Math.max(52, sunR + 14), h * 0.38);
    this.pushCircle(sunX, sunY, sunR * 1.7, sunR * 1.7, parseColor01("rgba(255,244,180,0.28)"));
    this.pushCircle(sunX, sunY, sunR * 1.28, sunR * 1.28, parseColor01("rgba(255,236,140,0.42)"));
    this.pushCircle(sunX, sunY, sunR, sunR, parseColor01("#ffe066"));
    this.pushCircle(
      sunX - sunR * 0.25,
      sunY - sunR * 0.25,
      sunR * 0.55,
      sunR * 0.55,
      parseColor01("#fff3ad"),
    );

    const cloudSlot = this.getCloudSlot(p.dpr);
    if (!cloudSlot) return;
    const cloudPanX = clamp(-camX * baseScale * 0.09, -w * 0.18, w * 0.18) + shakeX * 0.35;
    const cloudShiftY = clamp((p.horizonY - refHy) * 0.12, -h * 0.08, h * 0.12);
    const skyBand = Math.min(h * 0.85, Math.max(refHy, h * 0.55));
    const drift = (p.time * 6) % (w + 320);
    const clouds: ReadonlyArray<readonly [number, number, number, number]> = [
      [((w * 0.12 + drift) % (w + 320)) - 160, Math.max(58, skyBand * 0.17), 0.9, 0.9],
      [w * 0.42 - ((drift * 0.35) % 200), Math.max(96, skyBand * 0.29), 0.72, 0.82],
      [w * 0.64 + ((drift * 0.2) % 160), Math.max(48, skyBand * 0.12), 0.55, 0.75],
      [w * 0.25 - ((drift * 0.15) % 120), Math.max(132, skyBand * 0.4), 0.6, 0.68],
      [w * 0.9 - ((drift * 0.25) % 160), Math.max(140, skyBand * 0.37), 0.5, 0.62],
    ];
    for (let i = 0; i < clouds.length; i++) {
      const c = clouds[i]!;
      const rawX = p.flipped ? w - c[0] : c[0];
      const cx = rawX + cloudPanX;
      const cy = c[1] + cloudShiftY - cloudSlot.drawH * 0.15 * c[2];
      this.pushSprite(
        cloudSlot,
        cx,
        cy,
        cloudSlot.drawW * c[2],
        cloudSlot.drawH * c[2],
        1,
        0,
        p.flipped,
        false,
        c[3],
      );
    }
  }

  private emitBloodMoonAndRipples(p: WebGLWorldRenderParams, refHy: number): void {
    const w = p.cssW;
    const h = p.cssH;
    const camX = p.sceneryView.camX;
    const baseScale = p.sceneryView.baseScale;
    const shakeX = p.sceneryView.shakeX ?? 0;
    const moonD = clamp(w * 0.088, 68, 168);
    const panX = clamp(-camX * baseScale * 0.06, -w * 0.1, w * 0.1) + shakeX * 0.25;
    const baseX = (p.flipped ? 0.18 : 0.82) * w;
    const moonX = clamp(baseX + panX, moonD * 0.6, w - moonD * 0.6);
    const baseY = Math.max(66, Math.min(h * 0.22, 168));
    const shiftY = clamp((p.horizonY - refHy) * 0.06, -h * 0.05, h * 0.1);
    const moonY = clamp(baseY + shiftY, Math.max(52, moonD * 0.55), h * 0.38);

    const glowSlot = this.getGlowSlot(BLOOD_COLORS.red, p.dpr);
    if (glowSlot) {
      this.pushSprite(glowSlot, moonX, moonY, moonD * 2.5, moonD * 2.5, 1, 0, false, false, 0.55);
    }
    this.pushRing(
      moonX,
      moonY,
      moonD * 0.62,
      moonD * 0.62,
      2,
      parseColor01(BLOOD_COLORS.red),
      0.42,
    );
    const orbSlot = this.getOrbSlot(0, p.dpr);
    if (orbSlot) {
      this.pushSprite(orbSlot, moonX, moonY, moonD, moonD, 1, 0, false, false, 1);
    }

    const ripples = p.bloodRipples;
    if (ripples && ripples.length > 0) {
      const c1 = parseColor01("#8f1c2b");
      const c2 = parseColor01("rgba(220,31,58,0.45)");
      const kScale = clamp(w / 1920, 0.62, 1.1);
      for (let i = 0; i < ripples.length; i++) {
        const rp = ripples[i]!;
        if (rp.alpha <= 0.01 || rp.radius <= 0) continue;
        const cx = rp.x * w;
        const cy = rp.y * h;
        const rx = rp.radius * kScale;
        const ry = rx * 0.36;
        this.pushRing(cx, cy, rx, ry, Math.max(2, rx * 0.012), c1, rp.alpha);
        this.pushRing(cx, cy, rx * 0.76, ry * 0.76, Math.max(1, rx * 0.005), c2, rp.alpha);
      }
    }
  }

  private emitGroundLipAndGrass(
    w: number,
    h: number,
    gy: number,
    ox: number,
    d: number,
    time: number,
    blood: boolean,
  ): void {
    const lipTop = gy - 3 * d;
    if (blood) {
      const lipH = clamp(Math.min(w, h) * 0.006, 5, 10) * d;
      this.pushRect(0, lipTop, w, lipH, parseColor01("#0a0809"));
      this.pushRect(0, lipTop, w, Math.max(2, lipH * 0.32), parseColor01(BLOOD_COLORS.red));
      this.pushRect(0, lipTop + lipH - 4 * d, w, 5 * d, parseColor01("rgba(255,64,87,0.18)"));
      return;
    }
    const lipH = clamp(Math.min(w, h) * 0.01, 10, 18) * d;
    this.pushRect(0, lipTop, w, lipH, parseColor01("#7fc45a"));
    this.pushRect(0, lipTop + lipH - 3 * d, w, 4 * d, parseColor01("#5fa33f"));

    const tPhase = time * 1.6;
    const span = GROUND_TILE_W * d;
    const gkStart = Math.floor((0 - ox) / span) - 1;
    const gkEnd = Math.ceil((w - ox) / span) + 1;
    const bladeW = 6 * d;
    const bladeH = 8 * d;
    const col0 = parseColor01("#6db24b");
    const col1 = parseColor01("#93d86c");
    for (let k = gkStart; k <= gkEnd; k++) {
      for (let i = 0; i < 24; i++) {
        const baseX = ox + k * span + (((i * 241 + 13) % 1000) / 1000) * span;
        if (baseX + bladeW < -10 || baseX > w + 10) continue;
        const swayRatio = (Math.sin(tPhase + k * 0.7 + i * 0.7) * 1.6 * d) / Math.max(1, bladeW);
        const c = (i & 1) === 0 ? col0 : col1;
        this.pushRaw(
          baseX + bladeW * 0.5,
          gy + 1 * d - bladeH * 0.5,
          bladeW,
          bladeH,
          1,
          0,
          0,
          0,
          1,
          1,
          clamp(swayRatio, -0.45, 0.45),
          MODE_GRASS,
          c[0],
          c[1],
          c[2],
          c[3],
        );
      }
    }
  }

  private emitOneBlock(
    id: number,
    wx: number,
    wy: number,
    angle: number,
    worldW: number,
    worldH: number,
    shape: number,
    mat: number,
    hpFrac: number,
    flags: number,
    team: number,
    t: ViewTransform,
    cssW: number,
    cssH: number,
    blood: boolean,
    dpr: number,
    time: number,
    alpha: number,
  ): void {
    const sx = t.sx(wx);
    const sy = t.sy(wy);
    const wpx = worldW * t.scale;
    const hpx = worldH * t.scale;
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(wpx)) return;
    const cullR = (shape === 1 ? wpx : Math.hypot(wpx, hpx) * 0.5) + 8;
    if (sx + cullR < 0 || sx - cullR > cssW || sy + cullR < 0 || sy - cullR > cssH) return;

    const slot = this.getBlockSlot(
      id,
      worldW,
      worldH,
      shape,
      mat,
      hpFrac,
      flags,
      team,
      blood,
      dpr,
      time,
    );
    if (!slot) return;
    const desiredW = shape === 1 ? wpx * 2 : wpx;
    const desiredH = shape === 1 ? hpx * 2 : hpx;
    const dw = slot.drawW * (desiredW / Math.max(0.5, slot.baseW));
    const dh = slot.drawH * (desiredH / Math.max(0.5, slot.baseH));
    let cosA = 1;
    let sinA = 0;
    if (Math.abs(angle) >= 0.05) {
      const rad = (-angle * Math.PI) / 180;
      cosA = Math.cos(rad);
      sinA = Math.sin(rad);
    }
    this.pushSprite(slot, sx, sy, dw, dh, cosA, sinA, false, false, alpha);
  }

  private emitFrameBodies(
    frame: LiveFrame,
    t: ViewTransform,
    cssW: number,
    cssH: number,
    blood: boolean,
    ghostTeam: number | null,
    dpr: number,
    time: number,
  ): void {
    const buf = frame.buf;
    const off = frame.bodiesOff;
    const count = frame.bodyCount;
    const hasGhost = ghostTeam === 0 || ghostTeam === 1;
    let ghostCount = 0;

    for (let i = 0; i < count; i++) {
      const o = off + i * BODY_STRIDE;
      const team = Math.round(buf[o + 10]!);
      if (hasGhost && team === ghostTeam) {
        if (ghostCount < this.ghostOffsets.length) this.ghostOffsets[ghostCount++] = o;
        continue;
      }
      this.emitOneBlock(
        Math.round(buf[o]!),
        buf[o + 1]!,
        buf[o + 2]!,
        buf[o + 3]!,
        buf[o + 4]!,
        buf[o + 5]!,
        Math.round(buf[o + 6]!),
        clamp(Math.round(buf[o + 7]!), 0, 8),
        clamp(buf[o + 8]!, 0, 1),
        Math.round(buf[o + 9]!),
        team,
        t,
        cssW,
        cssH,
        blood,
        dpr,
        time,
        1,
      );
    }

    for (let gi = 0; gi < ghostCount; gi++) {
      const o = this.ghostOffsets[gi]!;
      this.emitOneBlock(
        Math.round(buf[o]!),
        buf[o + 1]!,
        buf[o + 2]!,
        buf[o + 3]!,
        buf[o + 4]!,
        buf[o + 5]!,
        Math.round(buf[o + 6]!),
        clamp(Math.round(buf[o + 7]!), 0, 8),
        clamp(buf[o + 8]!, 0, 1),
        Math.round(buf[o + 9]!),
        Math.round(buf[o + 10]!),
        t,
        cssW,
        cssH,
        blood,
        dpr,
        time,
        GHOST_ALPHA,
      );
    }
  }

  private emitPreviewBodies(
    rows: readonly (readonly number[])[],
    t: ViewTransform,
    cssW: number,
    cssH: number,
    blood: boolean,
    dpr: number,
    time: number,
  ): void {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      if (r.length < 10) continue;
      this.emitOneBlock(
        Math.round(r[0]!),
        r[1]!,
        r[2]!,
        r[3]!,
        r[4]!,
        r[5]!,
        Math.round(r[6]!),
        clamp(Math.round(r[7]!), 0, 8),
        clamp(r[8]!, 0, 1),
        Math.round(r[9]!),
        r.length >= 11 ? Math.round(r[10]!) : -1,
        t,
        cssW,
        cssH,
        blood,
        dpr,
        time,
        1,
      );
    }
  }

  private emitPreviewSpawns(
    layout: PreviewLayout,
    t: ViewTransform,
    slot: LayoutSlot,
    blood: boolean,
  ): void {
    const spawns = layout.spawnPoints ?? [];
    if (spawns.length === 0) return;
    const isWhite = slot === "teamA";
    const fillHex = blood
      ? isWhite
        ? BLOOD_COLORS.offwhite
        : BLOOD_COLORS.redBright
      : isWhite
        ? "#f7f3ea"
        : slot === "teamB"
          ? "#d21f33"
          : "#d9a520";
    const strokeHex = blood
      ? isWhite
        ? BLOOD_COLORS.offwhite
        : BLOOD_COLORS.redBright
      : isWhite
        ? "#232a33"
        : slot === "teamB"
          ? "#d21f33"
          : "#d9a520";
    const dotHex = blood ? strokeHex : isWhite ? "#232a33" : strokeHex;
    const fillCol = parseColor01(fillHex);
    const strokeCol = parseColor01(strokeHex);
    const dotCol = parseColor01(dotHex);
    const fillA = blood ? 0.32 : isWhite ? 0.82 : 0.24;
    const strokeA = blood ? 0.9 : 0.92;
    const r = Math.max(3, 0.42 * t.scale);
    const lw = Math.max(1.4, 0.11 * t.scale);
    const dr = Math.max(1.5, r * 0.34);
    for (let i = 0; i < spawns.length; i++) {
      const sp = spawns[i]!;
      const sx = t.sx(Number(sp.x) || 0);
      const sy = t.sy(GROUND_Y + (Number(sp.y) || 0));
      this.pushCircle(sx, sy, r, r, fillCol, fillA);
      this.pushRing(sx, sy, r, r, lw, strokeCol, strokeA);
      this.pushCircle(sx, sy, dr, dr, dotCol, 0.95);
    }
  }

  private emitFrameCharacters(
    frame: LiveFrame,
    t: ViewTransform,
    blood: boolean,
    dpr: number,
  ): void {
    const buf = frame.buf;
    const off = frame.charsOff;
    const count = frame.charCount;
    const activeTeam = frame.activeTeam;
    const shadowCol = parseColor01(blood ? "rgba(0,0,0,0.5)" : "rgba(20,30,25,0.2)");
    const scale = t.scale;

    for (let i = 0; i < count; i++) {
      const o = off + i * CHAR_STRIDE;
      const ci = clamp(Math.round(buf[o]!), 0, 8);
      const ch = CHARACTERS[ci]!;
      const wx = buf[o + 1]!;
      const wy = buf[o + 2]!;
      const angle = buf[o + 3]!;
      const facing = buf[o + 4]! >= 0 ? 1 : -1;
      const stateIdx = clamp(Math.round(buf[o + 5]!), 0, 9);
      const team = Math.round(buf[o + 6]!);
      const active = buf[o + 7]! !== 0 || (team === activeTeam && frame.activeCharId === ch.id);
      const px = t.sx(wx);
      const footWorldY = wy - ch.height * 0.5;
      const footY = t.sy(footWorldY);

      if (stateIdx === 4) {
        const gSlot = this.getGravestoneSlot(blood, dpr);
        if (gSlot) {
          const gScale = scale / gSlot.baseH;
          const gw = gSlot.drawW * gScale;
          const gh = gSlot.drawH * gScale;
          // Foot anchor was baked at y = 0.86 * cssH -> center is 0.36 * gh above footY
          this.pushSprite(gSlot, px, footY - gh * 0.36, gw, gh, 1, 0, false, false, 1);
        }
        continue;
      }

      const hDraw = ch.height * CHAR_VISUAL_SCALE;
      const centerY = t.sy(footWorldY + hDraw * 0.5);
      // Ground shadow
      this.pushCircle(
        px,
        footY + 0.02 * scale,
        Math.max(3, ch.width * 0.56 * CHAR_VISUAL_SCALE * scale),
        Math.max(2, 0.18 * scale),
        shadowCol,
      );

      const cSlot = this.getCharAtlasSlot(ci, team, stateIdx, blood, active, dpr);
      if (!cSlot) continue;
      const pxH = Math.max(8, hDraw * scale);
      const sc = pxH / cSlot.baseH;
      const dw = cSlot.drawW * sc;
      const dh = cSlot.drawH * sc;
      let cosA = 1;
      let sinA = 0;
      if (Math.abs(angle) >= 0.1) {
        const rad = (-angle * Math.PI) / 180;
        cosA = Math.cos(rad);
        sinA = Math.sin(rad);
      }
      this.pushSprite(cSlot, px, centerY, dw, dh, cosA, sinA, facing < 0, false, 1);
    }
  }

  private emitFrameLauncher(frame: LiveFrame, t: ViewTransform, blood: boolean, dpr: number): void {
    if (!frame.aimVisible) return;
    const angle = frame.aimAngle;
    const rad = (angle * Math.PI) / 180;
    const activeTeam = frame.activeTeam;
    let weaponId = frame.weaponId;
    let ax = frame.aimX - Math.cos(rad) * 0.4;
    let ay = frame.aimY - Math.sin(rad) * 0.3;
    const buf = frame.buf;
    for (let i = 0; i < frame.charCount; i++) {
      const o = frame.charsOff + i * CHAR_STRIDE;
      const ci = clamp(Math.round(buf[o]!), 0, 8);
      const team = Math.round(buf[o + 6]!);
      const active =
        buf[o + 7]! !== 0 || (team === activeTeam && frame.activeCharId === CHAR_IDS[ci]);
      if (!active) continue;
      const ch = CHARACTERS[ci]!;
      const facing = buf[o + 4]! >= 0 ? 1 : -1;
      if (!weaponId) weaponId = ch.defaultWeapon;
      const footWorldY = buf[o + 2]! - ch.height * 0.5;
      const hDraw = ch.height * CHAR_VISUAL_SCALE;
      ax = buf[o + 1]! + Math.cos(rad) * 0.55 + facing * 0.06;
      ay = footWorldY + hDraw * 0.62 + Math.sin(rad) * 0.35;
      break;
    }
    if (!weaponId) weaponId = "flamingo";
    const slot = this.getLauncherSlot(weaponId, blood, dpr);
    if (!slot) return;
    const sc = t.scale / slot.baseH;
    const cosA = Math.cos(-rad);
    const sinA = Math.sin(-rad);
    const flipY = Math.cos(rad) < 0;
    this.pushSprite(
      slot,
      t.sx(ax),
      t.sy(ay),
      slot.drawW * sc,
      slot.drawH * sc,
      cosA,
      sinA,
      false,
      flipY,
      1,
    );
  }

  private emitAimAndTraj(
    frame: LiveFrame,
    t: ViewTransform,
    cssW: number,
    blood: boolean,
    dpr: number,
  ): void {
    if (!frame.aimVisible) return;
    const team = frame.activeTeam === 1 ? 1 : 0;
    const dotR = trajectoryDotRadius(cssW);
    const dotCount = layoutTrajectoryBin(
      frame.buf,
      frame.trajOff,
      frame.trajCount,
      t,
      dotR,
      this.trajDots,
    );
    const outline = trajectoryDotOutline(dotR);

    if (dotCount > 0) {
      const fillCol = parseColor01(
        blood ? (team === 0 ? BLOOD_COLORS.offwhite : BLOOD_COLORS.red) : TEAM_COLORS[team]!,
      );
      const casingCol = parseColor01(
        blood
          ? team === 0
            ? "#0a0a0a"
            : "rgba(244,240,234,0.92)"
          : team === 0
            ? "#232a33"
            : "#ffffff",
      );
      const outerR = dotR + outline * 0.5;
      const innerR = Math.max(0.8, dotR - outline * 0.5);
      for (let i = 0; i < dotCount; i++) {
        const dx = this.trajDots[i * 2]!;
        const dy = this.trajDots[i * 2 + 1]!;
        this.pushCircle(dx, dy, outerR, outerR, casingCol);
        this.pushCircle(dx, dy, innerR, innerR, fillCol);
      }
    }

    const rad = (frame.aimAngle * Math.PI) / 180;
    const originX = frame.aimX;
    const originY = frame.aimY;
    const len = 3.6 + clamp(frame.aimPower, 0, 1) * 6.2;
    const x0 = t.sx(originX);
    const y0 = t.sy(originY);
    const x1 = t.sx(originX - Math.cos(rad) * len);
    const y1 = t.sy(originY - Math.sin(rad) * len);
    const scaleK = clamp(t.scale / 14, 0.7, 1.4);

    if (blood) {
      const accentHex = bloodTeamColor(team);
      const accent = parseColor01(accentHex);
      const black = parseColor01("#050505");
      const offwhite = parseColor01(BLOOD_COLORS.offwhite);
      this.pushCapsule(x0, y0, x1, y1, 11 * scaleK, black);
      this.pushCapsule(x0, y0, x1, y1, 8 * scaleK, offwhite);
      this.pushCapsule(x0, y0, x1, y1, 5.4 * scaleK, accent);
      // Fork anchor ring
      this.pushCircle(x0, y0, 9 * scaleK, 9 * scaleK, parseColor01("rgba(227,225,221,0.85)"));
      this.pushRing(x0, y0, 9 * scaleK, 9 * scaleK, 3 * scaleK, black);
      // Pull knob + glow
      const knobR = 12 * scaleK;
      const glowSlot = this.getGlowSlot(accentHex, dpr);
      if (glowSlot) {
        this.pushSprite(glowSlot, x1, y1, knobR * 5, knobR * 5, 1, 0, false, false, 0.55);
      }
      this.pushCircle(x1, y1, knobR + 3 * scaleK, knobR + 3 * scaleK, black);
      this.pushCircle(x1, y1, knobR, knobR, accent);
      this.pushRing(x1, y1, knobR * 0.5, knobR * 0.5, 2.2 * scaleK, WHITE_RGBA);
      this.pushCircle(x1, y1, knobR * 0.24, knobR * 0.24, WHITE_RGBA);
    } else {
      const color = parseColor01(TEAM_COLORS[team]!);
      const ink = parseColor01("#1d2a33");
      this.pushCapsule(x0, y0, x1, y1, 11 * scaleK, ink);
      this.pushCapsule(x0, y0, x1, y1, 8 * scaleK, WHITE_RGBA);
      this.pushCapsule(x0, y0, x1, y1, 5.4 * scaleK, color);
      this.pushCircle(
        x0,
        y0,
        9 * scaleK,
        9 * scaleK,
        parseColor01(team === 0 ? "rgba(255,250,240,0.9)" : "rgba(255,255,255,0.78)"),
      );
      this.pushRing(x0, y0, 9 * scaleK, 9 * scaleK, 3 * scaleK, ink);
      const knobR = 12 * scaleK;
      this.pushCircle(x1, y1, knobR + 4 * scaleK, knobR + 4 * scaleK, ink);
      this.pushCircle(x1, y1, knobR + 2 * scaleK, knobR + 2 * scaleK, WHITE_RGBA);
      this.pushCircle(x1, y1, knobR, knobR, color);
      this.pushCircle(
        x1,
        y1,
        knobR * 0.42,
        knobR * 0.42,
        parseColor01(team === 0 ? "#232a33" : "#ffffff"),
      );
    }
  }

  private emitBullets(
    records: ReadonlyArray<BulletRenderItem>,
    t: ViewTransform,
    nowMs: number,
    nowTime: number,
    blood: boolean,
    dpr: number,
  ): void {
    if (records.length === 0) return;
    const sf = clamp(t.scale / 14, 0.62, 1.5);
    const palette = blood ? BLOOD_BULLET_COLORS : BULLET_COLORS;
    const boostCol = parseColor01(blood ? BLOOD_COLORS.redBright : "#ffcc01");
    const boostInner = parseColor01(blood ? "rgba(255,225,225,0.8)" : "rgba(255,255,255,0.85)");

    for (let bi = 0; bi < records.length; bi++) {
      const rec = records[bi]!;
      const u = clamp((nowMs - rec.start) / rec.interpMs, 0, 1);
      const x = rec.fromX + (rec.toX - rec.fromX) * u;
      const y = rec.fromY + (rec.toY - rec.fromY) * u;
      // Shortest-angle delta
      let da = ((rec.toAngle - rec.fromAngle + 540) % 360) - 180;
      if (da < -180) da += 360;
      const ang = rec.fromAngle + da * u;
      const col = parseColor01(palette[rec.kind] ?? "#ffffff");
      const trail = rec.trail;

      for (let i = 0; i < trail.length - 1; i++) {
        const pt = trail[i]!;
        const k = (i + 1) / trail.length;
        const r = (1.6 + k * 3.2) * sf;
        this.pushCircle(t.sx(pt.x), t.sy(pt.y), r, r, col, 0.1 + k * 0.28);
      }
      const sx = t.sx(x);
      const sy = t.sy(y);
      if (trail.length > 1) {
        const prev = trail[trail.length - 2]!;
        this.pushCapsule(t.sx(prev.x), t.sy(prev.y), sx, sy, 3 * sf, col, 0.22);
      }
      if (rec.boosted) {
        for (let i = 0; i < trail.length; i++) {
          const pt = trail[i]!;
          const k = (i + 1) / trail.length;
          const wob = Math.sin(nowTime * 10 + i * 1.9) * 4 * sf;
          const px = t.sx(pt.x) + wob;
          const py = t.sy(pt.y) - Math.cos(nowTime * 8 + i) * 4 * sf;
          const r1 = (1.5 + k * 2.2) * sf;
          this.pushCircle(px, py, r1, r1, boostCol, blood ? 0.4 + k * 0.5 : 0.35 + k * 0.55);
          if ((i & 1) === 0) {
            const r2 = (0.7 + k) * sf;
            this.pushCircle(px, py, r2, r2, boostInner);
          }
        }
        const rad = bulletVisualRadius(rec.kind, rec.scale, t.scale);
        if (blood) {
          this.pushCircle(sx, sy, rad * 1.45, rad * 1.45, parseColor01(BLOOD_COLORS.red), 0.25);
          this.pushRing(sx, sy, rad * 1.5, rad * 1.5, Math.max(2, 2.4 * sf), boostCol, 0.95);
          const spA = parseColor01(BLOOD_COLORS.redText);
          const spB = parseColor01(BLOOD_COLORS.offwhite);
          for (let j = 0; j < 3; j++) {
            const a = nowTime * 5 + (j * Math.PI * 2) / 3;
            const sr = 2.4 * sf;
            this.pushCircle(
              sx + Math.cos(a) * rad * 1.62,
              sy + Math.sin(a) * rad * 1.62,
              sr,
              sr,
              (j & 1) === 0 ? spA : spB,
            );
          }
        } else {
          this.pushCircle(sx, sy, rad * 1.32, rad * 1.32, parseColor01("rgba(255,204,1,0.2)"));
          const spCol = parseColor01("#ffe066");
          for (let j = 0; j < 3; j++) {
            const a = nowTime * 5 + (j * Math.PI * 2) / 3;
            const sr = 2.6 * sf;
            this.pushCircle(
              sx + Math.cos(a) * rad * 1.35,
              sy + Math.sin(a) * rad * 1.35,
              sr,
              sr,
              spCol,
            );
          }
        }
      }

      const bSlot = this.getBulletSlot(rec.kind, blood, dpr);
      if (!bSlot) continue;
      const visualR = bulletVisualRadius(rec.kind, rec.scale, t.scale);
      const sc = visualR / bSlot.baseW;
      const radAng = (-ang * Math.PI) / 180;
      const flipY =
        (rec.kind === 9 || rec.kind === 11 || rec.kind === 14) &&
        (() => {
          const normDeg = ((ang % 360) + 360) % 360;
          return normDeg > 90 && normDeg < 270;
        })();
      this.pushSprite(
        bSlot,
        sx,
        sy,
        bSlot.drawW * sc,
        bSlot.drawH * sc,
        Math.cos(radAng),
        Math.sin(radAng),
        false,
        flipY,
        1,
      );
    }
  }

  private emitFx(fx: FxSystem, t: ViewTransform, blood: boolean, dpr: number): void {
    // 1. Puddles
    const puddles = fx.puddles;
    if (puddles.length > 0) {
      const cMain = parseColor01("#8f1c2b");
      const cDark = parseColor01("#5e0b17");
      const cSat = parseColor01("#a01d2f");
      for (let i = 0; i < puddles.length; i++) {
        const p = puddles[i]!;
        const alpha = clamp(p.life / 0.9, 0, 1) * 0.72;
        if (alpha <= 0.01) continue;
        const px = t.sx(p.x);
        const py = t.sy(p.y);
        const rx = Math.max(1.5, p.rx * t.scale);
        const ry = Math.max(1, p.ry * t.scale);
        this.pushCircle(px, py, rx, ry, cMain, alpha);
        this.pushCircle(px - rx * 0.16, py - ry * 0.08, rx * 0.52, ry * 0.56, cDark, alpha);
        for (let j = 0; j < 3; j++) {
          const a = rand01(p.seed + j * 7);
          const ox = (a * 2 - 1) * rx * 1.15;
          const oy = (rand01(p.seed + j * 11) * 2 - 1) * ry * 0.9;
          const sr = Math.max(1, ry * (0.24 + a * 0.2));
          this.pushCircle(px + ox, py + oy, sr, sr, cSat, alpha);
        }
      }
    }

    // 2. Shock rings
    const rings = fx.rings;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i]!;
      const k = 1 - Math.max(0, r.life) / r.maxLife;
      const rad = Math.max(1, (r.r0 + (r.r1 - r.r0) * (1 - (1 - k) * (1 - k))) * t.scale);
      const alpha = Math.max(0, 1 - k) * 0.9;
      if (alpha <= 0.01) continue;
      const colStr = blood ? (r.bloodColor ?? bloodRemapColor(r.color)) : r.color;
      const lw = Math.max(1, r.width * t.scale * (1 - k * 0.5));
      this.pushRing(t.sx(r.x), t.sy(r.y), rad, rad, lw, parseColor01(colStr), alpha);
    }

    // 3. Particles
    const particles = fx.particles;
    let starSlot: AtlasSlot | null = null;
    let dropSlot: AtlasSlot | null = null;
    for (let i = 0; i < particles.length; i++) {
      const pt = particles[i]!;
      const alpha = clamp(pt.life / (pt.maxLife * 0.55), 0, 1);
      if (alpha <= 0.01) continue;
      const colStr = blood ? (pt.bloodColor ?? bloodRemapColor(pt.color)) : pt.color;
      const col = parseColor01(colStr);
      const px = t.sx(pt.x);
      const py = t.sy(pt.y);
      const size = Math.max(0.6, pt.size * t.scale);
      if (pt.shape === "circle") {
        this.pushCircle(px, py, size, size, col, alpha);
      } else if (pt.shape === "square") {
        const c = Math.cos(pt.rot);
        const s = Math.sin(pt.rot);
        this.pushRaw(
          px,
          py,
          size * 2,
          size * 1.4,
          c,
          s,
          0,
          0,
          1,
          1,
          0,
          MODE_RECT,
          col[0],
          col[1],
          col[2],
          col[3] * alpha,
        );
      } else if (pt.shape === "confetti") {
        const c = Math.cos(pt.rot);
        const s = Math.sin(pt.rot);
        const sq = Math.max(0.25, Math.abs(Math.cos(pt.rot * 1.7)));
        this.pushRaw(
          px,
          py,
          size * 2,
          size * 2 * sq,
          c,
          s,
          0,
          0,
          1,
          1,
          0,
          MODE_RECT,
          col[0],
          col[1],
          col[2],
          col[3] * alpha,
        );
      } else if (pt.shape === "streak") {
        const dx = Math.cos(-pt.rot) * size * 9;
        const dy = Math.sin(-pt.rot) * size * 9;
        this.pushCapsule(px, py, px + dx, py + dy, Math.max(1.5, size * 4), col, alpha);
      } else if (pt.shape === "drop") {
        if (!dropSlot) dropSlot = this.getDropSlot(dpr);
        if (dropSlot) {
          const sc = size / dropSlot.baseW;
          const a = pt.rot + Math.PI * 0.5;
          this.pushSprite(
            dropSlot,
            px,
            py,
            dropSlot.drawW * sc,
            dropSlot.drawH * sc,
            Math.cos(a),
            Math.sin(a),
            false,
            false,
            alpha,
            col,
          );
        }
      } else {
        if (!starSlot) starSlot = this.getStarSlot(dpr);
        if (starSlot) {
          const sc = size / starSlot.baseW;
          this.pushSprite(
            starSlot,
            px,
            py,
            starSlot.drawW * sc,
            starSlot.drawH * sc,
            Math.cos(pt.rot),
            Math.sin(pt.rot),
            false,
            false,
            alpha,
            col,
          );
        }
      }
    }

    // 4. Halftone crimson explosion cores (Blood Mode)
    const cores = fx.cores;
    if (cores.length > 0) {
      const glowSlot = this.getGlowSlot(BLOOD_COLORS.redBright, dpr);
      for (let i = 0; i < cores.length; i++) {
        const c = cores[i]!;
        const k = 1 - Math.max(0, c.life) / c.maxLife;
        const grow = 1 - (1 - k) * (1 - k);
        const diameter = c.radius * 2 * t.scale * (0.72 + grow * 0.5);
        if (diameter < 2) continue;
        const px = t.sx(c.x);
        const py = t.sy(c.y);
        const alpha = clamp(1 - k * k, 0, 1);
        if (glowSlot) {
          this.pushSprite(
            glowSlot,
            px,
            py,
            diameter * 2.1,
            diameter * 2.1,
            1,
            0,
            false,
            false,
            alpha * 0.85,
          );
        }
        const orbSlot = this.getOrbSlot(c.variant, dpr);
        if (orbSlot) {
          this.pushSprite(orbSlot, px, py, diameter, diameter, 1, 0, false, false, alpha);
        }
      }
    }
  }
}
