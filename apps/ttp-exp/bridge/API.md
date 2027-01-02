# TTP-247 stake printer bridge adapter

`apps/ttp-exp/bridge/bridge.ts` is the page-side implementation of the custom
blood-web host bridge for the experimental TTP-247 stake printer rewrite. It
covers WebUSB printing, localStorage settings, and DOM helpers, with no runtime
dependencies beyond browser APIs and minimal local TypeScript declarations.
Label rasterization runs in pure Blood (`ttp.core`), not in this bridge.

## Build and test

Compile and emit `bridge/dist/bridge.js` from the repository root:

```sh
pnpm exec tsrs -p apps/ttp-exp/bridge/tsconfig.json
```

Run the unit suite from `apps/ttp-exp`:

```sh
bun test bridge/bridge.test.mjs
```

`tsrs` type-checks and emits a single ES2023 ES module targeting `ESNext` with
strict checking and no ambient types.

## Blood API added by the Thorn blood-web patch

The patch is documented in `apps/uniden-r/thorn/blood-web-patch/PATCHES.md`.
Relevant methods for this bridge:

- `Cmds.bridge_call(method, reply_key, move payload)` emits host command 37 with
  `w.str(method); w.str(reply_key); w.bytes(payload)`.
- `Cmds.bridge_fire(method, move payload)` is `bridge_call` with an empty reply key.
- `Subs.bridge_reply(key, f)` receives host event kind 46 on the scoped reply key.
  `f` gets `BridgeReply.Ok { data: Vec<u8> }` or `BridgeReply.Err { message: str }`.
- `Subs.bridge_event(key, f)` receives unsolicited host event kind 46 bytes on the
  scoped key.

## JS globals

`dist/bridge.js` registers on `globalThis`:

- `__bwHostBridge = { call(method, payload) }` returns `Uint8Array` or a
  `Promise<Uint8Array>`; thrown errors and rejections become `BridgeReply.Err`.
- `__bwHostAttach(send)` is called by `blood-host.js` with `send(key, payload)`,
  which emits host event kind 46 on `key`.
- If `__bwHostSend` already exists when the bridge loads, it is attached
  immediately.

## Constants

| Export                     | Value                   | Meaning                                                         |
| -------------------------- | ----------------------- | --------------------------------------------------------------- |
| `TTP_VENDOR_ID`            | `0x1203`                | TTP-247 USB vendor id                                           |
| `TTP_PRODUCT_ID`           | `0x0126`                | TTP-247 USB product id                                          |
| `USB_DISCONNECT_EVENT_KEY` | `"16:usb-disconnected"` | Host event key for `Subs.bridge_event("usb-disconnected", ...)` |

## Wire format

All payloads and replies are raw bytes (`Uint8Array`). Strings are UTF-8 and
integers are little-endian `u32`. Invalid payload sizes throw a descriptive
`Error`. Unknown methods throw `Unknown bridge method: <method>`.

| Method                 | Request payload                       | Reply payload                                    |
| ---------------------- | ------------------------------------- | ------------------------------------------------ |
| `usb.probe`            | empty                                 | `[hasWebUsb]` (0 or 1)                           |
| `usb.auto_connect`     | empty                                 | `[attached]` (0 or 1)                            |
| `usb.connect`          | empty                                 | empty                                            |
| `usb.disconnect`       | empty                                 | empty                                            |
| `usb.transfer_out`     | raw TSPL bytes                        | empty                                            |
| `storage.get`          | `utf8(key)`                           | `[0]` if missing, `[1] + utf8(value)` if present |
| `storage.set`          | `[keyLen:u32 LE][keyUtf8][valueUtf8]` | empty                                            |
| `dom.open_file_picker` | `utf8(selector)`                      | empty                                            |
| `dom.clear_input`      | `utf8(selector)`                      | empty                                            |
| `dom.register_sw`      | `utf8(url)`                           | empty                                            |

## USB behavior

`usb.probe` reports whether `navigator.usb` is truthy. It also installs the
single `disconnect` listener on that WebUSB instance.

`usb.auto_connect` installs the listener, calls `navigator.usb.getDevices()`,
finds a device with vendor id `0x1203` and product id `0x0126`, and attaches it.
It returns `[1]` when attached and `[0]` when WebUSB is unavailable, no matching
device is granted, or auto-attach throws. Auto-attach errors are never thrown to
Blood because previously granted printers may be unplugged or busy, matching
`src/App.tsx` in the old stake printer.

`usb.connect` installs the listener and calls
`navigator.usb.requestDevice({ filters: [{ vendorId: 0x1203, productId: 0x0126 }] })`
synchronously before any `await`, preserving browser click activation. Missing
WebUSB throws:

```text
WebUSB is not available here. Open this in Chrome or Edge, over https or localhost.
```

Attach sequence, matching `src/App.tsx`:

1. `device.open()`
2. `device.selectConfiguration(1)` when `device.configuration` is null
3. Find the first interface whose `alternates` contain an `out` `bulk` endpoint
4. Find that interface's alternate with an `out` `bulk` endpoint
5. Throw `no bulk OUT endpoint` if no interface, alternate, or endpoint exists
6. `device.claimInterface(iface.interfaceNumber)`
7. `device.selectAlternateInterface(iface.interfaceNumber, alt.alternateSetting)`
   when `iface.alternate.alternateSetting` differs
8. Store the device and bulk OUT endpoint as the active connection

`usb.disconnect` clears the active connection before awaiting
`device.close()`. Errors from `close()` propagate to Blood as `BridgeReply.Err`.

`usb.transfer_out` requires an active connection, otherwise it throws
`Printer is not connected.`. It copies the payload into a standalone
`ArrayBuffer` slice and calls `device.transferOut(endpoint, buffer)`. If
`status !== "ok"` or `bytesWritten !== payload.byteLength`, it throws
`USB transfer incomplete`.

### Unsolicited disconnect event

If the active device emits WebUSB `disconnect`, the bridge clears the active
connection and calls `send("16:usb-disconnected", empty)`. Events for other
devices, or events while nothing is connected, are ignored. The key is the
length-prefixed root-scoped wire key used by `Subs.bridge_event("usb-disconnected", ...)`.
The listener is installed at most once per `navigator.usb` object.

## Storage and DOM behavior

- `storage.get` calls `localStorage.getItem(key)`. Missing keys return `[0]`;
  present values return `[1] + utf8(value)`. Storage exceptions propagate.
- `storage.set` calls `localStorage.setItem(key, value)`. Storage exceptions
  propagate.
- `dom.open_file_picker` resets a matching element's string `.value` to `""`,
  then calls `click()` synchronously before any `await` so the browser file
  picker keeps user activation. `dom.clear_input` resets the matching input's
  `.value` to `""`. Missing elements are no-ops.
- `dom.register_sw` calls `navigator.serviceWorker.register(url)` when the API
  exists and swallows registration failures. It always returns empty bytes.

## Test helper export

`resetBridgeStateForTests()` clears the active USB connection, attached host
send function, and disconnect listener tracking so unit tests can isolate each
method. It is intended for tests only.
