import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [tailwindcss(), solid()],
  server: { host: "127.0.0.1", port: 8004, strictPort: true },
  preview: { host: "127.0.0.1", port: 8005, strictPort: true },
  build: { target: "es2023" },
});
