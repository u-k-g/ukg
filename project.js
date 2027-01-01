// ukg.one site toolchain: Blood 0.0.30, patched blood-web, Typst, and Bun.
export default [
  thorn.import("bun-bin@1.3.13"),
  thorn.import("blood-bin@0.0.30"),
  thorn.import("./apps/uniden-r/thorn/clang-wasm.js"),
  thorn.import("./apps/uniden-r/thorn/blood-web.js"),
  thorn.import("./thorn/typst.js"),
];
