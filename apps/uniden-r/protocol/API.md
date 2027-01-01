# uniden.protocol API

Pure Blood port of `src/protocol.ts` as transport-agnostic action state machines.
Package `uniden.protocol`, namespace `uniden.protocol`, capabilities `[]`,
dependencies `uniden.core` and `uniden.fw`.

No async/await or transport object is used inside the package. Monotonic time
is requested explicitly with `Action.Now`. Every operation returns `Action`
values. The UI executes one action, feeds its `Result<Vec<u8>, str>` back into
`resume`, and presents `Step.effects`.

## Types

```blood
pub const DEFAULT_TIMEOUT_MS: u32 = 3000u32

@derive(Eq, Show)
pub enum Action {
    Open { baud: u32 }
    SetBaud { baud: u32 }
    Write { bytes: Vec<u8> }
    ReadExact { len: u32, timeout_ms: u32 }
    Flush
    Drain
    Close
    Sleep { ms: u32 }
    Now
}

@derive(Copy, Eq, Show)
pub enum VoiceIc { Nu, La1, La2 }

@derive(Eq, Show)
pub struct DeviceInfo {
    pub model_id: u32
    pub model_name: str
    pub fw_slug: str
    pub supports_bt: bool
    pub supports_wifi: bool
    pub old_gps_db_key: u32
    pub version_ui: u32
    pub version_dsp: Option<u32>
    pub version_gps: Option<u32>
    pub version_sound: Option<u32>
    pub voice_ic: Option<VoiceIc>
    pub version_gps_db: Option<u32>
    pub version_ble: Option<u32>
}

@derive(Eq, Show)
pub struct FlashProgress {
    pub stage: str
    pub current_block: u32
    pub total_blocks: u32
    pub percent: u32
}

@derive(Copy, Eq, Show)
pub struct ProtocolState {
    pub is_usb_c: bool
    pub is_open: bool
    pub in_session: bool
}

@derive(Eq, Show)
pub enum Effect {
    Log(str)
    DeviceInfo(DeviceInfo)
    FlashProgress(FlashProgress)
    Status(str)
}

@derive(Eq, Show)
pub enum OpResult {
    EnterDownloadMode
    DeviceInfo(DeviceInfo)
    UserSettings(Vec<u8>)
    WriteUserSettings
    WifiInfo(str)
    WriteWifiInfo
    FlashBlock
}

pub struct Step {
    pub state: Option<OpState>
    pub action: Option<Action>
    pub effects: Vec<Effect>
    pub result: Option<Result<OpResult, str>>
    pub protocol: ProtocolState
}

pub struct OpState { priv kind: OpKind }
```

`OpState` is an opaque continuation value. Both `OpState` and the public
value types satisfy `std.Storable` (compile-checked in `protocol_tests.blood`)
and contain no closures or function pointers, so they can be kept in UI state.
`Wire` is a `web.Wire` derive from the vendored web package, which is not a
dependency of `uniden.protocol`; no `Wire` impl is generated here. If a UI
carries `OpState` across a `web.Wire` boundary, use its own snapshot or add a
wire adapter in the app package.

A `Step` is either:

- running: `state = Some(...)`, `action = Some(action)`, `result = None`;
- finished: `state = None`, `action = None`, `result = Some(Ok(...)|Err(msg))`.

`protocol` is always the updated `ProtocolState` at that point. Carry
`step.protocol` into the next `start_*` call. `effects` are the effects
produced since the previous `resume` (or since `start_*`); present them before
executing the action.

## Public functions

```blood
pub fn ProtocolState.new(is_usb_c: bool, is_open: bool) -> ProtocolState

pub fn start_enter_download_mode(protocol: ProtocolState, timeout_ms: u32) -> Step
pub fn start_enter_download_mode_default(protocol: ProtocolState) -> Step

pub fn start_read_device_info(protocol: ProtocolState) -> Step
pub fn start_read_user_settings(protocol: ProtocolState) -> Step
pub fn start_write_user_settings(protocol: ProtocolState, nv_data: [u8]) -> Step
pub fn start_read_wifi_info(protocol: ProtocolState) -> Step
pub fn start_write_wifi_info(protocol: ProtocolState, ssid: str, password: str) -> Step

pub fn start_flash_firmware_block(
    protocol: ProtocolState,
    full_bin: [u8],
    block: uniden.fw.FirmwareBlock,
    device: DeviceInfo,
) -> Step

pub fn resume(move state: OpState, move result: Result<Vec<u8>, str>) -> Step
```

- `ProtocolState.new` initialises `in_session = false`.
- `start_enter_download_mode_default` is `timeout_ms = 3000`.
- `resume` consumes the old `OpState` and action result and returns the next
  `Step`. The action result is `Ok(bytes)` for every successfully executed
  action (`Ok([])` for actions not producing data), or `Err(message)` from the
  transport/bridge.
- `start_flash_firmware_block` extracts the block payload with JavaScript
  `subarray` clamping and dispatches by `block.kind`:
  - `KIND_SOUND_LEGACY`, `KIND_ST_SOUND`, `KIND_SU_SOUND`: sound DB.
  - `KIND_GPSDB_LEGACY`, `KIND_GPSDB_AES`: GPS DB.
  - UI kinds 1/8/13, DSP kinds 2/9/14/16, GPS kinds 3/10/15/17, BLE kind 7:
    MCU block flashing.
  - Any other kind finishes immediately with
    `Err("Unsupported firmware block kind: <label>")`, no action/effects.
    A finished `Step` may therefore already have `state = None` and no action.

## Effects and results

Operations emit these effects, in original callback order:

- `Effect.DeviceInfo(partial)` — every `read_device_info` progress update,
  starting after SWV and after each successful field read.
- `Effect.Log(text)` — `<CMD> failed: <message>` for non-fatal version-field
  failures in `read_device_info`.
- `Effect.FlashProgress(p)` — flash block progress with 1-based
  `current_block`, `total_blocks`, and `percent` computed as
  `Math.round(current / total * 100)` using integer arithmetic.
- `Effect.Status` exists for UI status updates; the ported protocol operations
  themselves emit `Log`, `DeviceInfo`, and `FlashProgress`, and expose the
  final success/error in `Step.result`.

Final results are `OpResult.EnterDownloadMode`, `OpResult.DeviceInfo`,
`OpResult.UserSettings(Vec<u8>)`, `OpResult.WriteUserSettings`,
`OpResult.WifiInfo(str)`, `OpResult.WriteWifiInfo`, or
`OpResult.FlashBlock`. Errors are the exact `protocol.ts` strings, including
lower-case two-digit space-separated hex, drain suffixes
(`" then ..."`), USR checksum values with no zero padding, echo/token errors,
`"<stage> failed on block <i>/<totalBlocks>"`, and unsupported-kind text.

## UI driving loop, bridge_call, and timers

Map each `Action` to the bridge methods documented in `bridge/API.md`:

| Action                          | Bridge call / timer                      | Payload                           | Result bytes        |
| ------------------------------- | ---------------------------------------- | --------------------------------- | ------------------- |
| `Open { baud }`                 | `device.open`                            | `baud` as u32 LE                  | empty               |
| `SetBaud { baud }`              | `device.set_baud`                        | `baud` as u32 LE                  | empty               |
| `Write { bytes }`               | `device.write`                           | raw `bytes`                       | empty               |
| `ReadExact { len, timeout_ms }` | `device.read_exact`                      | `len` u32 LE, `timeout_ms` u32 LE | exactly `len` bytes |
| `Flush`                         | `device.flush`                           | empty                             | empty               |
| `Drain`                         | `device.drain`                           | empty                             | queued bytes        |
| `Close`                         | `device.close`                           | empty                             | empty               |
| `Sleep { ms }`                  | JS `setTimeout` (`ms`), no bridge method | none                              | empty               |
| `Now`                           | `time.monotonic`                         | empty                             | u64 monotonic ms LE |

`resume` takes the bridge `BridgeReply.Ok { data }` as `.Ok(data)` and
`BridgeReply.Err { message }` as `.Err(message)`. `Action.Close` is offered
for completeness; protocol operations never emit it. `Sleep` must be completed
with `.Ok([])` after the timer fires.

Typical Blood app loop:

```blood
let mut step = start_read_device_info(protocol)
loop {
    present_effects(step.effects)
    match step.action {
        .None => {
            protocol = step.protocol
            match step.result {
                .Some(.Ok(result)) => { /* use result */ },
                .Some(.Err(message)) => { /* show error */ },
                .None => { /* unreachable */ },
            }
            break
        },
        .Some(action) => {
            let outcome = perform_action(action) // bridge_call or timer
            let state = step.state ?? { break } // running steps always have state
            step = resume(move state, move outcome)
        },
    }
}
```

The app starts a new operation with the last `ProtocolState`:
`start_read_user_settings(protocol)`, etc. If the operator closes the transport
outside the protocol, set `is_open = false`, `in_session = false` (or create a
fresh `ProtocolState.new(is_usb_c, false)`) before the next operation.

## Operation semantics

All timing, retries, framing, commands, headers, checksums, echoes, progress
cadence, sleeps, and session resets follow `src/protocol.ts`:

- **enter_download_mode**: USB-C calls `Open(230400)`, flushes, then repeats
  `Write(BB 45 76)` + `ReadExact(3, 200)` until the magic echoes, then flushes
  and sets `in_session = true`. Non-USB-C performs the 4800-baud beacon
  handshake (open or set-baud 4800, flush, require two consecutive `0xFD`
  reads, write `FE FE FE FE`, sleep 10 ms, set baud 115200, flush) and sets
  `in_session = true`.
- **read_device_info**: SWV then VDF; when model ID != `0x01` also VSF and VBD
  (GPS DB date accepted only if `<= 99991231`); then VVR (voice IC bits:
  `0x5400 -> La1`, `0xa800 -> La2`, otherwise `Nu`); then VLE when model
  metadata has `bt = true`. Failed optional fields log `<CMD> failed: ...`
  and continue. Each version-field transaction clears `in_session`.
- **read_user_settings** / **read_wifi_info**: sync (`SYN`), send `USR`/`LEG`,
  expect `DAT`, ACK, u16 LE length, ACK, payload + XOR checksum, ACK, `END`,
  expect `END`, write `END`. Checksum errors match exactly; WiFi payload has
  trailing NUL bytes removed after UTF-8 decoding. Both clear `in_session`.
- **write_user_settings** / **write_wifi_info**: sync, send `USW`/`LES`,
  expect `DAT`, then one length/ACK/checksummed-packet/ACK round for settings
  (checksum over NV data) or two rounds for WiFi (SSID and password each
  NUL-terminated, checksum over bytes including the NUL), then `END` + ACK.
  Both clear `in_session`.
- **flash_firmware_block**:
  - MCU (UI/DSP/GPS/BLE): sync, target setup writes (`UWS`, `DSW`,
    `FSW`+`DSW`, `LEW`), 4-byte block-count header and echo, ACK; BLE inserts
    `CLR` + 15 s ACK + ACK; 5 s ready ACK; per-block 2-byte index + 1 s ACK
    and checksummed chunk + 2 s ACK with four attempts per block, 0xFF padding
    to 512 bytes (1024 for BLE); progress every 4 blocks and on the last;
    `END` + 2 s ACK; clears `in_session` and emits `Sleep(500)`.
  - Sound DB: beginSession, `VWU`, expect `SYN`, `SYN`, expect `RDY`, count
    echo, ACK, 10 s ready ACK, 1024-byte blocks decoded with old-model key
    `0xE1`, progress every 8 blocks and last, `END` + ACK; clears
    `in_session`.
  - GPS DB: beginSession, `DBW`, ready token `RDY` or `RDA`, POI count (low
    16 bits of `block.extra`) echo, version (`block.version`) echo, block
    count echo, `CLR` + 30 s ACK, `END` + expect `RDY`, 128-byte blocks
    (raw for AES or when `device.old_gps_db_key == 0`, otherwise old-model
    decoded with that key), progress every 32 blocks and last, final
    `END` + ACK. Unlike the other flash paths it leaves `in_session` as is
    (typically true after beginSession).

## Timing

Every `ReadExact` carries the exact timeout from `protocol.ts`, and `Sleep` is
an action. The two deadline loops in `protocol.ts` use real wall-clock time via
`Action.Now` (the driver calls `time.monotonic`, returning monotonic
milliseconds):

- Beacon handshake: after the pre-loop flush, read `Now` once and set
  `deadline = now + timeout_ms`. Before each read, read `Now`; fail with the
  beacon timeout message once `now >= deadline`, otherwise read 1 byte with
  timeout `min(500, deadline - now)`. Fast wrong bytes do not consume the
  deadline; read timeouts advance the clock by the actual timeout wait. A read
  timeout does not reset the consecutive-0xFD count; a non-0xFD byte does.
- USB-C download mode: after open and flush, set the deadline the same way.
  Before each attempt, read `Now` and fail once expired. Each attempt writes the
  magic and reads 3 bytes with a 200 ms timeout. Fast wrong echoes retry until
  the real deadline expires.

All other timeout values (1 s, 2 s, 15 s, 30 s), sync retry (one retry for
non-USB-C only), sync's re-beacon sequence, and MCU's four block attempts match
`protocol.ts` exactly.

## State transitions and persistence

`ProtocolState.is_open` becomes true after a successful `Open` or
`SetBaud`; `is_open` is used to choose `Open(4800)` vs `SetBaud(4800)` in
beacon handshakes. `in_session` matches `UnidenProtocol.inSession`:
`enter_download_mode` sets it true; version-field transactions, user settings,
WiFi info, and successful MCU/sound completion clear it; GPS DB does not.
Errors propagate the session flag exactly as the original's `finally` blocks
and statements do.

## Tests

`protocol_tests.blood` and `protocol_flash_tests.blood` drive the state
machines with a scripted `Fake` transport covering happy paths and failure
branches: USB-C vs beacon entry, wall-clock beacon/USB-C timeout and fast-wrong-byte tests, beacon timeout/count reset, all version
fields and progressive partials, optional-field failure logs and drain
formatting, USR/LEG checksums and framing, USW/LES lengths and checksums, ACK
and token mismatches, sync retry with re-beacon, every firmware kind target,
BLE 1024-byte blocks and CLR/15 s timeout, MCU padding/checksums/progress, MCU
retry success and four-attempt failure, sound DB floor blocks + 0xE1 decode +
beginSession beacon, GPS DB legacy/AES/zero-key blocks, GPS echo/token errors,
and `std.Storable` compatibility of the state and public value types.
