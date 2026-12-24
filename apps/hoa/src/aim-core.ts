// Shared aim math and throttled aim sender for phone controller and big screen.

export interface AimUpdate {
  distance: number;
  degree: number;
  cancelled: boolean;
  touch: boolean;
}

export const CANCEL_DISTANCE = 20;

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// degree: compass-like launch angle CCW from +X (0 right, 90 up), [0, 360).
export function aimDegree(dx: number, dy: number): number {
  const deg = (Math.atan2(-dy, dx) * 180) / Math.PI;
  return round2(((deg % 360) + 360) % 360);
}

// Shortest signed delta from a to b in [-180, 180).
export function angleDelta(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

export function angleChanged(prevDeg: number, curDeg: number, threshold = 0.2): boolean {
  return Math.abs(angleDelta(prevDeg, curDeg)) > threshold;
}

export function computeAim(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  touch: boolean,
): AimUpdate {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const distance = round2(Math.hypot(dx, dy));
  // Pull-back slingshot: the shot launches opposite the drag vector.
  return {
    distance,
    degree: aimDegree(-dx, -dy),
    cancelled: distance < CANCEL_DISTANCE,
    touch,
  };
}

export interface AimThrottleOptions {
  minIntervalMs?: number;
  minDistDelta?: number;
  minAngleDelta?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}

// Rate-limited aim stream: immediate leading send, trailing scheduled update,
// and an immediate release flush (touch: false).
export class AimThrottle {
  private sendFn: (u: AimUpdate) => void;
  private minInterval: number;
  private minDistDelta: number;
  private minAngleDelta: number;
  private now: () => number;
  private setTimer: (fn: () => void, ms: number) => number;
  private clearTimer: (id: number) => void;
  private active = false;
  private x0 = 0;
  private y0 = 0;
  private lastSentAt = -Infinity;
  private lastSentDeg = 0;
  private lastSentDist = 0;
  private hasSent = false;
  private pending: AimUpdate | null = null;
  private timer: number | null = null;
  private touchFlag = true;

  constructor(send: (u: AimUpdate) => void, opts: AimThrottleOptions = {}) {
    this.sendFn = send;
    this.minInterval = opts.minIntervalMs ?? 100;
    this.minDistDelta = opts.minDistDelta ?? 2;
    this.minAngleDelta = opts.minAngleDelta ?? 0.2;
    this.now =
      opts.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
    this.setTimer =
      opts.setTimer ??
      ((fn, ms) => {
        if (typeof window !== "undefined") return window.setTimeout(fn, ms);
        return setTimeout(fn, ms) as unknown as number;
      });
    this.clearTimer =
      opts.clearTimer ??
      ((id) => {
        if (typeof window !== "undefined") window.clearTimeout(id);
        else clearTimeout(id);
      });
  }

  get isDragging(): boolean {
    return this.active;
  }

  pointerDown(x: number, y: number, _touch = true): void {
    this.active = true;
    this.x0 = x;
    this.y0 = y;
    this.lastSentAt = -Infinity;
    this.hasSent = false;
    this.pending = null;
    this.touchFlag = true;
    this.clearPendingTimer();
  }

  private clearPendingTimer(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  private emit(u: AimUpdate, now: number): void {
    this.sendFn(u);
    this.lastSentAt = now;
    this.lastSentDeg = u.degree;
    this.lastSentDist = u.distance;
    this.hasSent = true;
    this.pending = null;
    this.clearPendingTimer();
  }

  private scheduleTrailing(now: number): void {
    if (this.timer !== null) return;
    const wait = Math.max(0, this.minInterval - (now - this.lastSentAt));
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (!this.active || !this.pending) return;
      const u = this.pending;
      if (u.cancelled && this.lastSentDist < CANCEL_DISTANCE && !this.hasSent) {
        this.pending = null;
        return;
      }
      this.emit(u, this.now());
    }, wait);
  }

  pointerMove(x: number, y: number, touch = true): void {
    if (!this.active) return;
    this.touchFlag = touch;
    const u = computeAim(this.x0, this.y0, x, y, touch);
    const now = this.now();
    const distMoved = Math.abs(u.distance - this.lastSentDist);
    const angMoved = angleChanged(this.lastSentDeg, u.degree, this.minAngleDelta);
    const eligible = this.hasSent
      ? distMoved > this.minDistDelta || angMoved
      : u.distance > this.minDistDelta;
    if (!eligible) return;
    if (now - this.lastSentAt >= this.minInterval) {
      this.emit(u, now);
    } else {
      this.pending = u;
      this.scheduleTrailing(now);
    }
  }

  private flushPending(): void {
    if (this.pending) {
      const u = this.pending;
      this.emit(u, this.now());
    }
  }

  pointerUp(x: number, y: number, _touch = true): void {
    if (!this.active) return;
    this.clearPendingTimer();
    const u = computeAim(this.x0, this.y0, x, y, false);
    this.active = false;
    this.pending = null;
    this.sendFn(u);
    this.lastSentAt = this.now();
    this.lastSentDeg = u.degree;
    this.lastSentDist = u.distance;
    this.hasSent = true;
  }

  // Explicit cancel (pointercancel / lost capture): never fires on server.
  pointerCancel(x?: number, y?: number): void {
    if (!this.active) return;
    this.clearPendingTimer();
    const px = x ?? this.x0;
    const py = y ?? this.y0;
    const u = computeAim(this.x0, this.y0, px, py, false);
    u.cancelled = true;
    this.active = false;
    this.pending = null;
    this.sendFn(u);
    this.lastSentAt = this.now();
    this.lastSentDeg = u.degree;
    this.lastSentDist = u.distance;
    this.hasSent = true;
  }

  dispose(): void {
    this.active = false;
    this.pending = null;
    this.clearPendingTimer();
  }
  // Exposed for tests.
  get pendingCount(): number {
    return this.pending ? 1 : 0;
  }
  get lastSent(): { degree: number; distance: number; at: number } {
    return { degree: this.lastSentDeg, distance: this.lastSentDist, at: this.lastSentAt };
  }
  flushPendingForTest(): void {
    this.flushPending();
  }
}
