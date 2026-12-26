// WebRTC DataChannel link (shared for host-per-peer and phone single-peer).
// Host creates two binary (arraybuffer) channels before the offer:
//   aim  — unreliable, unordered (latest aim wins, never retransmit stale drags)
//   ctrl — reliable, ordered (taps, release-to-fire, buttons, state updates)
// Phone receives both via pc.ondatachannel. STUN only, no TURN relays.
// All traffic uses compact binary packets from src/wire.ts (zero JSON).

import {
  OP_P2P_PING,
  OP_P2P_PONG,
  PING_PACKET_BYTES,
  decodeClientMsg,
  decodeRtcSignal,
  decodeServerMsg,
  encodeClientMsg,
  encodePingScratch,
  encodeRtcSignal,
  encodeServerMsg,
  toBytes,
} from "./wire";

export type PeerRole = "host" | "phone";
export type PeerLinkState = "new" | "connecting" | "open" | "closed" | "failed";
export type PeerChannelKind = "aim" | "ctrl";

export interface PeerLinkOptions {
  role: PeerRole;
  /** Emits signaling messages ({t:"rtc-offer"|"rtc-answer"|"rtc-ice", ...} or binary). */
  sendSignal: (msg: Record<string, unknown>) => void;
  /** Non-internal game messages; channel distinguishes aim vs ctrl payloads. */
  onGameMessage: (msg: Record<string, unknown>, channel: PeerChannelKind) => void;
  /** Optional raw binary game message sink (called instead of decoded object when supplied). */
  onBinaryMessage?: (bytes: Uint8Array, channel: PeerChannelKind) => void;
  onStateChange?: (state: PeerLinkState) => void;
  /** Injectable RTCPeerConnection factory for tests (receives the exact config). */
  pcFactory?: (config: RTCConfiguration) => RTCPeerConnection;
  /** Injectable clock (ms) for heartbeat/rtt tests. Defaults to performance.now(). */
  now?: () => number;
}

export const P2P_PING_INTERVAL_MS = 2000;
export const P2P_PONG_TIMEOUT_MS = 6000;
export const P2P_CONNECTING_TIMEOUT_MS = 5000;
export const AIM_CHANNEL_MAX_BUFFERED_BYTES = 4096;

export const PEER_AIM_CHANNEL_OPTIONS: RTCDataChannelInit = {
  ordered: false,
  maxRetransmits: 0,
};

export const PEER_CTRL_CHANNEL_OPTIONS: RTCDataChannelInit = {
  ordered: true,
};

export function createPeerConnectionConfig(): RTCConfiguration {
  return {
    iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }],
    iceCandidatePoolSize: 4,
  };
}

function defaultNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function defaultPcFactory(config: RTCConfiguration): RTCPeerConnection {
  const ctor = (
    globalThis as unknown as { RTCPeerConnection?: new (c: RTCConfiguration) => RTCPeerConnection }
  ).RTCPeerConnection;
  if (typeof ctor !== "function") {
    throw new Error("RTCPeerConnection is not available in this runtime");
  }
  return new ctor(config);
}

export class PeerLink {
  private readonly role: PeerRole;
  private readonly sendSignalCb: (msg: Record<string, unknown>) => void;
  private readonly onGameMessageCb: (
    msg: Record<string, unknown>,
    channel: PeerChannelKind,
  ) => void;
  private readonly onBinaryMessageCb?: (bytes: Uint8Array, channel: PeerChannelKind) => void;
  private readonly onStateChangeCb?: (state: PeerLinkState) => void;
  private readonly pcFactory: (config: RTCConfiguration) => RTCPeerConnection;
  private readonly now: () => number;

  private pc: RTCPeerConnection | null = null;
  private aimChannel: RTCDataChannel | null = null;
  private ctrlChannel: RTCDataChannel | null = null;

  private state: PeerLinkState = "new";
  private started = false;
  private startedAtMs: number | null = null;
  private closedFlag = false;
  private failedFlag = false;

  private remoteDescriptionSet = false;
  private pendingIce: RTCIceCandidateInit[] = [];

  private healthy = true;
  private lastPingAt: number | null = null;
  private lastPongAt: number | null = null;
  private rttMs: number | null = null;
  private aimSent = 0;
  private ctrlSent = 0;

  constructor(opts: PeerLinkOptions) {
    this.role = opts.role;
    this.sendSignalCb = opts.sendSignal;
    this.onGameMessageCb = opts.onGameMessage;
    this.onBinaryMessageCb = opts.onBinaryMessage;
    this.onStateChangeCb = opts.onStateChange;
    this.pcFactory = opts.pcFactory ?? defaultPcFactory;
    this.now = opts.now ?? defaultNow;
  }

  // ---------- Public API ----------

  getRole(): PeerRole {
    return this.role;
  }

  getState(): PeerLinkState {
    this.refreshState();
    return this.state;
  }

  getRttMs(): number | null {
    return this.rttMs;
  }

  /** Number of successful DataChannel sends per channel (diagnostics/E2E). */
  getSentCounts(): { aim: number; ctrl: number } {
    return { aim: this.aimSent, ctrl: this.ctrlSent };
  }

  /** Clock value (ms) when the current offer/answer attempt started, if any. */
  getStartedAtMs(): number | null {
    return this.startedAtMs;
  }

  /** Marks the link failed (e.g. signaling could not be delivered over WS). */
  fail(): void {
    this.markFailed();
  }

  /**
   * True only when both DataChannels are open, the PC is usable, and the
   * heartbeat has not timed out.
   */
  isOpen(): boolean {
    if (this.closedFlag || this.failedFlag) return false;
    if (!this.healthy) return false;
    if (!this.bothChannelsOpen()) return false;
    return this.pcUsable();
  }

  /** Host only: creates both channels then offer, emits {t:"rtc-offer", sdp}. */
  async startOffer(): Promise<void> {
    if (this.role !== "host") throw new Error("PeerLink.startOffer is host-only");
    if (this.started || this.closedFlag) return;
    this.started = true;
    this.startedAtMs = this.now();
    try {
      const pc = this.ensurePc();
      this.createHostChannels(pc);
      this.refreshState();
      const offer = await pc.createOffer();
      if (this.closedFlag) return;
      await pc.setLocalDescription(offer);
      if (this.closedFlag) return;
      const sdp = pc.localDescription?.sdp ?? offer.sdp ?? "";
      this.sendSignalCb({ t: "rtc-offer", sdp });
      this.refreshState();
    } catch {
      this.markFailed();
    }
  }

  /**
   * Emits {t:"rtc-answer", sdp} after handling an offer (phone), sets the
   * remote answer (host), or adds a remote ICE candidate. Accepts either a
   * decoded signal object or raw OP_RTC_SIGNAL binary bytes. Never throws.
   */
  async handleSignal(input: Record<string, unknown> | Uint8Array | ArrayBuffer): Promise<void> {
    if (this.closedFlag || !input) return;
    let msg: Record<string, unknown> | null = null;
    if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
      msg = decodeRtcSignal(toBytes(input as ArrayBuffer | ArrayBufferView));
    } else if (typeof input === "object") {
      msg = input;
    }
    if (!msg) return;
    const t = typeof msg.t === "string" ? msg.t : "";

    if (t === "rtc-offer") {
      if (this.role !== "phone") return;
      const sdp = typeof msg.sdp === "string" ? msg.sdp : "";
      if (!sdp) return;
      try {
        // A fresh offer (initial connect or new host after reload) starts a
        // clean peer connection.
        if (this.pc || this.remoteDescriptionSet || this.failedFlag) {
          this.resetForNewOffer();
        } else {
          this.started = true;
          this.startedAtMs = this.now();
          this.refreshState();
        }
        const pc = this.ensurePc();
        this.refreshState();
        await pc.setRemoteDescription({ type: "offer", sdp });
        if (this.closedFlag) return;
        this.remoteDescriptionSet = true;
        await this.flushPendingIce();
        if (this.closedFlag) return;
        const answer = await pc.createAnswer();
        if (this.closedFlag) return;
        await pc.setLocalDescription(answer);
        if (this.closedFlag) return;
        const answerSdp = pc.localDescription?.sdp ?? answer.sdp ?? "";
        this.sendSignalCb({ t: "rtc-answer", sdp: answerSdp });
        this.refreshState();
      } catch {
        this.markFailed();
      }
      return;
    }

    if (t === "rtc-answer") {
      if (this.role !== "host" || !this.pc) return;
      const sdp = typeof msg.sdp === "string" ? msg.sdp : "";
      if (!sdp) return;
      try {
        await this.pc.setRemoteDescription({ type: "answer", sdp });
        if (this.closedFlag) return;
        this.remoteDescriptionSet = true;
        await this.flushPendingIce();
        this.refreshState();
      } catch {
        // Ignore duplicate or stale answers; a good link must not fail here.
      }
      return;
    }

    if (t === "rtc-ice") {
      const raw = msg.candidate;
      if (!raw || typeof raw !== "object") return; // guard end-of-candidates null
      const candidate = raw as RTCIceCandidateInit;
      if (!this.pc || !this.remoteDescriptionSet) {
        this.pendingIce.push(candidate);
        return;
      }
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        // Ignore rejected/stale candidates from another peer or after reset.
      }
    }
    // Unknown signal types are ignored gracefully.
  }

  /** Sends raw binary bytes on the unreliable aim channel (no backpressure drop for release). */
  sendAimBytes(bytes: Uint8Array, dropIfCongested = true): boolean {
    if (!this.isOpen()) return false;
    const ch = this.aimChannel;
    if (!ch || ch.readyState !== "open") return false;
    if (
      dropIfCongested &&
      typeof ch.bufferedAmount === "number" &&
      ch.bufferedAmount > AIM_CHANNEL_MAX_BUFFERED_BYTES
    ) {
      return true;
    }
    try {
      ch.send(bytes as unknown as ArrayBufferView<ArrayBuffer>);
      this.aimSent++;
      return true;
    } catch {
      this.markFailed();
      return false;
    }
  }

  /** Sends raw binary bytes on the reliable ordered ctrl channel. */
  sendCtrlBytes(bytes: Uint8Array): boolean {
    if (!this.isOpen()) return false;
    const ch = this.ctrlChannel;
    if (!ch || ch.readyState !== "open") return false;
    try {
      ch.send(bytes as unknown as ArrayBufferView<ArrayBuffer>);
      this.ctrlSent++;
      return true;
    } catch {
      this.markFailed();
      return false;
    }
  }

  sendAim(msg: Record<string, unknown>): boolean {
    const bytes = encodeClientMsg(msg, true);
    if (bytes.byteLength === 0) return false;
    // Drop ephemeral in-drag aim updates if the unreliable channel is congested
    // so stale drags never queue; always deliver shot release (touch === false).
    return this.sendAimBytes(bytes, msg.touch !== false);
  }

  sendCtrl(msg: Record<string, unknown>): boolean {
    const bytes = this.role === "phone" ? encodeClientMsg(msg, true) : encodeServerMsg(msg, true);
    if (bytes.byteLength === 0) return false;
    return this.sendCtrlBytes(bytes);
  }

  /** Convenience helper returning encoded OP_RTC_SIGNAL binary bytes. */
  static encodeSignal(sig: Record<string, unknown>): Uint8Array {
    return encodeRtcSignal(sig);
  }

  /**
   * Drives heartbeat pings (every 2000 ms while both channels are open),
   * RTT timeout degradation (>6000 ms without pong), and state updates.
   */
  tick(nowMs: number): void {
    if (this.closedFlag || this.failedFlag) return;
    const now = Number.isFinite(nowMs) ? nowMs : this.now();
    // Connecting timeout runs even when the channels are not open yet.
    if (
      !this.isOpen() &&
      this.started &&
      this.startedAtMs !== null &&
      !this.pcFailed() &&
      now - this.startedAtMs > P2P_CONNECTING_TIMEOUT_MS
    ) {
      this.markFailed();
      return;
    }
    if (!this.bothChannelsOpen()) return;

    if (this.lastPingAt === null) {
      if (this.lastPongAt === null) this.lastPongAt = now;
      this.sendPing(now);
      this.refreshState();
      return;
    }

    if (now - this.lastPingAt >= P2P_PING_INTERVAL_MS) {
      this.sendPing(now);
    }

    if (this.lastPongAt !== null && now - this.lastPongAt > P2P_PONG_TIMEOUT_MS) {
      if (this.healthy) {
        this.healthy = false;
        this.refreshState();
      }
    }
  }

  close(): void {
    if (this.closedFlag) return;
    this.closedFlag = true;
    this.healthy = false;
    this.teardownTransport();
    this.refreshState();
  }

  // ---------- PeerConnection / DataChannel setup ----------

  private ensurePc(): RTCPeerConnection {
    if (this.pc) return this.pc;
    if (this.closedFlag) throw new Error("PeerLink is closed");
    const pc = this.pcFactory(createPeerConnectionConfig());
    this.pc = pc;
    this.remoteDescriptionSet = false;
    pc.ondatachannel = (ev: RTCDataChannelEvent) => {
      this.attachChannel(ev.channel);
    };
    pc.onicecandidate = (ev: RTCPeerConnectionIceEvent) => {
      if (this.closedFlag || this.failedFlag) return;
      let candidate: Record<string, unknown> | null = null;
      try {
        candidate = ev.candidate
          ? (ev.candidate.toJSON() as unknown as Record<string, unknown>)
          : null;
      } catch {
        candidate = null;
      }
      this.sendSignalCb({ t: "rtc-ice", candidate });
    };
    pc.onconnectionstatechange = () => {
      this.refreshState();
    };
    pc.oniceconnectionstatechange = () => {
      this.refreshState();
    };
    return pc;
  }

  private createHostChannels(pc: RTCPeerConnection): void {
    if (!this.aimChannel) {
      const aim = pc.createDataChannel("aim", { ...PEER_AIM_CHANNEL_OPTIONS });
      this.attachChannel(aim);
    }
    if (!this.ctrlChannel) {
      const ctrl = pc.createDataChannel("ctrl", { ...PEER_CTRL_CHANNEL_OPTIONS });
      this.attachChannel(ctrl);
    }
  }

  private attachChannel(ch: RTCDataChannel): void {
    const label = ch.label;
    if (label !== "aim" && label !== "ctrl") return;
    const kind: PeerChannelKind = label;
    const existing = kind === "aim" ? this.aimChannel : this.ctrlChannel;
    if (existing && existing !== ch) {
      existing.onopen = null;
      existing.onmessage = null;
      existing.onclose = null;
      existing.onerror = null;
      try {
        existing.close();
      } catch {
        // ignore
      }
    }
    if (kind === "aim") this.aimChannel = ch;
    else this.ctrlChannel = ch;
    try {
      ch.binaryType = "arraybuffer";
    } catch {
      // Some fake test channels may expose read-only binaryType.
    }

    ch.onopen = () => {
      this.refreshState();
    };
    ch.onmessage = (ev: MessageEvent) => {
      this.handleChannelMessage(kind, ev.data);
    };
    ch.onclose = () => {
      if (this.closedFlag || this.failedFlag) return;
      this.markFailed();
    };
    ch.onerror = () => {
      if (this.closedFlag || this.failedFlag) return;
      this.markFailed();
    };
    this.refreshState();
  }

  private resetForNewOffer(): void {
    // Preserve ICE candidates that arrived before this offer was processed;
    // they belong to the new offer's generation and are flushed once the new
    // remote description is set.
    const queuedIce = this.pendingIce.slice();
    this.teardownTransport();
    this.pendingIce = queuedIce;
    this.remoteDescriptionSet = false;
    this.failedFlag = false;
    this.healthy = true;
    this.lastPingAt = null;
    this.lastPongAt = null;
    this.rttMs = null;
    this.started = true;
    this.startedAtMs = this.now();
    this.refreshState();
  }

  private teardownTransport(): void {
    const aim = this.aimChannel;
    const ctrl = this.ctrlChannel;
    const pc = this.pc;
    this.aimChannel = null;
    this.ctrlChannel = null;
    this.pc = null;
    this.pendingIce = [];
    for (const ch of [aim, ctrl]) {
      if (!ch) continue;
      ch.onopen = null;
      ch.onmessage = null;
      ch.onclose = null;
      ch.onerror = null;
      try {
        ch.close();
      } catch {
        // ignore
      }
    }
    if (pc) {
      pc.ondatachannel = null;
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // ignore
      }
    }
  }

  private markFailed(): void {
    if (this.closedFlag) return;
    this.failedFlag = true;
    this.healthy = false;
    this.teardownTransport();
    this.refreshState();
  }

  // ---------- State / heartbeat ----------

  private bothChannelsOpen(): boolean {
    return (
      this.aimChannel !== null &&
      this.ctrlChannel !== null &&
      this.aimChannel.readyState === "open" &&
      this.ctrlChannel.readyState === "open"
    );
  }

  private pcUsable(): boolean {
    const pc = this.pc;
    if (!pc) return false;
    const cs = pc.connectionState;
    if (cs === "failed" || cs === "closed" || cs === "disconnected") return false;
    const ics = pc.iceConnectionState;
    if (ics === "failed" || ics === "closed" || ics === "disconnected") return false;
    return true;
  }

  private pcFailed(): boolean {
    const pc = this.pc;
    if (!pc) return false;
    return pc.connectionState === "failed" || pc.iceConnectionState === "failed";
  }

  private computeState(): PeerLinkState {
    if (this.closedFlag) return "closed";
    if (this.failedFlag || this.pcFailed()) return "failed";
    if (this.pc?.connectionState === "closed") return "closed";
    if (this.bothChannelsOpen() && this.healthy && this.pcUsable()) return "open";
    if (this.started) return "connecting";
    return "new";
  }

  private refreshState(): void {
    const next = this.computeState();
    // Once open, a later degrade is governed by the heartbeat timeout, not the
    // initial connecting timeout.
    if (next === "open") this.startedAtMs = null;
    if (next === this.state) return;
    this.state = next;
    if (this.onStateChangeCb) {
      try {
        this.onStateChangeCb(next);
      } catch {
        // state listener errors must not break the link
      }
    }
  }

  private sendPing(now: number): void {
    this.lastPingAt = now;
    const ch = this.ctrlChannel;
    if (!ch || ch.readyState !== "open") return;
    try {
      ch.send(encodePingScratch(OP_P2P_PING, now) as unknown as ArrayBufferView<ArrayBuffer>);
    } catch {
      this.markFailed();
    }
  }

  private sendPong(tsBytes: Uint8Array): void {
    const ch = this.ctrlChannel;
    if (!ch || ch.readyState !== "open") return;
    try {
      const pong = new Uint8Array(PING_PACKET_BYTES);
      pong[0] = OP_P2P_PONG;
      pong.set(tsBytes.subarray(0, 8), 1);
      ch.send(pong as unknown as ArrayBufferView<ArrayBuffer>);
    } catch {
      this.markFailed();
    }
  }

  private handlePong(ts: number): void {
    const now = this.now();
    if (Number.isFinite(ts)) {
      const sample = now - ts;
      if (sample >= 0) this.rttMs = sample;
    }
    this.lastPongAt = now;
    this.healthy = true;
    this.refreshState();
  }

  private handleChannelMessage(kind: PeerChannelKind, data: unknown): void {
    if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return;
    const bytes = toBytes(data as ArrayBuffer | ArrayBufferView);
    if (bytes.byteLength < 1) return;
    const op = bytes[0]!;
    if (op === OP_P2P_PING) {
      if (bytes.byteLength >= PING_PACKET_BYTES) this.sendPong(bytes.subarray(1, 9));
      return;
    }
    if (op === OP_P2P_PONG) {
      if (bytes.byteLength >= PING_PACKET_BYTES) {
        const ts = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(
          1,
          true,
        );
        this.handlePong(ts);
      }
      return;
    }
    if (this.onBinaryMessageCb) {
      try {
        this.onBinaryMessageCb(bytes, kind);
      } catch {
        // game handler errors must not break the data channel
      }
      return;
    }
    const msg = this.role === "host" ? decodeClientMsg(bytes) : decodeServerMsg(bytes);
    if (!msg) return;
    try {
      this.onGameMessageCb(msg, kind);
    } catch {
      // game handler errors must not break the data channel
    }
  }

  private async flushPendingIce(): Promise<void> {
    if (!this.pc || !this.remoteDescriptionSet) return;
    const queued = this.pendingIce.splice(0);
    for (const candidate of queued) {
      if (!this.pc || this.closedFlag) break;
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        // ignore stale/invalid candidate
      }
    }
  }
}
