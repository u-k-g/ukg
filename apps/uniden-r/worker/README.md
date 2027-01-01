# Uniden firmware worker

Cloudflare Worker implementing the Uniden R-series firmware lookup and ZIP download API, written in Blood with `web.worker` v2 (BWW2).

## Files

- `worker.blood` — handler, state machine, routing, query decoding, filename validation, JSON/asset/download replies.
- `worker_tests.blood` — native unit tests driving `on_fetch` / `on_resume` with fake `FetchEvent` / `Outcome` values (no network), plus a BWW2 dispatch lifecycle test.
- `package.blood` — package `uniden.worker`, entry `uniden.worker.bw_worker_call`, `caps: []`, FFI export `bw_worker_call`.

## Exported entry

`@export("bw_worker_call") pub fn bw_worker_call(op: u32, h: u64, arg: u32, input: [u8], mut out: [u8]) -> u64`

It creates `web.worker.Handler.new(on_fetch, on_resume)` and calls `web.worker.dispatch` (BWW2 v2 protocol). The module has zero Wasm imports.

## Routes

| Request                                                           | Result                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/uniden/latest?model=<MODEL>`                            | Decodes the first `model` query parameter like `URLSearchParams` (`+` as space, `%XX` decoding, malformed escapes literal), uppercases it (default `""`). Unsupported -> `400` JSON `{"error":"Unsupported model slug: <MODEL>"}`. Otherwise fetches `https://www.uniden.info/download/index.cfm?s=<MODEL>` with `user-agent: Uniden-R-Series-WebTool/1.0`.                                          |
| `GET /api/uniden/file/<filename>`                                 | Requires `^(R1\|R3\|R4\|R4W\|R7\|R8\|R8W)_\d{8}\.zip$`. Invalid -> `400` JSON `{"error":"Invalid firmware filename"}`. Otherwise fetches `https://www.uniden.info/download/files/<filename>` with the same `user-agent`. Success -> `200` with `content-type: application/zip`, `content-disposition: attachment; filename="<filename>"`, `cache-control: public, max-age=3600` and exact ZIP bytes. |
| Latest upstream non-2xx                                           | `502` JSON `{"error":"Uniden returned HTTP <status>"}`.                                                                                                                                                                                                                                                                                                                                              |
| Latest marker `./files/<MODEL>_` missing                          | `404` JSON `{"error":"No release zip found for <MODEL>"}`.                                                                                                                                                                                                                                                                                                                                           |
| Latest suffix after marker (next 12 JS chars) not `YYYYMMDD.zip`  | `502` JSON `{"error":"Unexpected filename format: <filename>"}`.                                                                                                                                                                                                                                                                                                                                     |
| Latest success                                                    | `200` JSON `{"model":...,"filename":...,"date":"YYYYMMDD","downloadUrl":"/api/uniden/file/<filename>"}`.                                                                                                                                                                                                                                                                                             |
| File upstream non-2xx (or 204/205, matching original `!res.body`) | `502` JSON `{"error":"Uniden download failed (HTTP <status>)"}`.                                                                                                                                                                                                                                                                                                                                     |
| Any other request / method                                        | `Reply.Asset` with no overrides, forwarding to `env.ASSETS.fetch`.                                                                                                                                                                                                                                                                                                                                   |

All JSON replies use `content-type: application/json; charset=utf-8` and `cache-control: no-store`; JSON error messages escape quotes, backslashes, control characters, and controls as `\u00xx` like `JSON.stringify`.

## Build (WebAssembly)

From `apps/uniden-r`:

```sh
thorn run -- blood build uniden.worker.bw_worker_call -o worker/gen/uniden-worker.wasm --emit cdylib --target wasm32-unknown-unknown --opt z --lto full
```

The build emits a zero-import Wasm module exporting `bw_worker_call` (about 87 KB with the current code).

## Tests

From `apps/uniden-r` (native engine, no network):

```sh
thorn run -- blood test uniden.worker --engine native
```

## Cloudflare wrapping

Ship the BWW2-capable loader from the generated blood-web tree (the Thorn recipe copies it to `worker/gen/blood-worker.min.js`). Do not use the older line-framed v1 loader. The committed `worker/entry.ts` wraps it:

```ts
import { createWorker } from "./gen/blood-worker.min.js";
import wasm from "./gen/uniden-worker.wasm";

export default createWorker(wasm);
```

## Implementation notes and tradeoffs

- Upstream requests use `Call.Fetch` rather than `Reply.Proxy`. In `blood-worker.js`, `Reply.Proxy` maps any non-ok upstream response to plain-text `bad gateway` 502 and cannot reproduce the exact JSON error body `{"error":"Uniden returned HTTP <status>"}` / `{"error":"Uniden download failed (HTTP <status>)"}`. The cost is buffering: `Call.Fetch` holds the response in JS and Wasm memory instead of streaming.
- Explicit per-call limits are set: 4 MiB (`MAX_HTML_BYTES`) for the Uniden index HTML and 16 MiB (`MAX_FILE_BYTES`) for ZIP downloads (current releases are about 5 MiB). These override the loader's 4 MiB default `maxFetchBytes`. A ZIP larger than 16 MiB fails the fetch with status 0 and is reported as `502 {"error":"Uniden download failed (HTTP 0)"}`.
- Network failure or timeout (`FetchReply.status == 0`) follows the same non-ok path and returns `502` with `HTTP 0`; the original TypeScript would throw an unhandled fetch rejection (platform 500).
- File upstream `204` / `205` are mapped to the `502` JSON error to match the original `!res.ok || !res.body` check. A 200 response with an empty body is returned as an empty 200 download.
- Latest filename extraction counts 12 UTF-16 code units (scalar chars with surrogate width 2), matching JS `String.slice`. A non-BMP scalar straddling the 12-unit boundary cannot be represented as a lone surrogate in Blood; valid filenames are pure ASCII so this only affects malformed HTML.
- Query decoding follows `URLSearchParams` semantics in Blood: `+` -> space, valid `%XX` bytes, malformed `%` sequences kept literal, invalid UTF-8 decoded lossily to U+FFFD.
- The loader's `Call.Fetch` uses `redirect: "manual"`. The Uniden endpoints currently answer directly with HTTP 200; if upstream starts redirecting, a 3xx is mapped to the 502 JSON error with that status, whereas the TypeScript `fetch` default would follow the redirect.
