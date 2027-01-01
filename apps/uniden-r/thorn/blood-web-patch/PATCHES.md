# Local patches to blood-web

Upstream: `blood-web` at commit `8c85c3e72a82c64792a0ede1a312526b9948f596` (Blood `0.0.30`).

## Custom host bridge

Adds a minimal generic byte bridge between Blood islands and local JS on the host page.

- `pkg/web/browser.blood`
  - Adds host command `HC_BRIDGE = 37` and inbound host event `HK_BRIDGE = 46`.
  - Adds `Cmds.bridge_call(method, reply_key, payload)` and `Cmds.bridge_fire(method, payload)`.
- `pkg/web/browser_subs.blood`
  - Adds `BridgeReply` (`Ok { data }` / `Err { message }`).
  - Adds `Subs.bridge_reply(key, f)` and `Subs.bridge_event(key, f)`.
  - Reply payload is `[0][data...]` for success and `[1][utf8 error...]` for failure.
- `js/blood-host.js`
  - Exposes `globalThis.__bwHostSend(key, payload)` (sends event kind 46) and calls
    `globalThis.__bwHostAttach(send)` when present.
  - Handles host command 37 by calling `globalThis.__bwHostBridge.call(method, payload)`
    synchronously (before any `await`) and replying on `reply_key` with status byte 0 or 1.
- `js/blood-host.min.js`, `pkg/web/runtime/assets.blood`
  - Regenerated with `bun scripts/build-js.mjs`.
- `scripts/build-js.mjs`
  - Rewrites lazy chunk specifiers after bundling because Bun 1.3.13 preserves
    the original relative specifier for external imports.
