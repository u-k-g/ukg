# Uniden R Series Tool

Browser tool for Uniden R Series radar detectors. All application code is Blood 0.0.30:
a blood-web WASM island and a Blood Cloudflare Worker for Uniden firmware metadata and downloads.

## Architecture

- `app/`: browser island UI, state, protocol driver, and the paced version display.
- `core/`: schemas, model tables, presets, and NV settings codec.
- `fw/`: checksum/math helpers, USET and firmware parsing, ZIP extraction.
- `protocol/`: transport-agnostic detector protocol state machines.
- `worker/`: Cloudflare Worker (`web.worker` v2) plus `worker/entry.ts`.
- `bridge/`: TypeScript WebUSB/Web Serial adapter compiled with `tsrs`.
- `site/`: blood-web static site builder.
- `thorn/`: Thorn recipes for Blood, patched blood-web, and the clang/wasm-ld toolchain.
- `styles/` and `public/detectors/`: styling and detector images.

`thorn/blood-web.js` fetches pinned blood-web, applies the small host-bridge patch,
rebuilds its JS, and installs the packages. `scripts/prepare.ts` copies that tree
to the gitignored `vendor/blood-web/` directory.

## Commands

Run from the repository root:

```sh
bun run --cwd apps/uniden-r check
bun run --cwd apps/uniden-r test
bun run --cwd apps/uniden-r build
```

Each script runs through `thorn run --`; no Nix is used by this app. `build`
produces `dist/` (static site), `worker/gen/uniden-worker.wasm`,
`worker/gen/blood-worker.min.js`, and `bridge/dist/bridge.js`.
