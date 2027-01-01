# uniden.app API

Browser island for the Uniden R Series tool, ported from `src/App.tsx`.
All files use namespace `uniden.app` and package `uniden.app`.

## Entry points

`app/app.blood` exports:

- `pub fn app() -> web.App<State, Msg, ()>` (client-only island; `App.from`, `.listen(listen)`, `.on_mount(on_mount)`).
- `@export("bw_call") pub fn bw_call(...) -> u64` using `web.host.dispatch_prod` (no motion flag needed; pacing uses timers, CSS handles fades).

Mount it with `client_only: true` and `src` pointing at the built `uniden.app` wasm.

## State and messages

`State` in `app/state.blood` owns all UI, settings, firmware, Wi-Fi, log, and
pacing state. The active `uniden.Schema`, schema options, tabs, and presets are
cached in state (rebuilt only on schema/model changes) so `draw` never rebuilds
schemas. `Msg` covers DOM events, bridge replies, fetch responses, file
selections, pacing timer ticks, and data import results.

`init(()) -> State` builds the fallback R7 offline state. `on_mount` asks for
`device.probe`, `intl.timezone`, both localStorage keys
(`uniden_r_transport_mode`, `uniden_r_last_model`), and the clock. `listen`
subscribes to bridge replies, storage, media reduced-motion, the clock, shell
measurement, file reads, active fetch ids, and the two pacing timers.

Pacing in `app/model.blood` reproduces `src/paced-versions.ts`: 175 ms per
character fade, 0.32 handoff (56 ms per character wait), queue order
`ui,dsp,gps,db,sound,ble`, resets on an empty source, and inline
`animation-duration` on `.ver-part`. Reduced motion sets zero handoff waits
and the CSS media query disables the animation.

## Files

- `app/app.blood`: `app()` and `bw_call`.
- `app/model.blood`: constants, display/version/date/number formatting,
  schema-timezone/settings helpers, preset application, paced version state.
- `app/state.blood`: `State`, `Msg`, `init`, `on`, `listen`, `on_mount`, and
  all update/action functions.
- `app/draw.blood`: the HTML view tree matching `src/App.tsx` classes, ids,
  labels, SVG icons, and text.
- `app/device.blood`: physical device and browser bridge boundary (see below).
- `app/app_tests.blood`: pure and `web.TestApp` tests.

## Device boundary

`app/protocol_driver.blood` drives the pure `uniden.protocol` state machines through
`web.Cmds.bridge_call` replies and `Subs.after` sleeps. It maps protocol actions to
`device.open`, `device.set_baud`, `device.write`, `device.read_exact`,
`device.flush`, `device.drain`, and `device.close`, applies protocol effects
(device info progress, flash progress, logs), and updates UI state for connect,
settings read/write, Wi-Fi read/write, firmware flashing, and post-flash refresh.

`app/device.blood` holds the browser bridge request/response helpers:

- `request_probe` / `decode_probe` (`device.probe`).
- `request_timezone` / `decode_timezone` (`intl.timezone`).
- `request_pick` / `decode_pick` (`device.pick`).
- `close_device` (`device.close` via `bridge_fire`).

Note: the patched `Subs.bridge_reply(key, ...)` matches the scoped key form
`"<len>:<key>"` even at root scope, while `Cmds.bridge_call` sends the reply
key verbatim. `device.bridge_reply_wire_key` encodes that prefix so host
replies route back to `Subs.bridge_reply`. Keep using the raw keys in `listen`.

Protocol operations use `uniden.protocol` via `protocol_driver.blood`; the old synchronous stub wrappers were removed.

## Checks

```sh
cd apps/uniden-r
bun run check
bun run test
```
