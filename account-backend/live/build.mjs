// Builds the live account Worker with paid plans: dist/account-worker.js (deploy with --no-bundle).
// The shared paid-plans modules in account-backend/ import ./bot-telegram.js, ./bot-store.js and
// ./app-controls.js; here those resolve to live/src/shims so they use the live server's own code.
import { build } from "esbuild";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url)), backend = resolve(here, "..");
const SHIMMED = new Set(["./bot-telegram.js", "./bot-store.js", "./app-controls.js"]);
const shims = {
  name: "live-shims",
  setup(b) {
    b.onResolve({ filter: /^\.\/(bot-telegram|bot-store|app-controls)\.js$/ }, (args) => {
      if (!SHIMMED.has(args.path) || resolve(args.resolveDir) !== backend) return undefined;
      return { path: resolve(here, "src/shims", args.path.slice(2)) };
    });
  },
};
await build({
  entryPoints: [resolve(here, "src/account-worker.js")], bundle: true, format: "esm", platform: "neutral",
  target: "es2022", outfile: resolve(here, "dist/account-worker.js"), plugins: [shims], logLevel: "warning",
  legalComments: "none", minify: false, mainFields: ["module", "main"],
});
console.log("built dist/account-worker.js");
