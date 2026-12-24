// Pure reliable-delivery helper for phone -> host ctrl actions.
// Sender stamps a monotonic msgId, sends on the preferred transport, and
// retransmits unacked messages until the receiver ACKs or attempts run out.
// Receiver ACKs every receipt (including duplicates) and dedups msgIds per
// logical client so an action is delivered to the game core at most once.

export const CTRL_ACK_TYPE = "__ctrl_ack";
export const CTRL_RETRY_MS = 250;
export const CTRL_MAX_ATTEMPTS = 12;
export const CTRL_DEDUP_HISTORY = 128;

export type CtrlSendFn = (msg: Record<string, unknown>) => boolean;

export interface PendingCtrlEntry {
  msgId: string;
  data: Record<string, unknown>;
  lastSentAt: number;
  attempts: number;
}

export interface ReliableCtrlSenderOptions {
  retryMs?: number;
  maxAttempts?: number;
  nowMs?: () => number;
}

export class ReliableCtrlSender {
  private readonly pending = new Map<string, PendingCtrlEntry>();
  private readonly retryMs: number;
  private readonly maxAttempts: number;
  private readonly now: () => number;

  constructor(opts: ReliableCtrlSenderOptions = {}) {
    this.retryMs = opts.retryMs ?? CTRL_RETRY_MS;
    this.maxAttempts = opts.maxAttempts ?? CTRL_MAX_ATTEMPTS;
    this.now =
      opts.nowMs ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  }

  /** Stamps msgId onto data, sends once, and tracks it until acked or capped. */
  sendWithId(
    msgId: string,
    data: Record<string, unknown>,
    send: CtrlSendFn,
    now = this.now(),
  ): boolean {
    const base: Record<string, unknown> = { ...data };
    delete base.msgId;
    const entry: PendingCtrlEntry = {
      msgId,
      data: base,
      lastSentAt: now,
      attempts: 0,
    };
    // Track before sending so a synchronous ACK can clear the entry.
    this.pending.set(msgId, entry);
    let sent = false;
    try {
      sent = send({ ...base, msgId });
    } catch {
      this.pending.delete(msgId);
      return false;
    }
    if (this.pending.has(msgId)) entry.attempts = sent ? 1 : 0;
    return sent;
  }

  /** Retransmits unacked entries older than retryMs; drops after maxAttempts. */
  tick(now: number, send: CtrlSendFn): void {
    for (const [msgId, entry] of this.pending) {
      if (now - entry.lastSentAt < this.retryMs) continue;
      if (entry.attempts >= this.maxAttempts) {
        this.pending.delete(msgId);
        continue;
      }
      const sent = send({ ...entry.data, msgId: entry.msgId });
      entry.lastSentAt = now;
      if (sent) entry.attempts += 1;
      // When attempts reaches maxAttempts, the next tick drops the entry; a
      // late ACK before then still clears it cleanly.
    }
  }

  /** Intercepts an internal ACK. Returns true when the message was an ACK. */
  handleAck(msg: Record<string, unknown>): boolean {
    if (msg.t !== CTRL_ACK_TYPE) return false;
    const msgId = typeof msg.msgId === "string" ? msg.msgId : "";
    if (msgId !== "") this.pending.delete(msgId);
    return true;
  }

  pendingCount(): number {
    return this.pending.size;
  }

  pendingEntries(): PendingCtrlEntry[] {
    return [...this.pending.values()].map((e) => ({ ...e }));
  }

  clear(): void {
    this.pending.clear();
  }
}

export interface ReliableCtrlReceiveHooks {
  sendAck(msgId: string): void;
  deliver(msg: Record<string, unknown>): void;
}

export class ReliableCtrlReceiver {
  private readonly seen = new Map<string, string[]>();
  private readonly historySize: number;

  constructor(historySize = CTRL_DEDUP_HISTORY) {
    this.historySize = Math.max(1, historySize);
  }

  /**
   * Handles an incoming ctrl message: ACKs every receipt carrying msgId (even
   * duplicates), and delivers only the first occurrence of each msgId per key.
   */
  handleIncoming(
    clientKey: string,
    msg: Record<string, unknown>,
    hooks: ReliableCtrlReceiveHooks,
  ): boolean {
    const msgId = typeof msg.msgId === "string" ? msg.msgId : "";
    if (msgId !== "") {
      hooks.sendAck(msgId);
      if (!this.accept(clientKey, msgId)) return false;
    }
    hooks.deliver(msg);
    return true;
  }

  accept(clientKey: string, msgId: string): boolean {
    const list = this.seen.get(clientKey) ?? [];
    if (list.includes(msgId)) return false;
    list.push(msgId);
    if (list.length > this.historySize) list.shift();
    this.seen.set(clientKey, list);
    return true;
  }

  forget(clientKey: string): void {
    this.seen.delete(clientKey);
  }

  seenCount(clientKey: string): number {
    return this.seen.get(clientKey)?.length ?? 0;
  }
}
