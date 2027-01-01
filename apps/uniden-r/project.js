// Uniden R Series tool toolchain and patched blood-web package.
export default [
  thorn.import("bun-bin@1.3.13"),
  thorn.import("blood-bin@0.0.30"),
  thorn.import("./thorn/clang-wasm.js"),
  thorn.import("./thorn/blood-web.js"),
];
