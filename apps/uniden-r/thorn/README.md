# Uniden R Thorn toolchain

All toolchain inputs are declared in `../project.js` and pinned in
`../thorn.lock`. The recipes are Linux x86-64 only.

## Inputs

- `bun-bin@1.3.13`: Bun runtime used by `thorn/blood-web.js`.
- `blood-bin@0.0.30`: Blood 0.0.30 compiler and standard library.
- `thorn/clang-wasm.js`: Clang 19, lld, and wasm-ld wrappers plus a Debian 12
  runtime/dev sysroot. Exposes `clang`, `clang++`, `clang-19`, `clang++-19`,
  `clang-cpp`, `ld.lld`, `ld.lld-19`, `wasm-ld`, `wasm-ld-19`, and `lld`.
- `thorn/blood-web.js`: fetches blood-web commit
  `8c85c3e72a82c64792a0ede1a312526b9948f596` with its pinned SHA-256, applies
  `thorn/blood-web-patch/blood-web.patch` through `apply-patch.ts`, prunes
  test files, rebuilds the JS bundles and `pkg/web/runtime/assets.blood` with
  Bun, and installs:
  - `$out/pkg/web`: all blood-web packages including `web.runtime` and `web.build`
  - `$out/js`: JS bundles including `blood-worker.min.js`
  - `$out/share/licenses/blood-web`: license, readme, patch notice, and patch
  - `$out/bin/blood-web-root`: prints the installed blood-web package root
- `thorn/blood-web-patch/package.js`: Thorn build input for the local patch,
  applier, and notice. `apply-patch.ts` runs directly with Bun:
  `bun thorn/blood-web-patch/apply-patch.ts thorn/blood-web-patch/blood-web.patch <tree>`.

## Commands

Run from `apps/uniden-r`:

```sh
thorn lock
thorn plan
thorn run -- blood --version
thorn run -- bun --version
thorn run -- clang --version
thorn run -- clang++ --version
thorn run -- wasm-ld --version
thorn run -- ld.lld --version
thorn run -- blood-web-root
thorn build ./thorn/blood-web.js
```

## Blood checks and builds

```sh
thorn run -- blood check fw
thorn run -- blood test fw
thorn run -- blood build app --target wasm32-unknown-unknown --emit cdylib -o /var/tmp/uniden-app.wasm
```

`fw` is a library package with no `entry:`, so `blood build fw` requires an
entry or export function. Use a package entry (as above with `app`) or an
`@export` function when building a wasm artifact.

## Environment layout

`clang-wasm.js` unpacks the pinned Debian runtime/dev packages into a single
sysroot and copies the shared libraries clang and lld need into `$out/lib`.
The wrappers resolve their own package root, set `LD_LIBRARY_PATH` for clang,
lld, and their runtime libraries, and pass the sysroot, include, library, and
linker flags for native compilation. Wasm targets skip the native flags and use
`wasm-ld`.

The blood-web recipe consumes the patch package as a build tool. Its script
applies the unified diff with Bun, removes `*_tests.blood`, `*_spec.blood`,
and `tests.blood` under `pkg`, runs `bun scripts/build-js.mjs`, and checks the
host bridge marker in the generated JS and `assets.blood` before installing.
