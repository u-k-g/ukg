// Cloudflare Worker entry: uniden.worker Blood wasm behind blood-web's loader.
import { createWorker } from "./gen/blood-worker.min.js";
import wasm from "./gen/uniden-worker.wasm";

export default createWorker(wasm);
