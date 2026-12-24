// Sound-effects-only WebAudio player for THE HOA (no music, no ambience).

import { SFX_IDS } from "./protocol";

const MAX_VOICES = 24;
const STORAGE_KEY = "hoa.muted";
const AUDIO_IDS = new Set(SFX_IDS);
const PRELOAD_CONCURRENCY = 5;

export type AudioState = "locked" | "suspended" | "running" | "unsupported";

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private buffers = new Map<string, AudioBuffer | null>();
  private loading = new Map<string, Promise<AudioBuffer | null>>();
  private voices = 0;
  private muted = false;
  private state: AudioState = "locked";
  private listeners = new Set<(state: AudioState, muted: boolean) => void>();
  private preloadStarted = false;

  constructor() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      this.muted = stored === "1";
    } catch {
      this.muted = false;
    }
  }

  getState(): AudioState {
    return this.state;
  }

  isMuted(): boolean {
    return this.muted;
  }

  onChange(fn: (state: AudioState, muted: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn(this.state, this.muted);
  }

  private setState(s: AudioState): void {
    if (this.state === s) return;
    this.state = s;
    this.emit();
  }

  async unlock(): Promise<void> {
    if (typeof AudioContext === "undefined" && typeof webkitAudioContext === "undefined") {
      this.setState("unsupported");
      return;
    }
    if (!this.ctx) {
      const Ctor: typeof AudioContext =
        typeof AudioContext !== "undefined" ? AudioContext : webkitAudioContext!;
      try {
        this.ctx = new Ctor();
      } catch {
        this.setState("unsupported");
        return;
      }
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.18;
      const master = this.ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.9;
      master.connect(comp);
      comp.connect(this.ctx.destination);
      this.master = master;
      this.compressor = comp;
    }
    try {
      if (this.ctx.state === "suspended") await this.ctx.resume();
    } catch {
      // Ignore resume failure; state stays suspended.
    }
    if (this.ctx.state === "running") {
      this.setState("running");
      this.startPreload();
    } else {
      this.setState("suspended");
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    try {
      localStorage.setItem(STORAGE_KEY, muted ? "1" : "0");
    } catch {
      // Storage may be unavailable; keep in-memory setting.
    }
    if (this.master && this.ctx) {
      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(muted ? 0 : 0.9, now, 0.02);
    }
    this.emit();
  }

  toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  private isPlayableId(id: string): boolean {
    if (!id) return false;
    if (id.startsWith("music_") || id === "ambience") return false;
    return true;
  }

  private async fetchBuffer(id: string): Promise<AudioBuffer | null> {
    if (this.buffers.has(id)) return this.buffers.get(id) ?? null;
    const pending = this.loading.get(id);
    if (pending) return pending;
    if (!this.isPlayableId(id)) {
      this.buffers.set(id, null);
      return null;
    }
    // Avoid fetch noise during offline file:// previews.
    if (typeof location !== "undefined" && location.protocol === "file:") {
      this.buffers.set(id, null);
      return null;
    }
    if (!this.ctx) return null;
    const p = (async () => {
      try {
        const res = await fetch(`/audio/${encodeURIComponent(id)}.wav`);
        if (!res.ok) {
          this.buffers.set(id, null);
          return null;
        }
        const data = await res.arrayBuffer();
        const buf = await decodeAudio(this.ctx!, data);
        this.buffers.set(id, buf);
        return buf;
      } catch {
        this.buffers.set(id, null);
        return null;
      } finally {
        this.loading.delete(id);
      }
    })();
    this.loading.set(id, p);
    return p;
  }

  private startPreload(): void {
    if (this.preloadStarted) return;
    this.preloadStarted = true;
    const queue = SFX_IDS.filter((id) => AUDIO_IDS.has(id));
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < queue.length) {
        const id = queue[cursor++]!;
        await this.fetchBuffer(id);
      }
    };
    for (let i = 0; i < PRELOAD_CONCURRENCY; i++) void worker();
  }

  private startVoice(buffer: AudioBuffer, gain: number, rate: number, id: string): void {
    if (!this.ctx || !this.master || this.muted) return;
    if (this.voices >= MAX_VOICES) return;
    try {
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = Math.max(0.5, Math.min(2, rate || 1));
      const g = this.ctx.createGain();
      g.gain.value = Math.max(0, Math.min(1.5, gain)) * 0.85;
      src.connect(g);
      g.connect(this.master);
      this.voices++;
      src.onended = () => {
        this.voices = Math.max(0, this.voices - 1);
        try {
          src.disconnect();
          g.disconnect();
        } catch {
          // ignore
        }
      };
      src.start();
    } catch {
      // Ignore playback failures.
    }
    void id;
  }

  play(id: string, gain = 1, rate = 1): void {
    if (!this.isPlayableId(id)) return;
    if (!this.ctx || this.muted) return;
    if (this.ctx.state !== "running") return;
    const cached = this.buffers.get(id);
    if (cached === null) return; // Known missing: stay silent.
    if (cached) {
      this.startVoice(cached, gain, rate, id);
      return;
    }
    // First time: load then play if it arrives promptly.
    void this.fetchBuffer(id).then((buf) => {
      if (buf) this.startVoice(buf, gain, rate, id);
    });
  }

  playSoundArray(sounds: ReadonlyArray<readonly unknown[]> | undefined): void {
    if (!Array.isArray(sounds)) return;
    for (const s of sounds) {
      if (!Array.isArray(s) || s.length < 1) continue;
      const id = String(s[0]);
      const gain = s.length > 1 ? Number(s[1]) : 1;
      const rate = s.length > 2 ? Number(s[2]) : 1;
      this.play(id, Number.isFinite(gain) ? gain : 1, Number.isFinite(rate) ? rate : 1);
    }
  }

  get activeVoices(): number {
    return this.voices;
  }
}

async function decodeAudio(ctx: AudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return await new Promise<AudioBuffer>((resolve, reject) => {
    let settled = false;
    try {
      const maybe = ctx.decodeAudioData(
        data,
        (buf) => {
          if (!settled) {
            settled = true;
            resolve(buf);
          }
        },
        (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        },
      );
      if (maybe && typeof maybe.then === "function") {
        maybe.then(
          (buf) => {
            if (!settled) {
              settled = true;
              resolve(buf);
            }
          },
          (err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          },
        );
      }
    } catch (err) {
      reject(err);
    }
  });
}

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}

const webkitAudioContext: typeof AudioContext | undefined =
  typeof window !== "undefined" ? window.webkitAudioContext : undefined;
