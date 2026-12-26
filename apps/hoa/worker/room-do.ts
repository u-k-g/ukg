// Durable Object binary room relay for THE HOA.
//
// One HoaRoom instance per room code relays compact binary frames between the
// big-screen host socket and phone controller sockets using the WebSocket
// Hibernation API (ctx.acceptWebSocket). Inspects only header bytes and
// forwards raw payload slices with zero JSON parsing or stringifying.

import {
  OP_HOST_OFFLINE,
  OP_PEER_JOIN,
  OP_PEER_LEAVE,
  OP_PING,
  OP_PONG,
  OP_REHELLO,
  OP_RELAY_ALL,
  OP_RELAY_FROM,
  OP_RELAY_TO,
  OP_REPLACED,
  OP_WAITING_HOST,
  PING_PACKET_BYTES,
  encodeDoInit,
  encodeOp1Copy,
  encodePeerEvent,
  encodeRelayFrom,
  toBytes,
} from "../src/wire";

export type RoomRole = "screen" | "controller";

export interface SocketMeta {
  id: string;
  role: RoomRole;
  room: string;
  winStart: number;
  count: number;
}

export interface WebSocketLike {
  readyState: number;
  send(data: ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export interface DurableObjectStateLike {
  acceptWebSocket(ws: WebSocketLike): void;
  getWebSockets(): WebSocketLike[];
  storage?: unknown;
}

interface WebSocketPairLike {
  0: WebSocketLike;
  1: WebSocketLike;
}

declare const WebSocketPair: {
  new (): WebSocketPairLike;
};

const WS_OPEN = 1;
const ROOM_RE = /^[A-Za-z0-9]{4,12}$/;
const RATE_WINDOW_MS = 2000;
const RATE_LIMIT = 250;

const utf8Dec = new TextDecoder();
const FRAME_REPLACED = encodeOp1Copy(OP_REPLACED);
const FRAME_REHELLO = encodeOp1Copy(OP_REHELLO);
const FRAME_WAITING_HOST = encodeOp1Copy(OP_WAITING_HOST);
const FRAME_HOST_OFFLINE = encodeOp1Copy(OP_HOST_OFFLINE);
const SCRATCH_PONG = new Uint8Array(PING_PACKET_BYTES);

function safeSend(ws: WebSocketLike, data: Uint8Array): void {
  try {
    if (ws.readyState === WS_OPEN) ws.send(data);
  } catch {
    // A socket that closed between the check and the send is not fatal.
  }
}

function safeClose(ws: WebSocketLike, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Closing an already-closed socket throws in some runtimes.
  }
}

function readMeta(ws: WebSocketLike): SocketMeta | null {
  let raw: unknown;
  try {
    raw = ws.deserializeAttachment();
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Partial<SocketMeta>;
  if (typeof m.id !== "string") return null;
  if (m.role !== "screen" && m.role !== "controller") return null;
  return {
    id: m.id,
    role: m.role,
    room: typeof m.room === "string" ? m.room : "HOME",
    winStart: typeof m.winStart === "number" ? m.winStart : 0,
    count: typeof m.count === "number" ? m.count : 0,
  };
}

function makeSocketId(role: RoomRole): string {
  const rand = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  return (role === "screen" ? "s_" : "c_") + rand;
}

export class HoaRoom {
  private readonly ctx: DurableObjectStateLike;
  private readonly closedIds = new Set<string>();
  private readonly metaCache = new WeakMap<WebSocketLike, SocketMeta>();

  constructor(ctx: DurableObjectStateLike, _env: unknown) {
    this.ctx = ctx;
  }

  private getMeta(ws: WebSocketLike): SocketMeta | null {
    const cached = this.metaCache.get(ws);
    if (cached) return cached;
    const loaded = readMeta(ws);
    if (loaded) this.metaCache.set(ws, loaded);
    return loaded;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const rawRoom = url.searchParams.get("room") ?? "HOME";
    if (!ROOM_RE.test(rawRoom)) {
      return new Response('{"error":"Invalid room"}', {
        status: 400,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    const room = rawRoom.toUpperCase();
    const role: RoomRole = url.searchParams.get("role") === "screen" ? "screen" : "controller";

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocketLike, WebSocketLike];
    this.ctx.acceptWebSocket(server);

    const meta: SocketMeta = {
      id: makeSocketId(role),
      role,
      room,
      winStart: Date.now(),
      count: 0,
    };
    server.serializeAttachment(meta);
    this.metaCache.set(server, meta);

    if (role === "screen") {
      const sockets = this.ctx.getWebSockets();
      const controllers: Array<{ id: string; sock: WebSocketLike }> = [];
      for (const sock of sockets) {
        const other = this.getMeta(sock);
        if (!other) continue;
        if (other.role === "screen" && other.id !== meta.id) {
          // Tell the old screen it was replaced before closing with an
          // application code so it does not auto-reconnect and fight forever.
          safeSend(sock, FRAME_REPLACED);
          safeClose(sock, 4001, "replaced");
        } else if (other.role === "controller" && sock.readyState === WS_OPEN) {
          controllers.push({ id: other.id, sock });
        }
      }
      safeSend(
        server,
        encodeDoInit(
          room,
          controllers.map((c) => c.id),
        ),
      );
      for (const controller of controllers) {
        safeSend(controller.sock, FRAME_REHELLO);
      }
    } else {
      const screens: WebSocketLike[] = [];
      for (const sock of this.ctx.getWebSockets()) {
        const other = this.getMeta(sock);
        if (other && other.role === "screen" && sock.readyState === WS_OPEN) {
          screens.push(sock);
        }
      }
      if (screens.length > 0) {
        const payload = encodePeerEvent(OP_PEER_JOIN, meta.id);
        for (const screen of screens) safeSend(screen, payload);
      } else {
        safeSend(server, FRAME_WAITING_HOST);
      }
    }

    return new Response(null, { status: 101, webSocket: client } as unknown as ResponseInit);
  }

  webSocketMessage(ws: WebSocketLike, message: unknown): void {
    if (!(message instanceof ArrayBuffer) && !ArrayBuffer.isView(message)) return;
    const bytes = toBytes(message as ArrayBuffer | ArrayBufferView);
    if (bytes.byteLength < 1) return;

    const meta = this.getMeta(ws);
    if (!meta) return;

    const now = Date.now();
    if (now - meta.winStart > RATE_WINDOW_MS) {
      meta.winStart = now;
      meta.count = 0;
    }
    meta.count += 1;
    try {
      ws.serializeAttachment(meta);
    } catch {
      // Attachment persistence should not block message delivery.
    }
    if (meta.count > RATE_LIMIT) {
      safeClose(ws, 1008, "rate limit");
      return;
    }

    const op = bytes[0]!;
    if (meta.role === "controller") {
      if (op === OP_PING && bytes.byteLength >= PING_PACKET_BYTES) {
        // Echo timestamp bytes verbatim with OP_PONG (zero decode/encode).
        SCRATCH_PONG[0] = OP_PONG;
        SCRATCH_PONG.set(bytes.subarray(1, PING_PACKET_BYTES), 1);
        safeSend(ws, SCRATCH_PONG);
        return;
      }
      // Splice raw binary payload directly into OP_RELAY_FROM envelope.
      const payload = encodeRelayFrom(meta.id, bytes);
      for (const sock of this.ctx.getWebSockets()) {
        const other = this.getMeta(sock);
        if (other && other.role === "screen" && sock.readyState === WS_OPEN) {
          safeSend(sock, payload);
        }
      }
      return;
    }

    // Host -> controllers: relay raw binary slice with zero decoding.
    if (op === OP_RELAY_ALL) {
      const inner = bytes.subarray(1);
      if (inner.byteLength === 0) return;
      for (const sock of this.ctx.getWebSockets()) {
        const other = this.getMeta(sock);
        if (other && other.role === "controller" && sock.readyState === WS_OPEN) {
          safeSend(sock, inner);
        }
      }
      return;
    }
    if (op === OP_RELAY_TO && bytes.byteLength >= 2) {
      const idLen = bytes[1]!;
      if (bytes.byteLength < 2 + idLen) return;
      const targetId = utf8Dec.decode(bytes.subarray(2, 2 + idLen));
      const inner = bytes.subarray(2 + idLen);
      if (inner.byteLength === 0) return;
      for (const sock of this.ctx.getWebSockets()) {
        const other = this.getMeta(sock);
        if (!other || other.role !== "controller" || sock.readyState !== WS_OPEN) continue;
        if (other.id === targetId) {
          safeSend(sock, inner);
          break;
        }
      }
    }
  }

  webSocketClose(ws: WebSocketLike, code: number, reason: string, _wasClean: boolean): void {
    this.handleDisconnect(ws, code || 1000, reason || "");
  }

  webSocketError(ws: WebSocketLike, _err: unknown): void {
    this.handleDisconnect(ws, 1011, "error");
  }

  private handleDisconnect(ws: WebSocketLike, code: number, reason: string): void {
    const meta = this.getMeta(ws);
    this.metaCache.delete(ws);
    safeClose(ws, code, reason);
    if (!meta) return;
    if (this.closedIds.has(meta.id)) return;
    this.closedIds.add(meta.id);

    if (meta.role === "controller") {
      const payload = encodePeerEvent(OP_PEER_LEAVE, meta.id);
      for (const sock of this.ctx.getWebSockets()) {
        const other = this.getMeta(sock);
        if (other && other.role === "screen" && sock.readyState === WS_OPEN) {
          safeSend(sock, payload);
        }
      }
      return;
    }

    const otherScreenOpen = this.ctx.getWebSockets().some((sock) => {
      const other = this.getMeta(sock);
      return other?.role === "screen" && other.id !== meta.id && sock.readyState === WS_OPEN;
    });
    if (otherScreenOpen) return;
    for (const sock of this.ctx.getWebSockets()) {
      const other = this.getMeta(sock);
      if (other && other.role === "controller" && sock.readyState === WS_OPEN) {
        safeSend(sock, FRAME_HOST_OFFLINE);
      }
    }
  }
}

// Re-export opcode so callers/tests have a single reference if needed.
export { OP_RELAY_FROM };
