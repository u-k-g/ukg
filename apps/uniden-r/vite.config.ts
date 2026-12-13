import { execFile } from "node:child_process";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import solid from "vite-plugin-solid";

const apiProxy = {
  "/api": {
    target: "https://r.ukg.one",
    changeOrigin: true,
  },
};

// Rebuilds the Rust core when its sources change in dev. build-wasm.cjs
// rewrites uniden-boot.js, which Vite then reloads like any other module.
function rebuildWasm(): Plugin {
  const coreDir = path.resolve(import.meta.dirname, "uniden-core");
  return {
    name: "rebuild-wasm",
    apply: "serve",
    configureServer(server) {
      server.watcher.add([path.join(coreDir, "src"), path.join(coreDir, "Cargo.toml")]);
      let running = false;
      let again = false;
      const build = () => {
        if (running) {
          again = true;
          return;
        }
        running = true;
        execFile("node", ["build-wasm.cjs"], { cwd: import.meta.dirname }, (err, _out, stderr) => {
          running = false;
          if (err) server.config.logger.error(`WASM build failed:\n${stderr}`);
          else server.config.logger.info("Rebuilt WASM core.");
          if (again) {
            again = false;
            build();
          }
        });
      };
      server.watcher.on("change", (file) => {
        if (file.startsWith(coreDir) && !file.includes(`${path.sep}target${path.sep}`)) build();
      });
    },
  };
}

export default defineConfig({
  plugins: [solid(), rebuildWasm()],
  server: { host: "127.0.0.1", port: 8002, strictPort: true, proxy: apiProxy },
  preview: { host: "127.0.0.1", port: 8003, strictPort: true, proxy: apiProxy },
  build: { target: "es2023" },
});
