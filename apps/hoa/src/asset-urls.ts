// Build-time hashed asset URLs injected by Vite `define` during production builds.
// Falls back to unhashed root paths in dev and non-Vite unit tests.

declare const __HOA_WASM_URL__: string | undefined;
declare const __HOA_LAYOUTS_URL__: string | undefined;

export const DEFAULT_WASM_URL =
  typeof __HOA_WASM_URL__ === "string" ? __HOA_WASM_URL__ : "/game-core.wasm";

export const DEFAULT_LAYOUTS_URL =
  typeof __HOA_LAYOUTS_URL__ === "string" ? __HOA_LAYOUTS_URL__ : "/layouts.bin";
