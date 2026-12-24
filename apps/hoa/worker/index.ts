// Cloudflare Worker entry for THE HOA: static assets plus the room WebSocket
// relay routes backed by the HoaRoom Durable Object.

export { HoaRoom } from "./room-do";

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  ROOMS: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
}

const ROOM_RE = /^[A-Za-z0-9]{4,12}$/;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/api/health" || url.pathname === "/api/info") {
    return Promise.resolve(jsonResponse(200, { ok: true, name: "THE HOA", mode: "cloudflare" }));
  }

  if (url.pathname === "/api/ws") {
    const upgrade = (request.headers.get("upgrade") || "").toLowerCase();
    if (upgrade !== "websocket") {
      return Promise.resolve(jsonResponse(426, { error: "Expected WebSocket upgrade" }));
    }
    const rawRoom = url.searchParams.get("room") ?? "HOME";
    if (!ROOM_RE.test(rawRoom)) {
      return Promise.resolve(jsonResponse(400, { error: "Invalid room" }));
    }
    const room = rawRoom.toUpperCase();
    const id = env.ROOMS.idFromName(room);
    return env.ROOMS.get(id).fetch(request);
  }

  if (url.pathname.startsWith("/api/")) {
    return Promise.resolve(jsonResponse(404, { error: "Not found" }));
  }

  return env.ASSETS.fetch(request);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
