// Durable Object room relay for THE HOA.
//
// One HoaRoom instance per room code relays small JSON envelopes between the
// big-screen host socket and phone controller sockets using the WebSocket
// Hibernation API (ctx.acceptWebSocket). No game logic lives here.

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
  send(data: string): void;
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

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function safeSend(ws: WebSocketLike, data: string): void {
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
      return jsonResponse(400, { error: "Invalid room" });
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
          safeSend(sock, '{"t":"__replaced"}');
          safeClose(sock, 4001, "replaced");
        } else if (other.role === "controller" && sock.readyState === WS_OPEN) {
          controllers.push({ id: other.id, sock });
        }
      }
      safeSend(
        server,
        JSON.stringify({
          t: "__init",
          controllers: controllers.map((c) => c.id),
          room,
        }),
      );
      for (const controller of controllers) {
        safeSend(controller.sock, '{"t":"__rehello"}');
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
        const payload = JSON.stringify({ t: "__peer_join", id: meta.id });
        for (const screen of screens) safeSend(screen, payload);
      } else {
        safeSend(server, '{"t":"__waiting_host"}');
      }
    }

    return new Response(null, { status: 101, webSocket: client } as unknown as ResponseInit);
  }

  webSocketMessage(ws: WebSocketLike, message: unknown): void {
    if (typeof message !== "string") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const msg = parsed as Record<string, unknown>;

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

    if (meta.role === "controller") {
      if (msg.t === "ping") {
        safeSend(ws, JSON.stringify({ t: "pong", ts: msg.ts }));
        return;
      }
      // Message was already validated as a JSON object; splice it directly into
      // the __from envelope instead of re-stringifying msg.
      const payload = `{"t":"__from","id":${JSON.stringify(meta.id)},"data":${message}}`;
      for (const sock of this.ctx.getWebSockets()) {
        const other = this.getMeta(sock);
        if (other && other.role === "screen" && sock.readyState === WS_OPEN) {
          safeSend(sock, payload);
        }
      }
      return;
    }

    if (msg.t !== "__to" || typeof msg.to !== "string") return;
    if (!msg.data || typeof msg.data !== "object") return;
    const data = JSON.stringify(msg.data);
    const targetAll = msg.to === "*";
    for (const sock of this.ctx.getWebSockets()) {
      const other = this.getMeta(sock);
      if (!other || other.role !== "controller" || sock.readyState !== WS_OPEN) continue;
      if (targetAll) {
        safeSend(sock, data);
      } else if (other.id === msg.to) {
        safeSend(sock, data);
        break;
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
      const payload = JSON.stringify({ t: "__peer_leave", id: meta.id });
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
    const payload = '{"t":"__host_offline"}';
    for (const sock of this.ctx.getWebSockets()) {
      const other = this.getMeta(sock);
      if (other && other.role === "controller" && sock.readyState === WS_OPEN) {
        safeSend(sock, payload);
      }
    }
  }
}
