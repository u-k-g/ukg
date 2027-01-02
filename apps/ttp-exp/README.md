# Experimental TTP-247 stake printer (`exp.ttp.ukg.one`)

Blood 0.0.30 + `blood-web` rewrite of the TSC TTP-247 pot-stake label editor,
sharing the Thorn toolchain (`blood-bin@0.0.30`, patched `blood-web`,
`clang-wasm`, `bun-bin@1.3.13`) with the main site and `apps/uniden-r`.

The production `apps/stake-printer` (`ttp.ukg.one`) remains untouched. This
experimental build deploys independently as `ukg-ttp-exp` on `exp.ttp.ukg.one`.

## Architecture

- `core/`: pure Blood 0.0.30 TrueType font parser and 203 dpi rasterizer
  (embedded Liberation Sans 2.1.5 Regular + Bold, SIL OFL 1.1), bitmap
  packing/cropping, alignment angle, TSPL2 generation/parser, settings
  migration/persistence, Unicode plant list parser, and preview offset geometry
  (`caps: []`).
- `fonts/`: subsetted Liberation Sans 2.1.5 TTFs (`LICENSE.OFL`) embedded into
  `core/font_data.blood` via `scripts/gen-font-data.ts`.
- `app/`: client-only `blood-web` WASM island (`Canvas2d` previews, pointer
  guide dragging, Single/List modes, TSPL import/export, sequential WebUSB
  batch printing).
- `bridge/`: zero-dependency TypeScript page bridge compiled with `tsrs` for
  WebUSB, localStorage, and DOM helpers (no JS text rasterization).
- `site/`: `web.build` static site builder plus content-hashed `sw.js`.

## Commands

Run from the repository root:

```sh
bun run --cwd apps/ttp-exp check
bun run --cwd apps/ttp-exp test
bun run --cwd apps/ttp-exp build
```
