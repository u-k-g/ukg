import { resolve } from "node:path";
import { defineConfig } from "vite";

const root = resolve(import.meta.dirname);
const wasmUrl = process.env.HOA_WASM_URL || "/game-core.wasm";
const layoutsUrl = process.env.HOA_LAYOUTS_URL || "/layouts.bin";

export default defineConfig({
  root,
  base: "/",
  publicDir: resolve(root, "public"),
  define: {
    __HOA_WASM_URL__: JSON.stringify(wasmUrl),
    __HOA_LAYOUTS_URL__: JSON.stringify(layoutsUrl),
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api/ws": { target: "ws://127.0.0.1:8080", ws: true, changeOrigin: true },
      "/api": { target: "http://127.0.0.1:8080", changeOrigin: true },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: true,
    proxy: {
      "/api/ws": { target: "ws://127.0.0.1:8080", ws: true, changeOrigin: true },
      "/api": { target: "http://127.0.0.1:8080", changeOrigin: true },
    },
  },
  build: {
    target: "es2022",
    outDir: resolve(root, "dist"),
    emptyOutDir: true,
    assetsDir: "assets",
    rolldownOptions: {
      input: {
        index: resolve(root, "index.html"),
        play: resolve(root, "play.html"),
      },
    },
  },
});
