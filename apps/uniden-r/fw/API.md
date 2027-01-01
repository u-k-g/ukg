# uniden.fw API

Pure Blood port of the old Uniden R Rust/WASM core and ZIP/firmware helpers.
All symbols live in namespace `uniden.fw`, package `uniden.fw`, with no
capabilities and no external dependencies. Byte inputs are `[u8]` slices;
owned outputs are `Vec<u8>`. Multi-byte integers in input formats are
little-endian unless noted.

## Checksums

- `xor_checksum(bytes: [u8]) -> u8` — XOR of every byte; empty input is 0.
- `checksum_bytes(data: [u8]) -> u8` — Rust name for the same function.

## Old-model decoder

The Uniden legacy 4-byte 2-bit-dibit transpose plus key subtraction.

- `old_model_decode_slice(key: u8, mut buf: [u8], offset: u64, len: u64)`
  reads `buf[offset..offset+len]` and writes decoded bytes into `buf[0..len]`.
  No-op when `len < 4` or `offset + len > buf.len()`. Processes complete
  4-byte groups only, leaving bytes after the last full group untouched.
- `old_model_decode(key: u8, data: [u8]) -> Vec<u8>` copies `data` and applies
  the slice decoder at offset 0 with the full length. Matches the older `key &
  0xff` wrapper by taking a `u8`.

## Speed conversions

Exact Rust semantics: convert the integer to `f32`, multiply, truncate to
`i32` with saturation (float-to-int conversion), then round to the nearest
5/10 unit with integer truncating division toward zero.

- `mph_to_kmph(mph: i32) -> i32`: 0 stays 0; otherwise
  `scaled = (mph as f32 * 1.609344).to_i32()`; `((scaled + 5) / 10) * 10`.
  Arithmetic uses wrapping add/mul to mirror Rust release builds.
- `kmph_to_mph(kmph: i32) -> i32`: 0 stays 0; otherwise
  `scaled = (kmph as f32 * 0.621371).to_i32()`; `((scaled + 2) / 5) * 5`.

## K-block and Ka-block 32-bit words

Little-endian 32-bit words with the exact Rust bit layouts.

- `pack_k_block(mode, raw_strength, direction, min_freq, max_freq: u32) -> u32`
  - `mode > 7` contributes 0, else `(mode & 7) << 28`.
  - `direction == 3` encodes `2 << 26`, else `(direction & 3) << 26`.
  - `(raw_strength & 0xFF) << 18`.
  - `min_freq` / `max_freq` equal to `0x1FF` encode raw `0x1FF`; otherwise
    `(freq.wrapping_sub(23900) & 0x1FF)`, placed at bits 9..17 and 0..8.
- `unpack_k_block_mode(word) -> u32`, `unpack_k_block_strength`,
  `unpack_k_block_dir` (raw 3 reads back as 2), `unpack_k_block_min_freq`,
  `unpack_k_block_max_freq` (raw `0x1FF` returns 23900).
- `pack_ka_block(raw_strength, min_freq, max_freq: u32) -> u32`
  - Strength at bits 24..31, frequency offsets clamped to 0..2302
    (`33399..35701`) at bits 12..23 and 0..11.
- `unpack_ka_block_strength(word) -> u32`
- `unpack_ka_block_min_freq(word, is_block2: u32) -> u32`
- `unpack_ka_block_max_freq(word, is_block2: u32) -> u32`
  - Raw `0xFFF` maps to 33749/34999 (min) and 33751/35001 (max) for
    `is_block2 == 0 / != 0`; otherwise `33399 + raw`.

## USET settings files

Types:

```blood
@derive(Eq)
pub struct UsetFile {
    pub model_id: u32
    pub version_ui: u32
    pub nv_data: Vec<u8>
    pub nv_offset: u32
    pub nv_len: u32
}
```

`nv_offset` and `nv_len` mirror the Rust `out_meta` fields (header length 12
and NVRAM length).

- `parse_uset(data: [u8]) -> Result<UsetFile, i32>`
  Error codes match Rust:
  - `-1` (`USET_ERR_TOO_SHORT`): length < 21
  - `-2` (`USET_ERR_MAGIC`): first 4 bytes are not `USET`
  - `-3` (`USET_ERR_LAYOUT`): `hdr_len != 12` or
    `hdr_len + nv_len + 9 != data.len()`
  - `-4` (`USET_ERR_TRAILER`): bytes at `hdr_len + nv_len + 2 .. + 9` are not
    `USERSET`
    Layout: `USET`, u32 LE header length 12, u32 LE nv length, nv bytes, u16 LE
    packed `(model_id << 10) | version_ui`, `USERSET`.
- `build_uset(model_id: u32, version_ui: u32, nv_data: [u8]) -> Vec<u8>`
  Masks `model_id` with `0x3F` and `version_ui` with `0x3FF`; always writes
  a 12-byte header, nv data, packed u16 LE, and `USERSET`.

## Firmware parsing

Types and constants:

```blood
@derive(Eq)
pub struct FirmwareBlock {
    pub offset: u32
    pub length: u32
    pub kind: u32
    pub label: str
    pub model_id: u32
    pub version: u32
    pub extra: u32
}
```

Kind constants (`KIND_*`, plus unprefixed aliases `UI_LEGACY`, etc.):

| Constant            | Value | Label                 |
| ------------------- | ----: | --------------------- |
| `KIND_UI_LEGACY`    |     1 | `UI Firmware`         |
| `KIND_DSP_LEGACY`   |     2 | `DSP Firmware`        |
| `KIND_GPS_LEGACY`   |     3 | `GPS Firmware`        |
| `KIND_SOUND_LEGACY` |     4 | `Sound DB`            |
| `KIND_GPSDB_LEGACY` |     5 | `GPS DB (Legacy)`     |
| `KIND_GPSDB_AES`    |     6 | `GPS DB (AES)`        |
| `KIND_BLE`          |     7 | `BLE Firmware`        |
| `KIND_ST_UI`        |     8 | `UI Firmware (ST)`    |
| `KIND_ST_DSP`       |     9 | `DSP Firmware (ST)`   |
| `KIND_ST_GPS`       |    10 | `GPS Firmware (ST)`   |
| `KIND_ST_SOUND`     |    11 | `Sound DB (ST)`       |
| `KIND_SU_SOUND`     |    12 | `Sound DB (SU)`       |
| `KIND_N2_UI`        |    13 | `UI Firmware (N2)`    |
| `KIND_N2_DSP`       |    14 | `DSP Firmware (N2)`   |
| `KIND_N2_GPS`       |    15 | `GPS Firmware (N2)`   |
| `KIND_N3_DSP`       |    16 | `DSP Firmware (N3)`   |
| `KIND_N3_GPS`       |    17 | `GPS Firmware (N3)`   |
| `KIND_NMGF`         |    18 | `GPS Extended (NMGF)` |

- `kind_label(kind: u32) -> str` — labels above; unknown kinds produce
  `"Block N"` matching `wasm.ts`.
- `parse_firmware_bin(data: [u8]) -> Result<Vec<FirmwareBlock>, i32>`
  Parses standalone GPS DB footers (`LRDB`, `DFDB`, `IRDB`, `AEUS`,
  `AENZ`, `AEIL`, `AEEU`), the combined 12-byte legacy header with optional
  12-byte sound header, legacy UI/DSP/GPS/Sound blocks, and extended TLV blocks
  (13 tags plus NMGF metadata skip). Alignment (1/512/1024), 2-byte version
  trailers vs 7-byte magic trailers, sound DB version decoding with key
  `0xE1`, and GPSDB 12-byte footers (POI, version, footer tag kind/model
  overrides) follow the Rust parser exactly.
  Error codes match Rust:
  - `-1` (`FW_ERR_TOO_SHORT`): data length < 12
  - `-2` (`FW_ERR_SOUND_HEADER`): sound header flag set but 12 bytes missing
  - `-3` (`FW_ERR_LEGACY_OVERRUN`): legacy block overruns input
  - `-4` (`FW_ERR_LEGACY_MAGIC`): legacy trailer magic mismatch
  - `-5` (`FW_ERR_TLV`): TLV payload overrun or magic mismatch
  - `-6` (`FW_ERR_NO_ENTRIES`): no blocks parsed

  Deviation: the Blood function returns `Result<Vec<FirmwareBlock>, i32>`
  rather than a bare `Vec`, so callers can handle the Rust error codes instead
  of panicking or losing them. `.Ok(entries)` yields the same entries as the
  old `parseFirmwareBin` wrapper.

## ZIP extraction

Types:

```blood
@derive(Eq)
pub struct ZipEntry {
    pub name: str
    pub data: Vec<u8>
}

@derive(Eq)
pub enum ZipError {
    MissingEocd
    InvalidCentralDirectory
    InvalidLocalHeader
    UnsupportedMethod { method: u16 }
    NoBinFile
    InflateFailed
}
```

- `extract_bin_from_zip(data: [u8]) -> Result<ZipEntry, ZipError>`
  - Scans backward up to 65557 bytes for EOCD `0x06054B50`.
  - Walks central directory entries; skips names not ending (ASCII
    case-insensitive) in `.bin` and names starting with `__MACOSX/`.
  - Reads the local header (honoring local name/extra lengths), supports
    method 0 stored and method 8 raw DEFLATE via
    `std.compress.deflate.inflate_raw(..., std.u64.MAX)`.
  - Returns the first matching entry's decoded name (UTF-8 lossy, like
    TextDecoder) and bytes.
  - Errors: missing/invalid EOCD, invalid central directory entry or bounds,
    invalid local header or bounds, unsupported method, no `.bin` entry, and
    malformed deflate stream.
- `zip_error_message(e: ZipError) -> str` and `ZipError.message()` produce the
  `src/zip.ts` error texts; `InflateFailed` maps to
  `"Invalid ZIP deflate stream"` (JS surfaced the platform DecompressionStream
  error instead).

## Tests and fixtures

`fw_tests.blood` ports every Rust unit test and adds coverage for USET error
codes, K/Ka boundaries, all standalone GPS footer tags, legacy sound header and
sound DB version, TLV GPSDB footer handling, no-version payload/sound version
tail extraction, all kind labels, ZIP stored/deflate paths, `__MACOSX`/non-bin
skipping, uppercase `.BIN`, trailing EOCD comment scanning, and every error
branch. The stored and deflate-raw ZIP fixtures are embedded byte arrays in
`fw_tests.blood`, generated with Node `zlib.deflateRawSync` at level 6.
