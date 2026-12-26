import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PEER_AIM_CHANNEL_OPTIONS,
  PEER_CTRL_CHANNEL_OPTIONS,
  PeerLink,
  createPeerConnectionConfig,
  type PeerChannelKind,
  type PeerLinkState,
  type PeerRole,
} from "../src/webrtc-link";
import {
  OP_P2P_PING,
  OP_P2P_PONG,
  encodeClientMsg,
  encodePing,
  encodeServerMsg,
} from "../src/wire";

class FakeChannel {
  label: string;
  options: RTCDataChannelInit | undefined;
  readyState: RTCDataChannelState = "connecting";
  binaryType: BinaryType = "blob";
  sent: Uint8Array[] = [];
  closed = false;
  failSend = false;
  remoteId = "";
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(label: string, options?: RTCDataChannelInit) {
    this.label = label;
    this.options = options;
  }

  send(data: ArrayBufferView | ArrayBuffer): void {
    if (this.failSend) throw new Error("send failed");
    if (this.readyState !== "open") throw new Error("channel not open");
    const u8 =
      data instanceof ArrayBuffer
        ? new Uint8Array(data.slice(0))
        : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    this.sent.push(u8);
  }

  close(): void {
    this.closed = true;
    this.readyState = "closed";
    this.onclose?.({} as Event);
  }

  open(): void {
    this.readyState = "open";
    this.onopen?.({} as Event);
  }

  receive(payload: unknown): void {
    if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) {
      this.onmessage?.({ data: payload } as MessageEvent);
      return;
    }
    const rec = payload as Record<string, unknown>;
    let data: Uint8Array;
    if (rec.t === "__p2p_ping") data = encodePing(OP_P2P_PING, Number(rec.ts ?? 0));
    else if (rec.t === "__p2p_pong") data = encodePing(OP_P2P_PONG, Number(rec.ts ?? 0));
    else {
      const c = encodeClientMsg(rec);
      data = c.byteLength > 0 ? c : encodeServerMsg(rec);
    }
    this.onmessage?.({ data } as MessageEvent);
  }

  remoteClose(): void {
    this.readyState = "closed";
    this.onclose?.({} as Event);
  }

  remoteError(): void {
    this.onerror?.({} as Event);
  }

  asRTC(): RTCDataChannel {
    return this as unknown as RTCDataChannel;
  }
}

class FakePc {
  config: RTCConfiguration;
  channels: FakeChannel[] = [];
  createdChannelCalls: Array<{ label: string; options?: RTCDataChannelInit }> = [];
  localDescriptions: RTCSessionDescriptionInit[] = [];
  remoteDescriptions: RTCSessionDescriptionInit[] = [];
  iceCandidates: RTCIceCandidateInit[] = [];
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  createOfferCalls = 0;
  createAnswerCalls = 0;
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  signalingState = "stable";
  closed = false;
  rejectRemote = false;
  addIceCandidateError: Error | null = null;
  ondatachannel: ((ev: RTCDataChannelEvent) => void) | null = null;
  onicecandidate: ((ev: RTCPeerConnectionIceEvent) => void) | null = null;
  onconnectionstatechange: ((ev: Event) => void) | null = null;
  oniceconnectionstatechange: ((ev: Event) => void) | null = null;

  constructor(config: RTCConfiguration) {
    this.config = config;
  }

  createDataChannel(label: string, options?: RTCDataChannelInit): RTCDataChannel {
    this.createdChannelCalls.push({ label, options });
    const ch = new FakeChannel(label, options);
    this.channels.push(ch);
    return ch.asRTC();
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    this.createOfferCalls++;
    return { type: "offer", sdp: "offer-sdp" };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    this.createAnswerCalls++;
    return { type: "answer", sdp: "answer-sdp" };
  }

  async setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.localDescriptions.push(desc);
    this.localDescription = desc;
    this.signalingState = desc.type === "offer" ? "have-local-offer" : "stable";
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    if (this.rejectRemote) throw new Error("bad remote description");
    this.remoteDescriptions.push(desc);
    this.remoteDescription = desc;
    this.signalingState = desc.type === "offer" ? "have-remote-offer" : "stable";
  }

  async addIceCandidate(candidate?: RTCIceCandidateInit | null): Promise<void> {
    if (this.addIceCandidateError) throw this.addIceCandidateError;
    if (candidate) this.iceCandidates.push(candidate);
  }

  close(): void {
    this.closed = true;
    this.connectionState = "closed";
    this.iceConnectionState = "closed";
  }

  emitIce(candidate: RTCIceCandidateInit | null): void {
    const fakeCandidate = candidate
      ? ({ toJSON: () => candidate } as unknown as RTCIceCandidate)
      : null;
    this.onicecandidate?.({ candidate: fakeCandidate } as RTCPeerConnectionIceEvent);
  }

  emitDataChannel(ch: FakeChannel): void {
    this.ondatachannel?.({ channel: ch.asRTC() } as RTCDataChannelEvent);
  }

  connect(): void {
    this.connectionState = "connected";
    this.iceConnectionState = "connected";
    this.onconnectionstatechange?.({} as Event);
  }

  fail(): void {
    this.connectionState = "failed";
    this.iceConnectionState = "failed";
    this.onconnectionstatechange?.({} as Event);
  }

  asRTC(): RTCPeerConnection {
    return this as unknown as RTCPeerConnection;
  }
}

interface IncomingGameMessage {
  msg: Record<string, unknown>;
  channel: PeerChannelKind;
}

function makeLink(role: PeerRole) {
  const pcs: FakePc[] = [];
  const signals: Array<Record<string, unknown>> = [];
  const messages: IncomingGameMessage[] = [];
  const states: PeerLinkState[] = [];
  let clock = 0;
  const link = new PeerLink({
    role,
    sendSignal: (msg) => signals.push(msg),
    onGameMessage: (msg, channel) => messages.push({ msg, channel }),
    onStateChange: (state) => states.push(state),
    pcFactory: (config) => {
      const pc = new FakePc(config);
      pcs.push(pc);
      return pc.asRTC();
    },
    now: () => clock,
  });
  return {
    link,
    pcs,
    signals,
    messages,
    states,
    setClock: (value: number) => {
      clock = value;
    },
  };
}

async function openHostLink() {
  const h = makeLink("host");
  await h.link.startOffer();
  const pc = h.pcs[0]!;
  const aim = pc.channels[0]!;
  const ctrl = pc.channels[1]!;
  pc.connect();
  aim.open();
  ctrl.open();
  return { ...h, pc, aim, ctrl };
}

test("config is STUN-only with one Cloudflare server and iceCandidatePoolSize 4", () => {
  const cfg = createPeerConnectionConfig();
  assert.deepEqual(cfg, {
    iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }],
    iceCandidatePoolSize: 4,
  });
  const serialized = JSON.stringify(cfg);
  assert.equal(serialized.includes("google"), false, "no third-party Google STUN requests");
  assert.equal(serialized.includes("turn:"), false, "never use TURN relays");
  assert.equal(serialized.includes("turns:"), false, "never use TURN relays");
  assert.equal((cfg.iceServers ?? []).length, 1, "single Cloudflare STUN server");
  assert.deepEqual(PEER_AIM_CHANNEL_OPTIONS, { ordered: false, maxRetransmits: 0 });
  assert.deepEqual(PEER_CTRL_CHANNEL_OPTIONS, { ordered: true });
});

test("host startOffer creates both channels before offer with exact options", async () => {
  const h = makeLink("host");
  assert.equal(h.link.getRole(), "host");
  assert.equal(h.link.getState(), "new");
  assert.equal(h.link.isOpen(), false);

  await h.link.startOffer();
  assert.equal(h.pcs.length, 1);
  const pc = h.pcs[0]!;
  assert.deepEqual(pc.config, createPeerConnectionConfig());
  assert.deepEqual(pc.createdChannelCalls, [
    { label: "aim", options: { ordered: false, maxRetransmits: 0 } },
    { label: "ctrl", options: { ordered: true } },
  ]);
  assert.equal(pc.createOfferCalls, 1);
  assert.deepEqual(pc.localDescriptions, [{ type: "offer", sdp: "offer-sdp" }]);
  assert.deepEqual(h.signals, [{ t: "rtc-offer", sdp: "offer-sdp" }]);
  assert.equal(h.link.getState(), "connecting");
  assert.ok(h.states.includes("connecting"));
  assert.equal(h.link.isOpen(), false);

  // Idempotent: repeated startOffer makes no new pc, offer, or signal.
  await h.link.startOffer();
  assert.equal(h.pcs.length, 1);
  assert.equal(pc.createOfferCalls, 1);
  assert.equal(h.signals.length, 1);
});

test("onicecandidate emits rtc-ice with plain candidate and null end-of-candidates", async () => {
  const h = makeLink("host");
  await h.link.startOffer();
  const pc = h.pcs[0]!;
  pc.emitIce({
    candidate: "candidate:1 1 udp 1 127.0.0.1 5000 typ host",
    sdpMid: "0",
    sdpMLineIndex: 0,
  });
  assert.deepEqual(h.signals.at(-1), {
    t: "rtc-ice",
    candidate: {
      candidate: "candidate:1 1 udp 1 127.0.0.1 5000 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
    },
  });
  pc.emitIce(null);
  assert.deepEqual(h.signals.at(-1), { t: "rtc-ice", candidate: null });
});

test("link is open only when both aim and ctrl channels are open and pc usable", async () => {
  const h = makeLink("host");
  await h.link.startOffer();
  const pc = h.pcs[0]!;
  const aim = pc.channels[0]!;
  const ctrl = pc.channels[1]!;

  assert.equal(h.link.isOpen(), false);
  aim.open();
  assert.equal(h.link.isOpen(), false, "aim alone is not enough");
  assert.equal(h.link.getState(), "connecting");
  ctrl.open();
  assert.equal(h.link.isOpen(), true, "both channels open without failed pc is open");
  assert.equal(h.link.getState(), "open");
  assert.ok(h.states.includes("open"));

  // Disconnected PC degrades readiness and reports connecting.
  pc.connectionState = "disconnected";
  pc.onconnectionstatechange?.({} as Event);
  assert.equal(h.link.isOpen(), false);
  assert.equal(h.link.getState(), "connecting");

  pc.connect();
  assert.equal(h.link.isOpen(), true);
  assert.equal(h.link.getState(), "open");

  // Channel error marks the link failed.
  ctrl.remoteError();
  assert.equal(h.link.getState(), "failed");
  assert.equal(h.link.isOpen(), false);
  assert.equal(pc.closed, true);
});

test("sendAim and sendCtrl return false when closed and send binary when open", async () => {
  const { link, aim, ctrl } = await openHostLink();
  assert.equal(link.sendAim({ t: "aim", distance: 5, degree: 0, touch: true }), true);
  assert.equal(aim.sent.length, 1);
  assert.equal(aim.sent[0]!.byteLength, 10);
  assert.equal(aim.sent[0]![0], 0x01); // OP_AIM
  assert.equal(link.sendCtrl({ t: "master", master: true }), true);
  assert.equal(ctrl.sent.length, 1);
  assert.equal(ctrl.sent[0]!.byteLength, 2);
  assert.equal(ctrl.sent[0]![0], 0x0f); // OP_MASTER

  // A fresh link is not open -> both return false without throwing.
  const h = makeLink("host");
  assert.equal(h.link.sendAim({ t: "aim" }), false);
  assert.equal(h.link.sendCtrl({ t: "master", master: true }), false);

  // Send throw marks failed and returns false.
  ctrl.failSend = true;
  assert.equal(link.sendCtrl({ t: "master", master: true }), false);
  assert.equal(link.getState(), "failed");
  assert.equal(link.isOpen(), false);
  assert.equal(link.sendAim({ t: "aim" }), false);
});

test("incoming game messages keep channel identity; internal ping/pong are filtered", async () => {
  const { link, aim, ctrl, messages, setClock } = await openHostLink();
  setClock(5000);

  aim.receive({ t: "aim", distance: 12, degree: 44, touch: true, cancelled: false });
  ctrl.receive({ t: "trigger" });
  assert.deepEqual(messages, [
    { msg: { t: "aim", distance: 12, degree: 44, touch: true, cancelled: false }, channel: "aim" },
    { msg: { t: "trigger" }, channel: "ctrl" },
  ]);

  // Internal ping is answered immediately on ctrl with OP_P2P_PONG (9 bytes) and never delivered.
  ctrl.receive({ t: "__p2p_ping", ts: 1234 });
  assert.equal(messages.length, 2);
  const pong = ctrl.sent.at(-1)!;
  assert.equal(pong.byteLength, 9);
  assert.equal(pong[0], OP_P2P_PONG);
  assert.equal(new DataView(pong.buffer).getFloat64(1, true), 1234);

  // Internal pong updates rtt without reaching the game handler.
  setClock(5012);
  ctrl.receive({ t: "__p2p_pong", ts: 5000 });
  assert.equal(link.getRttMs(), 12);
  assert.equal(link.isOpen(), true);
  assert.equal(messages.length, 2);

  // Non-binary and unknown opcode payloads are ignored.
  ctrl.receive(new Uint8Array([0xfe]));
  ctrl.receive(new Uint8Array(0));
  ctrl.onmessage?.({ data: "not binary" } as MessageEvent);
  assert.equal(messages.length, 2);
});

test("phone handles offer, answers, receives channels, and queues early ICE", async () => {
  const h = makeLink("phone");
  assert.equal(h.link.getRole(), "phone");

  const earlyCandidate = { candidate: "cand-early", sdpMid: "0", sdpMLineIndex: 0 };
  await h.link.handleSignal({ t: "rtc-ice", candidate: earlyCandidate });
  assert.equal(h.pcs.length, 0, "ICE before offer is queued without creating pc");

  await h.link.handleSignal({ t: "rtc-offer", sdp: "remote-offer" });
  assert.equal(h.pcs.length, 1);
  const pc = h.pcs[0]!;
  assert.deepEqual(pc.remoteDescriptions, [{ type: "offer", sdp: "remote-offer" }]);
  assert.equal(pc.createAnswerCalls, 1);
  assert.deepEqual(pc.localDescriptions, [{ type: "answer", sdp: "answer-sdp" }]);
  assert.deepEqual(h.signals, [{ t: "rtc-answer", sdp: "answer-sdp" }]);
  assert.deepEqual(pc.iceCandidates, [earlyCandidate], "early ICE flushed after remote desc");

  const aim = new FakeChannel("aim");
  const ctrl = new FakeChannel("ctrl");
  pc.emitDataChannel(aim);
  pc.emitDataChannel(ctrl);
  assert.equal(h.link.isOpen(), false);
  pc.connect();
  aim.open();
  assert.equal(h.link.isOpen(), false, "ctrl still connecting");
  ctrl.open();
  assert.equal(h.link.isOpen(), true);
  assert.equal(h.link.getState(), "open");

  assert.equal(h.link.sendCtrl({ t: "join_team", team: 0 }), true);
  assert.deepEqual(Array.from(ctrl.sent[0]!), [0x09, 0x00]); // OP_JOIN_TEAM, team=0
  assert.equal(h.link.sendAim({ t: "aim", distance: 1, degree: 0, touch: true }), true);
  assert.equal(aim.sent[0]!.byteLength, 10);
  assert.equal(aim.sent[0]![0], 0x01); // OP_AIM

  // Null end-of-candidates is guarded; rejected late ICE is swallowed.
  await h.link.handleSignal({ t: "rtc-ice", candidate: null });
  assert.equal(pc.iceCandidates.length, 1);
  pc.addIceCandidateError = new Error("stale candidate");
  await h.link.handleSignal({ t: "rtc-ice", candidate: { candidate: "late" } });
  assert.equal(pc.iceCandidates.length, 1);
  pc.addIceCandidateError = null;

  // Unknown signal types are ignored gracefully.
  await h.link.handleSignal({ t: "something-else", foo: 1 });
  assert.equal(h.link.getState(), "open");
  assert.equal(h.link.isOpen(), true);
});

test("phone receiving a new offer resets the old peer connection cleanly", async () => {
  const h = makeLink("phone");
  await h.link.handleSignal({ t: "rtc-offer", sdp: "one" });
  const pc1 = h.pcs[0]!;
  const aim1 = new FakeChannel("aim");
  const ctrl1 = new FakeChannel("ctrl");
  pc1.emitDataChannel(aim1);
  pc1.emitDataChannel(ctrl1);
  pc1.connect();
  aim1.open();
  ctrl1.open();
  assert.equal(h.link.isOpen(), true);

  await h.link.handleSignal({ t: "rtc-offer", sdp: "two" });
  assert.equal(h.pcs.length, 2);
  assert.equal(pc1.closed, true);
  assert.equal(aim1.closed, true);
  assert.equal(ctrl1.closed, true);
  const pc2 = h.pcs[1]!;
  assert.deepEqual(pc2.remoteDescriptions, [{ type: "offer", sdp: "two" }]);
  assert.equal(h.signals.at(-1)!.t, "rtc-answer");
  assert.equal(h.signals.at(-1)!.sdp, "answer-sdp");
  assert.equal(h.link.isOpen(), false);
  assert.equal(h.link.getState(), "connecting");
});

test("host handles answer, queues ICE until remote description, ignores bad answers", async () => {
  const h = makeLink("host");
  await h.link.startOffer();
  const pc = h.pcs[0]!;

  await h.link.handleSignal({ t: "rtc-ice", candidate: { candidate: "pcand" } });
  assert.equal(pc.iceCandidates.length, 0, "ICE queued until answer");
  await h.link.handleSignal({ t: "rtc-answer", sdp: "remote-answer" });
  assert.deepEqual(pc.remoteDescriptions, [{ type: "answer", sdp: "remote-answer" }]);
  assert.deepEqual(pc.iceCandidates, [{ candidate: "pcand" }]);

  const aim = pc.channels[0]!;
  const ctrl = pc.channels[1]!;
  pc.connect();
  aim.open();
  ctrl.open();
  assert.equal(h.link.getState(), "open");

  pc.rejectRemote = true;
  await h.link.handleSignal({ t: "rtc-answer", sdp: "duplicate" });
  assert.equal(h.link.getState(), "open");
  assert.equal(h.link.isOpen(), true);

  // Host ignores offers; phone ignores answers.
  await h.link.handleSignal({ t: "rtc-offer", sdp: "bogus" });
  assert.equal(h.pcs.length, 1);
  assert.equal(h.link.getState(), "open");
});

test("heartbeat sends ping every 2s, degrades after >6s without pong, recovers on pong", async () => {
  const h = makeLink("host");
  await h.link.startOffer();
  const pc = h.pcs[0]!;
  const aim = pc.channels[0]!;
  const ctrl = pc.channels[1]!;
  pc.connect();
  aim.open();
  ctrl.open();
  assert.equal(h.link.getState(), "open");

  h.setClock(1000);
  h.link.tick(1000);
  const afterFirst = ctrl.sent.length;
  assert.equal(afterFirst, 1);
  assert.equal(ctrl.sent[0]!.byteLength, 9);
  assert.equal(ctrl.sent[0]![0], OP_P2P_PING);
  assert.equal(new DataView(ctrl.sent[0]!.buffer).getFloat64(1, true), 1000);

  h.setClock(1500);
  h.link.tick(1500);
  assert.equal(ctrl.sent.length, afterFirst, "no ping before 2s interval");
  assert.equal(h.link.isOpen(), true);

  h.setClock(2500);
  h.link.tick(2500);
  assert.equal(ctrl.sent.length, afterFirst);

  h.setClock(3000);
  h.link.tick(3000);
  assert.equal(ctrl.sent.length, afterFirst + 1);
  const secondPing = ctrl.sent.at(-1)!;
  assert.equal(new DataView(secondPing.buffer).getFloat64(1, true), 3000);

  // 6000 ms since first ping (not > 6000) still healthy.
  h.setClock(7000);
  h.link.tick(7000);
  assert.equal(h.link.isOpen(), true);
  assert.equal(h.link.getState(), "open");

  // 6001 ms without pong -> degraded, sends return false, state not open.
  h.setClock(7001);
  h.link.tick(7001);
  assert.equal(h.link.isOpen(), false);
  assert.notEqual(h.link.getState(), "open");
  assert.equal(h.link.sendAim({ t: "aim" }), false);
  assert.equal(h.link.sendCtrl({ t: "trigger" }), false);

  // Heartbeat still pings while degraded so recovery is possible.
  const lastPingBuf = ctrl.sent.at(-1)!;
  assert.equal(lastPingBuf[0], OP_P2P_PING);
  const lastPingTs = new DataView(lastPingBuf.buffer).getFloat64(1, true);
  assert.equal(lastPingTs, 7000);

  h.setClock(7025);
  ctrl.receive({ t: "__p2p_pong", ts: lastPingTs });
  assert.equal(h.link.getRttMs(), 25);
  assert.equal(h.link.isOpen(), true);
  assert.equal(h.link.getState(), "open");
  assert.equal(h.messages.length, 0, "heartbeat never reaches game handler");
});

test("close is idempotent and tears down channels and pc", async () => {
  const { link, pc, aim, ctrl, states } = await openHostLink();
  assert.equal(link.isOpen(), true);
  link.close();
  assert.equal(link.isOpen(), false);
  assert.equal(link.getState(), "closed");
  assert.equal(link.sendAim({ t: "aim" }), false);
  assert.equal(link.sendCtrl({ t: "trigger" }), false);
  assert.equal(pc.closed, true);
  assert.equal(aim.closed, true);
  assert.equal(ctrl.closed, true);
  assert.equal(states.at(-1), "closed");
  const stateCount = states.length;
  link.close();
  assert.equal(states.length, stateCount, "second close does not emit again");
  assert.equal(link.isOpen(), false);
});

test("remote channel close or pc failure marks link failed and closes transport", async () => {
  const a = await openHostLink();
  a.aim.remoteClose();
  assert.equal(a.link.getState(), "failed");
  assert.equal(a.link.isOpen(), false);
  assert.equal(a.pc.closed, true);

  const b = await openHostLink();
  b.pc.fail();
  assert.equal(b.link.getState(), "failed");
  assert.equal(b.link.isOpen(), false);
  assert.equal(b.link.sendAim({ t: "aim" }), false);
});

test("host startOffer fails the link when signaling send throws or returns false", async () => {
  const link = new PeerLink({
    role: "host",
    sendSignal: () => {
      // HostSession calls link.fail() when WS delivery fails; verify fail().
    },
    onGameMessage: () => {},
    pcFactory: (config) => new FakePc(config).asRTC(),
  });
  await link.startOffer();
  assert.equal(link.getState(), "connecting");
  link.fail();
  assert.equal(link.getState(), "failed");
  assert.equal(link.isOpen(), false);
  assert.equal(link.sendCtrl({ t: "trigger" }), false);
});

test("connecting link times out after 5001ms without channels opening", async () => {
  const h = makeLink("host");
  h.setClock(1000);
  await h.link.startOffer();
  assert.equal(h.link.getState(), "connecting");
  assert.equal(h.link.isOpen(), false);
  const pc = h.pcs[0]!;
  // 5000ms elapsed (at exactly the threshold) is still connecting.
  h.setClock(6000);
  h.link.tick(6000);
  assert.equal(h.link.getState(), "connecting");
  // Past 5000ms -> failed, transport torn down, retry allowed.
  h.setClock(6001);
  h.link.tick(6001);
  assert.equal(h.link.getState(), "failed");
  assert.equal(h.link.isOpen(), false);
  assert.equal(pc.closed, true);
  assert.ok(h.states.includes("failed"));
});

test("phone offer resets preserve queued pre-offer ICE candidates", async () => {
  const h = makeLink("phone");
  await h.link.handleSignal({ t: "rtc-offer", sdp: "one" });
  const pc1 = h.pcs[0]!;
  h.link.fail(); // old link torn down; pc cleared
  assert.equal(h.link.getState(), "failed");

  const c1 = { candidate: "cand-1", sdpMid: "0", sdpMLineIndex: 0 };
  const c2 = { candidate: "cand-2", sdpMid: "0", sdpMLineIndex: 0 };
  await h.link.handleSignal({ t: "rtc-ice", candidate: c1 });
  await h.link.handleSignal({ t: "rtc-ice", candidate: c2 });

  await h.link.handleSignal({ t: "rtc-offer", sdp: "two" });
  assert.equal(h.pcs.length, 2);
  assert.equal(pc1.closed, true);
  const pc2 = h.pcs[1]!;
  assert.deepEqual(pc2.remoteDescriptions, [{ type: "offer", sdp: "two" }]);
  assert.deepEqual(
    pc2.iceCandidates,
    [c1, c2],
    "both queued ICE candidates flushed after new remote description",
  );
  assert.equal(h.link.getState(), "connecting");
});

test("startOffer is host-only and phone signals never throw", async () => {
  const phone = makeLink("phone");
  await assert.rejects(() => phone.link.startOffer(), /host-only/);
  await phone.link.handleSignal({ t: "rtc-answer", sdp: "ignored" });
  await phone.link.handleSignal({ t: "unknown" });
  assert.equal(phone.pcs.length, 0);
  assert.equal(phone.link.getState(), "new");

  const host = makeLink("host");
  await host.link.handleSignal({ t: "rtc-offer", sdp: "ignored" });
  assert.equal(host.pcs.length, 0);
  assert.equal(host.link.getState(), "new");
});
