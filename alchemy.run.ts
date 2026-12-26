import alchemy from "alchemy";
import { DurableObjectNamespace, Website } from "alchemy/cloudflare";
import { CloudflareStateStore } from "alchemy/state";

const attachProductionDomain = process.env.ATTACH_PRODUCTION_DOMAIN === "true";

const app = await alchemy("ukg", {
  stateStore: (scope) =>
    new CloudflareStateStore(scope, {
      scriptName: "ukg-alchemy-state",
    }),
});

const site = await Website("site", {
  name: "ukg-one",
  build: "nix build .#site --out-link dist",
  assets: {
    directory: "./dist",
    html_handling: "auto-trailing-slash",
    not_found_handling: "404-page",
    _headers: `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
/index.html
  Cache-Control: public, max-age=0, must-revalidate, no-transform
/fonts/*
  Cache-Control: public, max-age=31536000, immutable
/resume.pdf
  Cache-Control: public, max-age=0, must-revalidate, no-transform`,
  },
  domains: attachProductionDomain
    ? [
        { domainName: "ukg.one", adopt: true },
        { domainName: "www.ukg.one", adopt: true },
      ]
    : undefined,
  previewSubdomains: true,
  url: true,
});

console.log(`Deployed ukg.one site: ${site.url}`);

const printer = await Website("stake-printer", {
  name: "ukg-ttp",
  build: "node apps/stake-printer/build.cjs",
  assets: {
    directory: "./apps/stake-printer/dist",
    html_handling: "auto-trailing-slash",
    not_found_handling: "none",
    _headers: `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: usb=(self), camera=(), microphone=(), geolocation=()
  Cache-Control: no-cache`,
  },
  domains: [{ domainName: "ttp.ukg.one", adopt: true }],
  previewSubdomains: true,
  url: true,
});

console.log(`Deployed TTP-247 printer: ${printer.url}`);

const uboFilters = await Website("ubo-filters", {
  name: "ukg-ubo-filters",
  assets: {
    directory: "./apps/ubo-filters",
    html_handling: "none",
    not_found_handling: "none",
    _redirects: "/ /filters.txt 200",
    _headers: `/*
  X-Content-Type-Options: nosniff
  Cache-Control: public, max-age=0, must-revalidate, no-transform`,
  },
  domains: [{ domainName: "ubofilters.ukg.one", adopt: true }],
  previewSubdomains: true,
  url: true,
});

console.log(`Deployed uBlock Origin filters: ${uboFilters.url}`);

const unidenR = await Website("uniden-r", {
  name: "ukg-uniden-r",
  build: "node apps/uniden-r/build.cjs",
  entrypoint: "./apps/uniden-r/worker/index.ts",
  assets: {
    directory: "./apps/uniden-r/dist",
    html_handling: "auto-trailing-slash",
    not_found_handling: "none",
    run_worker_first: ["/api/*"],
    _headers: `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: usb=(self), serial=(self), camera=(), microphone=(), geolocation=()
  Cache-Control: no-cache`,
  },
  domains: [{ domainName: "r.ukg.one", adopt: true }],
  previewSubdomains: true,
  url: true,
});

console.log(`Deployed Uniden R Series tool: ${unidenR.url}`);

const jadensPrinter = await Website("jadens-printer", {
  name: "ukg-jadens-printer",
  build: "bun run --cwd apps/jadens-printer build",
  assets: {
    directory: "./apps/jadens-printer/dist",
    html_handling: "auto-trailing-slash",
    not_found_handling: "none",
    _headers: `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: usb=(self), serial=(self), camera=(), microphone=(), geolocation=()
  Cache-Control: no-cache`,
  },
  domains: [{ domainName: "jaden.ukg.one", adopt: true }],
  previewSubdomains: true,
  url: true,
});

console.log(`Deployed JADENS printer: ${jadensPrinter.url}`);

const hoa = await Website("hoa", {
  name: "ukg-hoa",
  build: "bun run --cwd apps/hoa build",
  entrypoint: "./apps/hoa/worker/index.ts",
  bindings: {
    ROOMS: DurableObjectNamespace("hoa-rooms", {
      className: "HoaRoom",
      sqlite: true,
    }),
  },
  assets: {
    directory: "./apps/hoa/dist",
    html_handling: "auto-trailing-slash",
    not_found_handling: "none",
    run_worker_first: ["/api/*"],
    _headers: `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/fonts/*
  Cache-Control: public, max-age=2592000
/audio/*
  Cache-Control: public, max-age=604800
/layouts/*
  Cache-Control: public, max-age=60
/layouts-bundle.json
  Cache-Control: public, max-age=60
/game-core.wasm
  Cache-Control: public, max-age=3600
/api/*
  Cache-Control: no-store
/
  Cache-Control: no-cache
/index.html
  Cache-Control: no-cache
/play
  Cache-Control: no-cache
/play.html
  Cache-Control: no-cache`,
  },
  domains: attachProductionDomain ? [{ domainName: "hoa.ukg.one", adopt: true }] : undefined,
  previewSubdomains: false,
  url: true,
});

console.log(`Deployed THE HOA: ${hoa.url}`);

await app.finalize();
