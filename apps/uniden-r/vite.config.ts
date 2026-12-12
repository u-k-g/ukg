import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

const apiProxy = {
  "/api": {
    target: "https://r.ukg.one",
    changeOrigin: true,
  },
};

export default defineConfig({
  plugins: [solid()],
  server: { host: "127.0.0.1", port: 8002, strictPort: true, proxy: apiProxy },
  preview: { host: "127.0.0.1", port: 8003, strictPort: true, proxy: apiProxy },
  build: { target: "es2023" },
});
