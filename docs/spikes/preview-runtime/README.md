# Preview-runtime spike harness (2026-11-25)

Throwaway. Used for `docs/preview-runtime-decision.md`. Not part of the product.

1. `npm install` here. Download the Alpine image once:
   `UNKERNEL_CACHE_DIR=$PWD/cache node -e 'import("unkernel/node").then(m=>m.fetchDistro("alpine"))'`
2. Put the project to test in `files.json` (`{ "path": "contents" }`; for lockfile runs also `files2.json` with a
   `package-lock.json` made by `npm install --package-lock-only`). Bundle the WISP client for Wasmer:
   `npx esbuild node_modules/@mercuryworkshop/wisp-js/src/entrypoints/client.mjs --bundle --platform=browser --format=esm --outfile=out/wisp-client.js`
3. `bun serve.ts` (127.0.0.1:5481, cross-origin isolated), open `/` (unkernel) or `/wasmer.html` (Wasmer) in Chrome
   and drive `window.__run(...)` / `window.__go(...)` from the console, as the decision doc describes.
