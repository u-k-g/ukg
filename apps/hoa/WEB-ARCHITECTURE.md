# THE HOA — Pure Browser Hosting Architecture Contract (Way B)

Goal: opening `https://hoa.ukg.one` on any big screen **hosts** THE HOA immediately (no separate program on the host computer). People scan QR codes with phones and play. All game physics and rules stay in pure Blood compiled to WebAssembly (`game-core.wasm`) running locally in the host browser. Cloudflare serves static assets from edge and relays small control/signaling messages through a Durable Object per room (`wss://hoa.ukg.one/api/ws`).

Networking handles **both**:

- **Same WiFi (LAN):** direct WebRTC DataChannel peer-to-peer over local IP candidates (~1–5 ms RTT).
- **Different networks (internet / cellular):** WebRTC DataChannel via STUN-discovered public candidates when NAT allows (direct UDP peer-to-peer); otherwise automatic Durable Object WebSocket relay through Cloudflare edge.

All gameplay traffic **never** touches a separate native binary. Keep existing `?fixture=` offline fixture mode working for visual/unit tests.

## 1. Blood WASM ABI (`game-core.wasm`)

Build command (pinned Blood 0.0.21 via `blood-env.cjs`):
`blood build hoa.wasm_api --cdylib --target wasm32-unknown-unknown --symbols -o <out>/game-core.wasm`

`--cdylib` exports `memory`, `blood_alloc(size, align) -> ptr` (numeric pointer in wasm32 — JS treats as Number), and `blood_free(ptr, size, align)`. Call `exports.__wasm_call_ctors?.()` once right after instantiation if present.

`package.blood` for the generated wasm package MUST include `ffi` symbols listing every `@export` name and linker flags per verified recipe in `/home/ukg/01-projects/the-neighborhood/research/06-blood-graphics-wasm-net-audio.md` (section 2, lines ~203–260 — read exact syntax from a verified scratch wasm package in `/home/ukg/01-projects/the-neighborhood/scratch-blood-gfx` too). Pure `std.json` and core `hoa` logic work in wasm; do NOT include socket/host files (`host.blood`, `ws.blood`, `main.blood` native server entry, `net_tests.blood`) in the wasm package — include core modules only (`math.blood`, `data.blood`, `physics.blood`, `layouts.blood`, `game.blood`, `weapons.blood`, `ai.blood`, `json.blood` — plus `testkit.blood` ONLY if needed to compile, prefer excluding). `layouts.blood` has `load_layouts_dir` using `Fs`; Blood prunes uncalled functions so keep it uncalled from wasm exports.

All `@export` functions below take and return **`f64`** (JS Numbers — pointers/lengths/handles/counts are integers <= 2^53 so `f64` avoids BigInt friction). Namespace `hoa`, file name `wasm_api.blood` so module is `hoa.wasm_api` and build target is `hoa.wasm_api`.

Exact exported symbols:

- `hoa_create(seed: f64) -> f64` — create a new `Game` (core `game_new(seed.to_u64())`) on heap, return numeric handle `h > 0`.
- `hoa_destroy(h: f64) -> f64` — release/destroy handle resources cleanly; return `1.0`.
- `hoa_configure(h: f64, ptr: f64, len: f64) -> f64` — read UTF-8 string at memory `(ptr,len)`: JSON `{"room": "CODE", "publicOrigin": "https://...", "lanOrigin": "..."}`. Apply core setters (`g.set_room`, `g.set_public_origin` — check `game.blood` for exact public setter names/signatures). Return `1.0` ok / `0.0` error.
- `hoa_load_layouts(h: f64, ptr: f64, len: f64) -> f64` — read UTF-8 JSON object `Record<string, string>` mapping layout id to **raw layout JSON file text** (e.g. `{"mansion":"{\"id\":\"mansion\",...}"}`). For each value string parse with core layout parser (find exact parser fn in `layouts.blood`, e.g. `parse_layout_json(...)`) and insert into `g.layouts` (`Map<str, Layout>` — verify field name in `game.blood`). Return number of layouts loaded (`15` expected), or `0.0` on failure.
- `hoa_tick(h: f64, steps: f64)` — call `g.tick()` `steps` times (fixed 0.02s per `g.tick()` in core).
- `hoa_on_message(h: f64, pidPtr: f64, pidLen: f64, msgPtr: f64, msgLen: f64) -> f64` — call `g.on_message(playerId, msgJson)`, write returned string into shared result buffer, return byte length (`0.0` if empty).
- `hoa_add_player(h: f64, idPtr: f64, idLen: f64, namePtr: f64, nameLen: f64) -> f64` — call `g.add_player(playerId, name)` (verify exact signature in `game.blood`), return `1.0` or `0.0`.
- `hoa_remove_player(h: f64, idPtr: f64, idLen: f64) -> f64` — call `g.remove_player(playerId)` (verify signature), return `1.0`.
- `hoa_lobby_json(h: f64) -> f64` — write `g.lobby_json()` into shared result buffer, return byte length.
- `hoa_view_json(h: f64, pidPtr: f64, pidLen: f64) -> f64` — write `g.controller_view_json(playerId)` into shared result buffer, return byte length.
- `hoa_snapshot_json(h: f64) -> f64` — write `g.snapshot_json()` (DRAINS `g.fx` and `g.sounds` once per call!) into shared result buffer, return byte length.
- `hoa_out_ptr() -> f64` — memory byte address of shared result buffer.
- `hoa_out_len() -> f64` — byte length of shared result buffer.

Shared result buffer contract: one module-level `std.bytes.Bytes` buffer reused via `.clear()` + `.push_str(s)` (grows capacity as needed and never shrinks pointer unexpectedly). JS **must copy/read** bytes into a JS `string` synchronously immediately after each call, BEFORE calling any other wasm function (single-threaded JS guarantees this). Never return borrowed pointers into temporary `str` locals without keeping the `Bytes` buffer alive across the JS read.

Input string passing from JS: `ptr = exports.blood_alloc(len, 1)` (verify return type is Number via Node test), write `TextEncoder` bytes into `new Uint8Array(exports.memory.buffer, ptr, len)` (re-create typed array view if memory grew), call export synchronously, then `exports.blood_free(ptr, len, 1)` in `finally`.

`package.blood` `ffi.symbols` must include ALL `@export` names listed above plus any external C symbols Blood requires per manifest rules (check compiler errors — `ffi.symbols does not admit C symbol ...` tells you what is missing). Exported `blood_alloc`/`blood_free`/`memory` come from `--cdylib` automatically.

## 2. TS `GameCoreEngine` interface (`src/wasm-core.ts`)

Pure TS interface so `RoomBridge` is unit-testable with `MockGameCore` and runnable with real `WasmGameCore`:

```ts
export interface GameCoreEngine {
  configure(cfg: { room: string; publicOrigin: string; lanOrigin: string }): void;
  loadLayouts(bundle: Record<string, string>): number;
  tick(steps: number): void;
  onMessage(playerId: string, msgJson: string): string;
  addPlayer(id: string, name: string): void;
  removePlayer(id: string): void;
  lobbyJson(): string;
  viewJson(playerId: string): string;
  snapshotJson(): string; // drains fx & sounds in core — call ONCE per frame!
}
```

`WasmGameCore` implements `GameCoreEngine` by loading/instantiating `game-core.wasm` via a factory `loadWasmGameCore(url?: string): Promise<WasmGameCore>` (fetch `/game-core.wasm` — use `WebAssembly.instantiate(bytes, {})` from `arrayBuffer()` or `instantiateStreaming` with try/catch fallback so MIME type never blocks load; also support injecting a pre-instantiated `WebAssembly.Instance` for Node tests). `close()` calls `hoa_destroy` and frees memory.

## 3. `RoomBridge` (`src/room-bridge.ts`)

Transport-agnostic host room logic (port behavior from working `apps/hoa/blood-server/main.blood` bridge — read it for exact handling of `local_join`, `fromScreen`, `bloodMode` config, master admin actions!).

Constructor dependencies injected (no global state):

- `core: GameCoreEngine`
- `opts: { room: string; publicOrigin: string }` — calls `core.configure({ room, publicOrigin, lanOrigin: publicOrigin })`.
- callbacks object:
  - `onToClient(clientId: string, msg: Record<string, unknown>): void`
  - `onToAllClients(msg: Record<string, unknown>): void` (for `lobby` updates)
  - `onLocalScreen(msg: Record<string, unknown>): void` (receives `lobby` updates AND per-frame `snapshot` objects including `t: "snapshot"` — local screen renders directly from this!)

Public methods:

- `handlePeerJoin(clientId: string): void` — track `clientId` in connected controller set (do NOT add Blood player until its `hello` arrives; send `welcome` when `hello` handled).
- `handlePeerLeave(clientId: string): void` — remove from sets/maps; if a player was added for `clientId`, call `core.removePlayer(clientId)`. Core handles master reassignment (`g.remove_player`).
- `handleClientMessage(clientId: string, msg: Record<string, unknown>): void` — handles controller messages arriving from network:
  - Transport dedup/strip: if `msg.t === "aim"` and `msg.seq` is number: if `seq <= lastSeq[clientId]` return (drop stale/out-of-order UDP); else record `lastSeq`. Strip transport meta keys `seq` and `msgId` before calling `core.onMessage` (`const clean = stripMeta(msg)`). Also dedup `msgId` strings for reliable `ctrl` messages (keep last 64 per client).
  - `hello` (`role === "controller"`): if not yet added, `core.addPlayer(clientId, msg.name || defaultName)`; track welcomed `clientId`. Reply immediately via `onToClient(clientId, { t: "welcome", id: clientId, role: "controller", room: opts.room, master: isMaster(clientId) })` and force-send current `lobby` and `view` for that client.
  - `ping`: reply `onToClient(clientId, { t: "pong", ts: msg.ts })` directly (DO also replies to ping directly; harmless).
  - `config` with `bloodMode` boolean: store `this.bloodMode`, forward config WITHOUT `bloodMode` key via `core.onMessage(clientId, json)` (also bridge enforces master permission? Core `config` handler already checks master — let core check, so pass `playerId = clientId` to `core.onMessage` normally!). Broadcast updated `lobby` immediately after config so `bloodMode` reaches everyone at once.
  - Other controller messages: forward to `core.onMessage(clientId, JSON.stringify(cleanMsg))`; if non-empty result string returned, `onToClient(clientId, JSON.parse(resultStr))`. Mark `lobbyDirty = true` after any state-changing client message so lobby broadcast check runs promptly.
- `handleLocalScreenMessage(msg: Record<string, unknown>): void` — called by big screen UI local buttons/mouse/keyboard (replaces WS `screen` role messages):
  - Replicate native bridge local screen behavior (`apps/hoa/blood-server/main.blood` — read how it mapped screen messages to a playerId):
    - Local player ID: use `"local-screen"` if bound via `local_join` (track `localJoined` flag); else effective admin player = `coreMasterId` or first human in `core` players (`lobby.masterId` from last lobby JSON works — read last lobby masterId!).
    - `local_join` (`{t:"local_join", team}`): if no player `"local-screen"` added yet, `core.addPlayer("local-screen", "This Screen")`; forward `{t:"join_team", team}` to `core.onMessage("local-screen", ...)`; mark `localJoined = true`; track `localPlayerId = "local-screen"`.
    - `aim` from local screen (`msg.fromScreen` or always local UI send): if `localJoined` route `core.onMessage(localPlayerId, ...)`; else route via `handleAim` / `on_message` of active turn's player — check what native bridge in `main.blood` did for `fromScreen` (it worked in Wave 2/3 browser E2E mouse drag fire — copy that exact working behavior!). Strip `fromScreen` if core rejects unknown keys (test — native core `aim` handling likely reads known keys via Cursor; test with `core.onMessage`).
    - `trigger` / `kamikaze` from local screen: route to `localPlayerId` if `localJoined` and matches active player, else fallback per `main.blood`.
    - Admin/UI messages (`start_game`, `start_solo`, `config` incl `bloodMode`, `set_weapons`, `set_layouts`, `preview_layout`, `ui_page`, `pause`, `next_round`, `quit_match`, `join_team`, `rename`): route to `localPlayerId` if `localJoined` else to `masterId` (so big screen Start Match / Solo vs AI / Settings always work even before any phone joins!). Handle `bloodMode` key in `config` in bridge like controller config (update `this.bloodMode` and forward stripped config). Also always allow `bloodMode` from local screen regardless of master if needed — bridge updates `this.bloodMode` locally before forwarding other config fields.
- `tickFrame(dtSeconds: number): void` — called once per animation frame by host:
  - Clamp `dtSeconds` to `[0, 0.1]`; accumulate; run `core.tick(steps)` in fixed 0.02s steps (max 5 steps per frame; if paused core `g.tick()` handles freeze internally — verify core pauses inside `tick()` — native bridge called `g.tick()` every 50 Hz regardless of pause so match it!).
  - Compute `L = JSON.parse(core.lobbyJson())`; override `L.publicOrigin = this.publicOrigin`, `L.lanOrigin = this.publicOrigin`, `L.bloodMode = this.bloodMode` (and `L.joinPath = "/play?room=" + this.opts.room`); serialize `str = JSON.stringify(L)`; if `str !== lastLobbyStr` (or `forceLobby`): update `lastLobbyStr`, `onLocalScreen(L)` and `onToAllClients(L)`.
  - For each connected controller `clientId` that has completed `hello`: compute `view = JSON.parse(core.viewJson(clientId))`; compare `vStr` with `lastViewStr[clientId]`; if changed: `lastViewStr = vStr`, `onToClient(clientId, view)` (view includes timer integer so 1s timer updates flow automatically — ALSO forward `hud` if desired, not required). Also compute `master = (L.masterId === clientId)` and if changed since last sent per client, `onToClient(clientId, { t: "master", master })`.
  - Every animation frame (or throttled to 60 Hz — once per RAF): `snap = JSON.parse(core.snapshotJson())`; `onLocalScreen({ ...snap, t: "snapshot" })` (delivers FX/sounds to local renderer exactly once! Never call `snapshotJson` more than once per frame or FX/sounds get drained early!).

## 4. WebSocket envelopes & Durable Object relay (`worker/`)

Paths on Cloudflare Worker (`worker/index.ts`):

- `GET /api/health` -> `200` JSON `{"ok":true,"name":"THE HOA","mode":"cloudflare"}`.
- `GET /api/info` -> `200` JSON `{"ok":true,"name":"THE HOA","mode":"cloudflare"}`.
- `GET /api/ws` -> expects `Upgrade: websocket` (else 426 JSON `{error:"Expected WebSocket upgrade"}`). Query params: `room` (default `"HOME"`, validate `^[A-Za-z0-9]{4,12}$`, uppercase), `role` (`"screen"` or `"controller"`, default `"controller"`). Route to `env.ROOMS.get(env.ROOMS.idFromName(room))` via `stub.fetch(request)`.
- Non-`/api` paths -> `env.ASSETS.fetch(request)`.

`HoaRoom` Durable Object class (`worker/room-do.ts`, re-exported from `worker/index.ts` so bundler & Alchemy see `export { HoaRoom }`):

- Plain exported class `HoaRoom` with `constructor(ctx, env)` where `ctx` has `acceptWebSocket(ws)`, `getWebSockets()`, optional `setWebSocketAutoResponse(...)` (do NOT import `cloudflare:workers` if `tsrs` types not installed — use minimal local structural interfaces like `uniden-r` worker; no `extends` needed at runtime, Workers instantiates exported class with `(state, env)`). Use **WebSocket Hibernation API** (`ctx.acceptWebSocket(ws)` — never `ws.accept()`).
- Attachment per socket via `ws.serializeAttachment({ id, role })` (`id` = `"s_" + rand` or `"c_" + rand` using `crypto.randomUUID()` stripped — unique socket ID used by bridge as `clientId`!): read via `ws.deserializeAttachment()` with fallback reassign if null (handles hibernation wake cleanly).
- On upgrade in `fetch` (called with `new Request` forwarded from Worker): `new WebSocketPair()` -> `client`, `server`; set `role` from query param (`screen` or `controller`), room from query; `ctx.acceptWebSocket(server)`; serialize attachment.
  - If `role === "screen"`: close any OTHER currently open `screen` sockets with code 1000 reason `"replaced"` (only one active screen host per room — refreshing TV cleanly takes over); collect current `controller` attachment IDs and send new screen JSON `{t:"__init", controllers: [...ids], room}`; ALSO for each existing controller socket send `{t:"__rehello"}` so phones resend their `hello` to the new screen instance.
  - If `role === "controller"`: find `screen` socket(s); if screen exists send screen `{t:"__peer_join", id: controllerSocketId}`; if no screen yet, still store attachment and send controller `{t:"__waiting_host"}` (phone shows friendly waiting banner on `__waiting_host` — see client notes).
  - Return `new Response(null, { status: 101, webSocket: client } as ResponseInit)` — in Workers/workerd returning `{ webSocket: client }` works via `new Response(null, { status: 101, headers: ..., webSocket: client })` cast — verify syntax with local `workerd` test (in TS use `new Response(null, { status: 101, webSocket: client } as unknown as ResponseInit)`).
- `webSocketMessage(ws, message)`: accept string only (`typeof message === "string"`); parse JSON safely (ignore non-JSON); apply per-socket rate window (allow up to 120 msgs per 2s window — resets window counter via `Date.now()`; close with 1008 on sustained flooding).
  - If sender role `controller`:
    - If `msg.t === "ping"`: reply directly to sender `JSON.stringify({t:"pong", ts: msg.ts})` (instant DO-level ping!). Note `rtc-*` messages and game messages forward to screen.
    - Forward to all open `screen` sockets: `JSON.stringify({t:"__from", id: senderId, data: msg})`.
  - If sender role `screen`:
    - Expect `{t:"__to", to: string, data: Record<string, unknown>}` (`to === "*"` means all controller sockets, else matching `attachment.id`).
    - Deliver `JSON.stringify(msg.data)` via `sock.send(...)` to matching open controller sockets. Do NOT echo back to screen.
- `webSocketClose(ws, code, reason, wasClean)` / `webSocketError(ws, err)`:
  - Close socket safely (`try { ws.close(code || 1000, reason || "") } catch {}` — avoid recursive close error), read attachment first.
  - If controller left: send screen `{t:"__peer_leave", id}` (if any screen open).
  - If screen closed and no other `screen` socket remains open: broadcast to all remaining controllers JSON `{t:"__host_offline"}` (phone handles `__host_offline` by showing friendly "Big screen disconnected — reopening on another tab works too" banner on its current view — small clean handler in `controller.ts`!).
- `setWebSocketAutoResponse` optional (not needed since app JSON ping handled in `webSocketMessage` — `webSocketMessage` wakes object briefly which is fine at low rates).

Phone WS URL in `src/net.ts` (update it — currently connects to `/api/ws` with room only inside `hello`): connect to `(proto)://host/api/ws?room=<encodeURIComponent(room)>&role=controller`. Screen session WS URL: `.../api/ws?room=<room>&role=screen`.

## 5. WebRTC DataChannel mesh + failover (`src/webrtc-link.ts`)

Transport between each phone browser and host browser (star: phones only link to host screen).

Signaling messages over the DO WebSocket channel (JS-level, intercepted before game core/bridge — never passed to Blood `on_message`):

- Phone → host (sent via phone WS raw JSON — DO wraps in `__from` for screen session to inspect):
  - `{t:"rtc-start"}` — phone asks host to create WebRTC offer for this peer (phone sends after WS open / on `__peer_join` hello flow; host dedups by `clientId` — if link already connecting/open ignore repeated `rtc-start`).
  - `{t:"rtc-answer", sdp: string}` — answer SDP.
  - `{t:"rtc-ice", candidate: object | null}` — ICE candidate or end-of-candidates (`null`).
- Host → phone (host wraps in DO envelope `{t:"__to", to: clientId, data: {t:"rtc-offer"|"rtc-ice", to: clientId, ...}}` so DO delivers `data` directly to that phone socket):
  - `{t:"rtc-offer", to: clientId, sdp: string}`
  - `{t:"rtc-ice", to: clientId, candidate: object | null}`

`PeerLink` behavior (shared implementation for host-per-peer and phone single-peer):

- `new RTCPeerConnection({ iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }, { urls: ["stun:stun.l.google.com:19302"] }], iceCandidatePoolSize: 4 })` (STUN only, NO TURN so never TCP-TURN relays).
- **Host creates both DataChannels** before creating offer:
  - `aim`: `pc.createDataChannel("aim", { ordered: false, maxRetransmits: 0 })` (latest aim only — never retransmit stale aim positions!)
  - `ctrl`: `pc.createDataChannel("ctrl", { ordered: true })` (reliable ordered — taps, buttons, state updates)
- **Phone receives channels via `pc.ondatachannel`** (`event.channel.label` -> store `"aim"` and `"ctrl"`).
- `onicecandidate` -> `sendSignal({ t: "rtc-ice", candidate: ev.candidate ? ev.candidate.toJSON() : null })`.
- `onconnectionstatechange` / channel `onclose` / `onerror`: update `state` -> `"new" | "connecting" | "open" | "closed" | "failed"`.
- Link considered `open` only when **both** `aim` and `ctrl` channels have `readyState === "open"`.
- Heartbeat: while `open`, send `{t:"__p2p_ping", ts}` on `ctrl` every 2000 ms (internal transport message — NOT game message, strip on receive!); peer replies `{t:"__p2p_pong", ts}` on `ctrl` immediately; compute `rttMs` (EMA or latest); consecutive missed heartbeats (>6s) mark link degraded (treat not ready -> sender uses WS fallback until recovered).
- `sendAim(msg: object): boolean` — sends JSON.stringify(msg) on `aim` channel if `open` and ready, returns `true`; else returns `false` (caller falls back to WS).
- `sendCtrl(msg: object): boolean` — sends JSON.stringify(msg) on `ctrl` channel if `open` and healthy, returns `true`; else `false` (caller falls back to WS).
- `onMessage` callback / handler filter: messages arriving on DataChannels that start with `__p2p_` are consumed internally (ping/pong); everything else delivered to game/bridge callback. Distinguish aim messages from ctrl messages by which channel they arrived on so host `RoomBridge` knows `aim` channel payload is `aim` (`seq` dedup handles duplicates if fallback also sent it).
- Cleanup: `close()` closes both channels and `pc.close()`.

## 6. Failover & seq / msgId rules (both sender and receiver implement)

- Every `aim` message sent by phone includes `seq` (integer incrementing per phone starting at 1): `{t:"aim", distance, degree, cancelled, touch, seq}`.
  - Receiver (host bridge / session) tracks `lastAimSeq[clientId]`: if `seq` present and `<= lastAimSeq`, **drop** (stale or duplicate from fallback). Else set `lastAimSeq = seq` and forward copy WITHOUT `seq` to `core.onMessage` (unless core accepts unknown fields — stripping is safe and guaranteed). Keep stripping `seq` before calling `core.onMessage` so Blood JSON parser only sees canonical fields.
- `ctrl` important messages from phone (`trigger`, `kamikaze`, button messages like `join_team`, `config`, `pause`, `next_round`, `quit_match`, `ui_page`, `start_game`, `start_solo`, `set_weapons`, `preview_layout`, `rename`): attach `msgId` (`"<phoneSessionRand>:<counter>"` string). Receiver keeps bounded Set of last 64 seen `msgId`s per client and ignores duplicates (protects failover overlap); strip `msgId` before `core.onMessage` (handle controller `ui_page`/core handling identically to existing bridge in `main.blood`).
- Phone sender chooses transport for each outgoing game message:
  - `t === "aim"`: try `link.sendAim(msg)`; if returns `false`, send over WS (`ws.send(JSON.stringify(msg))`).
  - Other game messages: try `link.sendCtrl(msg)`; if returns `false`, send over WS.
  - `ping` (RTT measurement): always via WS so phone always has RTT measurement and liveness even if DataChannel dies — plus phone session tracks `lastWsPongAt` to show WS status and detect WS reconnect need.
  - WebRTC signaling messages (`rtc-start`, `rtc-answer`, `rtc-ice`): always via WS.

## 7. Screen session (`src/host-session.ts` or integrated cleanly)

On big screen default mode (when NOT `?fixture=`):

- Generate random 5-character room code (alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, exclude easily confused chars) unless URL `?room=CODE` provided (sanitize `A-Z0-9`, length 4–12). Use `history.replaceState` to set `?room=CODE` in address bar so refresh keeps room.
- `publicOrigin` = `location.origin` (e.g. `https://hoa.ukg.one`), so QR codes and invite URLs use `location.origin + "/play?room=" + room`.
- Instantiate `WasmGameCore` via `loadWasmGameCore("/game-core.wasm")` then `loadLayouts` from fetched `/layouts-bundle.json` (bundle JSON shape: object mapping layout id to raw layout JSON text — produced by `build.cjs`!). If WASM fails to load for any reason, show a clear visible error banner on screen (do not silently hang).
- Create `RoomBridge` with callbacks:
  - `onToClient(id, msg)` -> wrap in DO envelope `{t:"__to", to:id, data:msg}` and send over screen WS (if WS open; buffer/drop gracefully until open).
  - `onToAllClients(msg)` -> `{t:"__to", to:"*", data:msg}` over screen WS.
  - `onLocalScreen(msg)` -> dispatch directly to `screen.ts` existing local message handler (the exact handler that currently processes `lobby` and `snapshot` from WebSocket — `screen.ts` state/UI updates identically!).
- Open screen WS to `/api/ws?room=<room>&role=screen`:
  - On message from WS:
    - `{t:"__init", controllers:[...]}` -> for each id call `bridge.handlePeerJoin(id)` and immediately send `{t:"__rehello"}`? DO already sent `__rehello` to those controllers — bridge on `__init` calls `bridge.handlePeerJoin(id)` only.
    - `{t:"__peer_join", id}` -> `bridge.handlePeerJoin(id)`.
    - `{t:"__peer_leave", id}` -> `bridge.handlePeerLeave(id)` and close that peer's WebRTC `PeerLink`.
    - `{t:"__from", id, data}` ->
      - if `data.t` in `("rtc-start", "rtc-answer", "rtc-ice")` -> route to `webrtcHost` signaling for peer `id` (on `rtc-start` create `PeerLink` for `id` with `sendSignal` -> `onToClient(id, signalMsg)` over screen WS, call `link.makeOffer()`). Keep `PeerLink` map on `HostSession` keyed by `clientId`, cleaned on `handlePeerLeave` and link closed.
      - else -> `bridge.handleClientMessage(id, data)`.
- Local screen UI calls transport `.send(msg)` (current `screen.ts` pattern): route straight into `bridge.handleLocalScreenMessage(msg)` (synchronous, 0 ms local latency!). Also expose `onLocalScreen` events from bridge directly into `screen.ts` message handler.
- Animation frame loop on screen (`requestAnimationFrame`):
  - Call `bridge.tickFrame(dtSeconds)` every RAF (calls `core.tick` for accumulated 50Hz steps, emits diffed `lobby`/`view`/`master`, emits one `snapshotJson` drained once to local screen render).
  - Also tick WebRTC heartbeat timers (`link.tick(nowMs)`).
  - Manage WebRTC links to peers that are open: host `PeerLink` `onMessage` callback delivers non-`__p2p_` DataChannel messages into `bridge.handleClientMessage(peerId, msg)` (so game inputs arriving via fast DataChannel feed the exact same bridge path as WS `__from` messages — dedup via `seq`/`msgId` makes dual delivery safe!).

Phone side (`src/net.ts` + small integration into controller state):

- Connect WS to `/api/ws?room=<room>&role=controller`.
- On WS open: send stored `hello` `{t:"hello", role:"controller", room, name}`; start RTCPeerConnection link as phone (one `PeerLink` role `"phone"` with `sendSignal` -> send via WS). When sending `rtc-start` or `rtc-answer` or `rtc-ice` go via WS.
- Handle WS messages before controller reducer:
  - `{t:"__rehello"}` -> re-send stored `hello` over WS immediately (also reset per-phone session random prefix / keep `seq` monotonically increasing so new host accepts higher `seq` — monotonic `seq` never reset on `__rehello` is safest!).
  - `{t:"__waiting_host"}` -> set local flag/banner `hostOffline = true` (clear when `welcome` arrives).
  - `{t:"__host_offline"}` -> set `hostOffline = true` (phone UI shows clean banner `"Big screen disconnected — reopen or scan QR when host is back"`).
  - `{t:"rtc-offer", sdp}` -> `link.handleOffer(sdp)` (phone's `PeerLink` handles answer creation and sends `rtc-answer` via WS `sendSignal`).
  - `{t:"rtc-ice", candidate}` -> `link.handleIce(candidate)` (`candidate: null` -> `pc.addIceCandidate()` or skip null per browser — check WebRTC API: `addIceCandidate(null)` signals end-of-candidates and is valid, or guard `if (candidate) pc.addIceCandidate(candidate)`).
  - Otherwise parse JSON `msg` -> pass to existing controller message reducer (for `lobby`, set `hostOffline = false` when `msg` is lobby/welcome/view).
- Outgoing game messages from controller UI (currently `net.send(obj)`):
  - `ping`: always `ws.send` (WS reconnect logic unchanged).
  - `aim`: attach `seq = ++aimSeq`; try `link.sendAim` else `ws.send`.
  - Other game messages: attach `msgId = sessionRand + ":" + (++msgCounter)`; try `link.sendCtrl` else `ws.send`.
  - `ui_page` messages etc. work over either transport.
  - DataChannel inbound messages (`link.onMessage`): if non-internal message object parsed from JSON -> pass straight to existing controller message handler (same as WS message handler — dedup if needed, though screen only sends `welcome`/`lobby`/`view`/`master` over WS currently per `onToClient` above; if we want phone updates over DataChannel for lower latency too, route `onToClient` to client via DataChannel `sendCtrl` when open and WS otherwise — YES do that on host `HostSession.onToClient`: build message, try `link.sendCtrl(msg)` if open else send DO envelope over WS! Receiver dedups `lobby`/`view` naturally since reducer state assignment is idempotent! Better responsiveness for phone UI updates!). For `onToAllClients` (`lobby`), loop connected peers and `sendCtrl` to each link that is open, and send remaining open-less peers via WS? Simpler: send `lobby` via WS (`to:"*"`) always (tiny & infrequent — only on change!) AND `view` via DataChannel `ctrl` when open else WS (view updates are the latency-sensitive per-turn prompts like switching to `trigger`!). Great balance.

## 8. Lobby QR & link presentation in browser-hosted mode

- `lobby.publicOrigin` from bridge = `location.origin`, `lobby.joinPath` = `"/play?room=" + room`, `lobby.lanOrigin` = `location.origin`.
- On big screen lobby (`src/screen.ts` + lobby HTML/CSS in `src/render/` or overlay builder — find where dual QR cards are currently drawn):
  - Card 1: QR code encoding `lobby.publicOrigin + lobby.joinPath` (`https://hoa.ukg.one/play?room=CODE`), title `Scan to join` / `Scan with your phone`, URL shown below.
  - Card 2: replace the second `LAN IP` QR with a **clean invite card** (or keep QR slot): show big 5-char room code prominently (large bold font, easy to read from couch!), an `Copy invite link` clickable button (uses `navigator.clipboard.writeText` with fallback text display), and subtitle `Works on WiFi, cellular, or remote — LAN gets direct P2P` (concise copy: `Any network · direct WiFi P2P when local`). Also add a small live network indicator on lobby footer when peers are connected (e.g. `2 phones on P2P · 1 on Cloud`) driven by link states reported by `HostSession` — optional nice touch, keep simple and uncluttered. Ensure `?fixture=` mode still renders cleanly without errors (fixtures can show normal room `HOME` with both cards using mock links).

## 9. Build integration (`build.cjs` / scripts — Wave 4b)

- `scripts/build-wasm-core.cjs` builds `game-core.wasm` into `<dist>/game-core.wasm` (or `--out` path) using pinned Blood 0.0.21 via `blood-env.cjs` — native `blood-server` package is NOT needed at runtime for browser mode, but keep core Blood tests running in `run-blood-gate.cjs` (`blood check`, `blood test` all core tests passing, `blood lint` 0 warnings) AND `build-wasm-core.cjs` producing `game-core.wasm`. Native socket server `hoa-server` build can be retired from default `build.cjs` / CI once browser WASM path is green (keep `host.blood` removal or exclusion from core test package clean so `blood test` stays green — integration agent handles cleanly).
- `build.cjs` writes `<dist>/layouts-bundle.json` — JSON object mapping layout ID -> raw layout file text string (`Record<string, string>`) for all 15 layout files in `<dist>/layouts/`. Also copy `<dist>/game-core.wasm` (served at `/game-core.wasm` with `application/wasm` on CF Workers Static Assets — verify header or fallback arrayBuffer instantiate handles non-wasm MIME gracefully).

## 10. Testing requirements

- Node unit tests for `RoomBridge` (using `MockGameCore`): peer join/hello/welcome, disconnect removal & master handoff forwarding, seq stale drop + `seq` stripped from Blood `onMessage` JSON, `msgId` dedup + stripped, `bloodMode` config bridge interception & lobby flag injection, `snapshotJson` called exactly once per `tickFrame`, `lobby` emitted on local screen and clients only on change, local screen admin actions before any phone join, screen `local_join` mapping.
- Node unit tests for Worker + `HoaRoom` with mock `DurableObjectState` / `WebSocket` pair fakes covering multi-controller routing, `to:"*"` vs specific `to`, `ping`→`pong` direct reply, screen replacement on second screen connect, `__peer_join`/`__peer_leave`/`__host_offline` emissions, malformed JSON ignored without crash, rate window limit. Also test in real `workerd` runtime (binary in `node_modules/.pnpm/workerd@*/node_modules/workerd/bin/workerd`) with bundled Worker + real WebSocket clients over loopback (spawned & killed in `finally` — never left running!).
- Node unit tests for `webrtc-link.ts` with mocked `RTCPeerConnection`/`RTCDataChannel` verifying channel labels/options (`ordered:false, maxRetransmits:0` on `aim`), signaling state flow (offer/answer/ICE incl null candidate), `ready` requires both channels open, fallback booleans when closed, internal ping/pong filtering.
- Integration (Wave 4b): real `workerd` + real Durable Objects + real static `dist/` (including real `game-core.wasm`!) + **3 real headless Chromium pages** (1 big screen 1920×1080 + 2 phone pages 844×390) connected over loopback: verify WebRTC DataChannel reaches `open` between host page and phone pages on local candidates (assert link badge shows P2P or inspect internal state via CDP), phone joins team & starts match from phone DOM click, phone aim drag sends `aim` with `seq` over DataChannel and moves trajectory on big screen, trigger tap over `ctrl` works, Blood Mode toggle propagates live, kill one phone's DataChannel via CDP (`Runtime.evaluate` closing link channels) and verify subsequent phone inputs STILL reach game via fallback WS without loss, close big screen page and verify phone shows host-offline banner, reload/reopen big screen takes over cleanly. Screenshots captured and viewed with Read. Also verify `?fixture=` screenshots still pass with zero console errors and Blood Mode fixtures unchanged.
