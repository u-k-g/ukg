# THE HOA

Suburban Homeowners Association block battle for ukg.one. Open
`https://hoa.ukg.one` on any TV or computer browser to host the game itself;
phones scan one shared QR code (or open `/play?room=CODE`), pick White or Red, and play immediately.
No phones? Open the small MENU on the host lobby and choose PASS & PLAY to play both teams on one device.
Original code, layouts, synthesized SFX, and OFL fonts only.

## How hosting works

- **The big screen is the host.** Its browser loads Blood's game core compiled
  to WebAssembly (`/game-core.wasm`) and runs all game physics, rules, and
  lobby state locally. No native binary, server process, or tunnel is needed.
- **Phones talk to the big screen directly over WebRTC DataChannels** whenever
  possible. On the same WiFi, local ICE candidates give a direct LAN connection
  (~1–5 ms RTT). On different networks, STUN discovers public candidates and
  connects directly when NAT allows. The `aim` channel is unreliable/unordered
  (latest drag wins) and the `ctrl` channel is reliable/ordered (taps, buttons,
  state updates).
- **Cloudflare brokers signaling and provides automatic fallback.** A
  Cloudflare Worker serves the static production assets and routes `/api/ws` to
  a `HoaRoom` Durable Object per room (WebSocket Hibernation API). The Durable
  Object relays signaling, lobby updates, and game messages whenever a phone
  has no open P2P link (different NAT, blocked UDP, `?rtc=off`, or a dropped
  DataChannel). Phone `ctrl` actions are tracked with an ACK/retry helper
  (retransmit every 250 ms, capped at 12 attempts) and the host ACKs every
  receipt while deduping `msgId`s, so a lost DataChannel send is retried over
  WS fallback and applied at most once. If a host-side P2P link fails, the
  bridge clears cached `view`/`master` state and re-syncs it over WS.
- **Stable phone identity and reconnect grace.** Each phone tab keeps a stable
  `clientKey` (and monotonic sequence counter) in `sessionStorage`. A brief WS
  blip does not tear down a working P2P link, and the host keeps the core
  player (same id, team, master status) for a 6 second grace window while the
  phone re-attaches; reconnecting with the same `clientKey` cancels removal.
- **Refresh / takeover.** A new big-screen tab for the same room replaces the
  old screen socket with `{t:"__replaced"}` and close code `4001`. The replaced
  tab stops its simulation ticks and shows an "Another tab is hosting this
  room" overlay with a **Take back hosting** button instead of auto-reconnecting
  (so two tabs cannot ping-pong). The Durable Object tells connected phones
  `__rehello`, and they resend `hello` with their stable `clientKey` and
  renegotiate P2P. If the big screen closes, phones show a "Big screen
  disconnected" banner.
- **Blood Mode is purely visual** (crimson/black skin, ink FX, optional glitch
  slices). Gameplay, rules, timing, and snapshots are unchanged.
- **Audio is SFX only:** 61 synthesized mono 16-bit WAVs, zero music/ambience.

## Layout of this app

| Path                              | Purpose                                                                                                                                                                                            |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `blood-server/`                   | Blood source: pure game core (`hoa`), canonical content tables (`data.blood`), legacy native socket host (`main.blood`, `host.blood`, `ws.blood`) for native/core tests. Not hosted in production. |
| `content-gen/`                    | Blood package that serializes canonical `hoa` content tables to `src/generated/content.json` (run via `scripts/generate-content.cjs`).                                                             |
| `wasm-api/`                       | Blood WASM ABI wrapper (`wasm_api.blood`) and contract notes (`README.md`) for the 13 `hoa_*` exports plus `blood_alloc`/`blood_free`.                                                             |
| `src/`, `index.html`, `play.html` | Vite client: Canvas2D big screen host session, phone controller, PBR/WASM loader, WebRTC link, room bridge, protocol, SFX player, Blood Mode skin, vendored MIT QR encoder.                        |
| `worker/`                         | Cloudflare Worker entry (`index.ts`): `/api/health`, `/api/info`, `/api/ws` -> `HoaRoom` Durable Object (`room-do.ts`), static assets fallback.                                                    |
| `public/fonts/`                   | Fresh OFL TTFs (Bangers, Anton, Instrument Serif, Space Mono) and license texts.                                                                                                                   |
| `scripts/`                        | Blood toolchain installer/bump/gate, WASM core builder, content/layout/audio generators + validators, build, test runner.                                                                          |
| `tests/`                          | TS unit tests, Worker + HoaRoom tests (including real `workerd`), Node WASM ABI tests, real workerd + Chromium cloud E2E.                                                                          |
| `scripts/blood-version.json`      | Single source of truth for the pinned Blood compiler version (**0.0.21**).                                                                                                                         |
| `build.cjs`                       | Production build: content JSON, Vite client, 61 SFX WAVs, 9 layouts + `layouts-bundle.json`, `game-core.wasm`.                                                                                     |

Canonical game content tables (characters, weapons, materials, bullet kinds,
power-ups, layout metadata, character states, game SFX ids, modes, team names,
and timing/physics constants) live in `blood-server/data.blood` and
`blood-server/math.blood`. `content-gen/` + `scripts/generate-content.cjs`
compile them to committed `src/generated/content.json`, which `src/protocol.ts`
imports; `node scripts/generate-content.cjs --check` detects drift.

Generated outputs (`dist/`, `.blood-wasm-pkg/`, `**/.blood/`) are gitignored.

## Build

Bun 1.3.13 + Blood 0.0.21 via [Thorn](https://github.com/anomalyco/thorn)
(`project.js`, `thorn/blood.js`, `thorn.lock`). `clang` and `wasm-ld` come from
the host (`apt-get install clang lld` on Debian/Ubuntu, or `BLOOD_WASM_LD`,
`PATH`, `/usr/bin`, `/nix/store`, or `nixpkgs#lld`). `blood-env.cjs` prefers
`BLOOD_BIN`, then a matching `blood` on `PATH` (such as Thorn's), then
`~/.local/share/hoa-blood/<version>`.

```nu
cd apps/hoa
thorn run -- bun install --frozen-lockfile
thorn run -- bun run build
```

`bun run build` produces in `apps/hoa/dist/`:

- `index.html` and `play.html` plus hashed assets under `assets/`
- 61 SFX WAVs in `audio/` (verified: no music/ambience)
- 9 deterministic layouts in `layouts/` (`<id>.json` + `index.json`) and
  `layouts-bundle.json` mapping layout id to raw layout JSON for the WASM core
- `game-core.wasm` (~607 KB, zero WASM imports), built with
  `blood build hoa.wasm_api --cdylib --target wasm32-unknown-unknown --symbols`
- fonts in `fonts/`

The build asserts `dist/` contains no native executables.

## Tests and toolchain

```nu
cd apps/hoa
thorn run -- bun run check        # tsrs strict typecheck
thorn run -- bun run test         # TS/Worker/DO unit tests + WASM ABI + full cloud E2E
thorn run -- bun run test:web     # TS unit tests + Worker unit tests + HoaRoom workerd test
thorn run -- bun run test:wasm    # WASM ABI tests against dist/game-core.wasm
thorn run -- bun run test:e2e     # real workerd + Chromium multi-page E2E
thorn run -- bun run test:blood   # Blood gate (native tests + WASM build + WASM tests)
```

- **Native Blood core tests** stay in the Blood package (core, network codec,
  layout/bridge integration). The gate generates/validates layouts, runs
  `blood check`, `blood lint` (must report zero warnings), `blood test --engine
  native`, builds `game-core.wasm` via `scripts/build-wasm-core.cjs`, and runs
  `tests/wasm-core.test.mjs` (determinism, memory stability, aim input) against
  the freshly built WASM and real layouts. Layout integration tests read
  `HOA_LAYOUTS_DIR`.
- **WASM ABI tests** (`tests/wasm-core.test.mjs`) load `dist/game-core.wasm` in
  Node, verify zero imports and all 13 `hoa_*` exports + `memory`,
  `blood_alloc`, `blood_free`, and exercise 1500-tick determinism and memory
  stability.
- **Cloud E2E** (`tests/e2e-cloud.test.cjs`) bundles the real Worker with
  esbuild, serves the real `dist/` files and real `HoaRoom` Durable Objects in
  a loopback-spawned `workerd`, then drives headless Chromium or Helium via raw
  CDP (zero npm dependencies): passive big-screen WASM host lobby with one QR + room code,
  two phones connecting over WebRTC P2P via DO signaling, team join, layout
  preview, Blood Mode toggle, match start, P2P aim drag/fire, WebRTC failover
  to the WS relay, a `?rtc=off` WS-only room, host disconnect/takeover, mobile
  big-screen portrait/landscape passive QR board with MENU, phone master lobby
  without Solo (Start needs White + Red humans), two-phone opposite-team start
  with zero AI, pass-and-play on the TV alone (mouse + touch pull-back aim,
  trigger, Red turn, pause/resume, next round, quit back to the QR lobby, then
  fresh phone join/start), and offline `?fixture=` pages. All child processes
  are killed and reaped.
  Screenshots go to `/var/tmp/opencode/hoa-e2e-web/`. Browser discovery checks
  `CHROMIUM_BIN`, then `chromium`, `chromium-browser`, `helium`, newest pinned
  `/nix/store/*-chromium-*` / `*-helium-*` builds, and standard `/usr/bin`
  paths, skipping snap wrappers; Google Chrome is never auto-selected. If no
  Chromium or Helium is found, the browser part is skipped with a warning
  locally and fails the run when `CI=true`.

### Run the browser E2E locally

The big-screen host page at `/` is responsive on phones: the passive QR
board, pause overlay, and end overlay reflow in portrait and landscape, and
both HUD skins switch to a compact two-row layout. Phones control gameplay.

```nu
pnpm test:hoa:e2e                                              # from repo root
cd apps/hoa; thorn run -- bun run test:e2e                     # direct app script
$env.CHROMIUM_BIN = "/path/to/chromium"; pnpm test:hoa:e2e     # explicit browser override
```

The E2E runs entirely on loopback with local `workerd` and headless
Chromium/Helium (never Google Chrome). If any `dist/` artifact is missing it
runs `build.cjs` once first, then drives the pages itself; it does not contact
Cloudflare or require pushing to GitHub. CI
(`.github/workflows/deploy.yml`) builds the Chromium pinned in `flake.lock`
and exports `CHROMIUM_BIN` to that Nix store path, keeping browser E2E
blocking.

- **Manual Blood version bump** (local script only; no scheduled workflow):
  `node apps/hoa/scripts/bump-blood.cjs --latest` (or `--version X.Y.Z`).
  It installs the target compiler in a temp dir, runs the Blood gate, and
  rolls back `scripts/blood-version.json` on failure.

## Deploy

Push to `master`. GitHub Actions runs `.github/workflows/deploy.yml`, which
installs the pinned Blood toolchain, runs builds/tests/Blood gate, and runs
Alchemy `Website("hoa")` in `alchemy.run.ts`:

- Worker `ukg-hoa` at `entrypoint: ./apps/hoa/worker/index.ts` with
  `build: bun run --cwd apps/hoa build`
- static assets from `apps/hoa/dist` (`run_worker_first: ["/api/*"]`)
- binding `ROOMS: DurableObjectNamespace("hoa-rooms", { className: "HoaRoom", sqlite: true })`
  (Alchemy emits a `new_sqlite_classes: ["HoaRoom"]` migration; SQLite-backed
  storage is required for Cloudflare's Free plan)
- `hoa.ukg.one` custom domain when the `ATTACH_PRODUCTION_DOMAIN` repository
  variable is `true`

No separate host program or tunnel is used.

## Game rules and behavior notes

- The WASM core uses one `Game` per room, seeded per room code, with all 9
  real layouts (8 team houses plus the neutral `neighborhood` middle structure)
  loaded from `/layouts-bundle.json` and defaults `random / random / random`
  for White house, Red house, and the middle structure, re-rolled from the
  loaded pool every round.
- Phone controllers send a stable per-tab `clientKey` in `hello`; the host
  keeps a `clientKey -> core player id` mapping (`welcome.id` matches
  `lobby.players[].id`), replies `welcome`, and sends current `lobby` / `view`.
  Disconnect starts a 6 second removal grace; reconnecting with the same
  `clientKey` keeps the player's id/team/master status, and only expiry removes
  the player and lets the core reassign master.
- The big screen is a passive host and display. Its lobby shows the logo, room
  code, one shared join QR, and a small MENU pill; it never joins as a player or
  takes turns in phone mode. The first phone to join is the master controller
  and controls Settings, Weapons, Layouts, and Start; Start stays disabled
  until at least one connected human is on White AND one on Red with no
  unassigned phones. Other phones wait until Start. There are no AI players.
- Pass & play: open MENU on the host QR lobby and choose PASS & PLAY to create
  two local human players (White and Red) and start a match on that one device.
  Phones connected at that time become spectators for the session. The host
  screen uses pull-back aim (mouse or touch), tap-to-trigger, Space/Escape, and
  the normal Pause overlay; turns alternate White/Red with a short turn banner.
  Quit (or Lobby from the end overlay) clears the pass players and returns to
  the passive QR lobby so phones can join and start fresh. If a team loses all
  its humans mid-match its turns are skipped, and if both teams are empty the
  match returns to the lobby.
- Teams are White (team 0) and Red (team 1) in both the normal and Blood Mode
  skins; Blood Mode uses a dark black/white/red palette and is purely visual.
  The TV has an in-game Pause button and Escape toggle with Resume/Quit overlay,
  and a fullscreen toggle button in the top-left corner on lobby, gameplay, and
  Blood Mode screens.
- Structures are loose stacked blocks and crates with no welded joints. Tall
  layouts use substepped contact solving with position-level friction so they
  settle and sleep before any shot is fired.
- Simulation ticks run on a 16 ms timer (not `requestAnimationFrame`) while the
  renderer still draws on rAF, so hiding or occluding the TV tab does not freeze
  the match or lose the tick loop.
- Layout preview: `preview_layout` cycles a slot and sets `previewSlot`; the big
  screen fetches `/layouts/<id>.json`, hides the lobby panel, and draws the
  structure with spawn markers until Back or match start.
- Audio: `generate-audio.cjs` synthesizes the 61 SFX WAVs into `dist/audio`;
  `verify-audio.cjs` checks the exact ID set, mono 16-bit 24 kHz PCM format,
  non-silence, peak limit, and absence of music/ambience files.
- Layouts: `gen-layouts.cjs` writes the 8 team layouts plus the neutral
  `neighborhood` layout and `index.json`; `validate-layouts.cjs` validates
  schema, materials, block overlaps, connectivity/anchors, spawn clearance,
  shields, trampoline paths, and crates.

## Known limitations

- WebRTC uses Cloudflare STUN only (`stun:stun.cloudflare.com:3478`, no Google
  STUN, no TURN relay). When NAT blocks direct UDP, gameplay still works
  through the Cloudflare Durable Object WebSocket relay; failed P2P links also
  retry via a bounded `rtc-start` recovery (1.5 s delay, at most once per 4 s).
- Some browsers obfuscate local host ICE candidates with mDNS; when that
  prevents direct LAN candidate discovery the connection falls back to the
  Durable Object WS relay automatically.
- The Durable Object is a signaling/message relay; room state lives in the big
  screen tab's WASM instance and resets when the big screen reloads.
- Inferred/tunable physics values (explosion impulse, character blast-kill
  threshold, some mini-projectile numbers) are documented in core comments and
  benefit from real party playtesting.
