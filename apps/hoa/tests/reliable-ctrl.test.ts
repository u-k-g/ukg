import { test } from "node:test";
import assert from "node:assert/strict";
import { CTRL_ACK_TYPE, ReliableCtrlReceiver, ReliableCtrlSender } from "../src/reliable-ctrl";

function makeHarness() {
  const sender = new ReliableCtrlSender({ retryMs: 250, maxAttempts: 12 });
  const receiver = new ReliableCtrlReceiver();
  const delivered: Array<Record<string, unknown>> = [];
  const sent: Array<{ transport: "ctrl" | "ws"; msg: Record<string, unknown> }> = [];
  let p2pOpen = true;
  let dropNextP2P = false;
  let dropNextWs = false;
  let dropNextAck = false;
  let dropAll = false;
  let ackCount = 0;
  let time = 0;

  const deliver = (transport: "ctrl" | "ws", wire: Record<string, unknown>): boolean => {
    sent.push({ transport, msg: wire });
    let dropped = dropAll;
    if (transport === "ctrl" && dropNextP2P) {
      dropNextP2P = false;
      dropped = true;
    }
    if (transport === "ws" && dropNextWs) {
      dropNextWs = false;
      dropped = true;
    }
    if (dropped) return true; // transport accepted it, but it was lost in flight
    receiver.handleIncoming("client-1", wire, {
      sendAck: (msgId) => {
        ackCount++;
        if (dropNextAck) {
          dropNextAck = false;
          return;
        }
        sender.handleAck({ t: CTRL_ACK_TYPE, msgId });
      },
      deliver: (m) => delivered.push(m),
    });
    return true;
  };
  const send = (wire: Record<string, unknown>): boolean =>
    p2pOpen ? deliver("ctrl", wire) : deliver("ws", wire);

  return {
    sender,
    receiver,
    delivered,
    sent,
    send,
    set p2pOpen(v: boolean) {
      p2pOpen = v;
    },
    set dropNextP2P(v: boolean) {
      dropNextP2P = v;
    },
    set dropNextAck(v: boolean) {
      dropNextAck = v;
    },
    set dropAll(v: boolean) {
      dropAll = v;
    },
    get ackCount() {
      return ackCount;
    },
    get time() {
      return time;
    },
    set time(v: number) {
      time = v;
    },
  };
}

test("reliable ctrl (a): dropped first delivery retransmits over WS fallback after 250ms once", () => {
  const h = makeHarness();
  h.p2pOpen = true;
  h.dropNextP2P = true;
  const first = h.sender.sendWithId("s:1", { t: "trigger" }, h.send, 0);
  assert.equal(first, true, "handed to P2P transport");
  assert.equal(h.delivered.length, 0, "dropped before receiver");
  assert.equal(h.sender.pendingCount(), 1, "tracked as unacked");
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]!.transport, "ctrl");

  // Link fails: next sends go over WS relay.
  h.p2pOpen = false;
  h.sender.tick(249, h.send);
  assert.equal(h.sent.length, 1, "no retransmit before retry interval");
  h.sender.tick(250, h.send);
  assert.equal(h.sent.length, 2, "retransmitted after 250ms");
  assert.equal(h.sent[1]!.transport, "ws", "retransmit uses fallback WS path");
  assert.equal(h.sent[1]!.msg.msgId, "s:1");
  assert.equal(h.sent[1]!.msg.t, "trigger");
  assert.equal(h.delivered.length, 1, "action delivered exactly once");
  assert.equal(h.sender.pendingCount(), 0, "ACK cleared pending");
});

test("reliable ctrl (b): processed action with lost ACK retransmits but never re-executes", () => {
  const h = makeHarness();
  h.p2pOpen = true;
  h.dropNextAck = true;
  h.sender.sendWithId("s:2", { t: "join_team", team: 1 }, h.send, 0);
  assert.equal(h.delivered.length, 1, "first receipt delivered to game handler");
  assert.equal(h.sender.pendingCount(), 1, "sender still waiting because ACK was lost");

  h.sender.tick(250, h.send);
  assert.equal(h.sent.length, 2, "sender retransmitted");
  assert.equal(h.delivered.length, 1, "duplicate receipt is NOT re-delivered");
  assert.equal(h.ackCount, 2, "receiver ACKed the duplicate receipt again");
  assert.equal(h.sender.pendingCount(), 0, "second ACK clears pending");
});

test("reliable ctrl (c): normal open DataChannel delivers once with no retransmit", () => {
  const h = makeHarness();
  h.p2pOpen = true;
  h.sender.sendWithId("s:3", { t: "config", bloodMode: true }, h.send, 0);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]!.transport, "ctrl");
  assert.equal(h.delivered.length, 1);
  assert.equal(h.sender.pendingCount(), 0);
  h.sender.tick(250, h.send);
  h.sender.tick(5000, h.send);
  assert.equal(h.sent.length, 1, "no retransmission once ACKed");
});

test("reliable ctrl (d): retry cap drops cleanly after 12 attempts", () => {
  const h = makeHarness();
  h.p2pOpen = true;
  h.dropAll = true;
  h.sender.sendWithId("s:4", { t: "kamikaze" }, h.send, 0);
  let now = 0;
  for (let i = 0; i < 30; i++) {
    now += 250;
    h.sender.tick(now, h.send);
  }
  assert.equal(h.sent.length, 12, "initial + 11 retries = 12 attempts max");
  assert.equal(h.sender.pendingCount(), 0, "unacked entry dropped cleanly");
  // Further ticks do nothing (no runaway retries).
  h.sender.tick(now + 5000, h.send);
  assert.equal(h.sent.length, 12);
  assert.equal(h.delivered.length, 0);
});

test("reliable ctrl receiver dedups per client with bounded 128-entry history", () => {
  const receiver = new ReliableCtrlReceiver();
  const delivered: string[] = [];
  let acks = 0;
  const hooks = {
    sendAck: () => {
      acks++;
    },
    deliver: (msg: Record<string, unknown>) => delivered.push(String(msg.msgId)),
  };
  for (let i = 1; i <= 128; i++) {
    receiver.handleIncoming("a", { t: "trigger", msgId: `m:${i}` }, hooks);
  }
  assert.equal(delivered.length, 128);
  receiver.handleIncoming("a", { t: "trigger", msgId: "m:1" }, hooks);
  receiver.handleIncoming("b", { t: "trigger", msgId: "m:1" }, hooks);
  assert.equal(delivered.length, 129, "evicted id accepted for a, new client b accepted");
  assert.equal(acks, 130, "every receipt including duplicates is ACKed");
  assert.equal(receiver.seenCount("a"), 128);
});
