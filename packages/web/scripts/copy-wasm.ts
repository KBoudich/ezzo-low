// The in-browser preview bundler needs esbuild's WebAssembly binary served as a static file.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const from = join(
  dirname(Bun.resolveSync("esbuild-wasm/package.json", import.meta.dir)),
  "esbuild.wasm",
);
const to = join(import.meta.dir, "../public/esbuild.wasm");
mkdirSync(dirname(to), { recursive: true });
copyFileSync(from, to);
