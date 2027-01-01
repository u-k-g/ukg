# Uniden R bridge adapter

`apps/uniden-r/bridge/bridge.ts` is the page-side implementation of the custom
blood-web host bridge. It handles WebUSB and Web Serial transport methods and
browser timezone detection, with no runtime dependencies beyond browser APIs.

## Build

Run `bun run --cwd apps/uniden-r build` (or `thorn run -- bun scripts/build.ts` from `apps/uniden-r`) to compile the bridge with `tsrs` into `bridge/dist/bridge.js`. Standalone check/emit from `apps/uniden-r/bridge`:

```sh
pnpm exec tsrs -p tsconfig.json
```

`tsrs` type-checks and emits the single ES2023-targeted ES module
`dist/bridge.js` (target `ES2023`, module `ESNext`).

Run the suite with `bun test bridge/bridge.test.mjs` (or `bun run --cwd apps/uniden-r test`).

## Blood API added by the Thorn blood-web patch

- `Cmds.bridge_call(method, reply_key, move payload)` emits host command 37 with
  `w.str(method); w.str(reply_key); w.bytes(payload)`.
- `Cmds.bridge_fire(method, move payload)` is `bridge_call` with an empty reply key.
- `Subs.bridge_reply(key, f)` receives host event kind 46 on the scoped reply key.
  `f` gets `BridgeReply.Ok { data: Vec<u8> }` or
  `BridgeReply.Err { message: str }`.
- `Subs.bridge_event(key, f)` receives unsolicited host event kind 46 bytes on the
  scoped key.
- Reply keys are scoped with the usual Blood `Subs.scope` prefix rules.

## JS globals

`dist/bridge.js` registers on `globalThis`:

- `__bwHostBridge = { call(method, payload) }` — returns `Uint8Array` or a
  `Promise<Uint8Array>`; thrown errors/rejections become `BridgeReply.Err`.
- `__bwHostAttach(send)` — `blood-host.js` calls this with
  `send(key, payload)`, which emits host event kind 46 on `key`.
- If `__bwHostSend` already exists when the bridge loads, it is attached immediately.

`blood-host.js` also exposes `__bwHostSend(key, payload)` and handles host
command 37 as described in `apps/uniden-r/thorn/blood-web-patch/PATCHES.md`.

## Wire format

All payloads and replies are raw bytes (`Uint8Array`); strings are UTF-8 and
integers are little-endian. Invalid payload sizes throw a descriptive `Error`.
Unknown methods throw `Unknown bridge method: <method>`.

| Method              | Request payload                   | Reply payload                                     |
| ------------------- | --------------------------------- | ------------------------------------------------- |
| `device.probe`      | empty                             | `[hasWebUsb, hasWebSerial]` (each 0/1)            |
| `device.pick`       | `[kind]` (0 WebUSB, 1 Web Serial) | `[isUsbC] + utf8(label)`                          |
| `device.open`       | `[baud:u32 LE]`                   | empty                                             |
| `device.set_baud`   | `[baud:u32 LE]`                   | empty                                             |
| `device.write`      | raw bytes                         | empty                                             |
| `device.read_exact` | `[len:u32 LE, timeout_ms:u32 LE]` | exactly `len` bytes                               |
| `device.flush`      | empty                             | empty (clears queued bytes)                       |
| `device.drain`      | empty                             | queued bytes, removed from queue                  |
| `device.close`      | empty                             | empty (stops loop, releases/closes, clears queue) |
| `intl.timezone`     | empty                             | `[gmt:i8, dstOn:u8] + utf8(label)`                |

`isUsbC` is 1 when the vendor id is `0x07ad` (ATTOWAVE) on either transport.
`intl.timezone` uses the same logic as `detectBrowserTimezone` in the old
`src/App.tsx`, producing labels like `GMT-8, DST On`.

## Picker user gesture

`device.pick` closes any active transport without waiting for teardown, then
calls `navigator.usb.requestDevice(...)` or `navigator.serial.requestPort(...)`
synchronously before any `await` in the bridge handler. This preserves the
browser's click user activation for the device chooser. The picker promise is
only awaited after the browser call has been started.

The USB/Web Serial behavior and error strings (including timeout
`Timeout waiting for N bytes (received M)` and the WebUSB claim-interface
guidance) are preserved from `src/transport.ts`.
