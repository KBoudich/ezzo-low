import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Previewing a project that needs a dev server runs it in a WebContainer, which needs
// SharedArrayBuffer. Browsers only allow that on cross-origin isolated pages.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "credentialless",
};

export default defineConfig({
  plugins: [react()],
  server: { headers: isolation },
  preview: { headers: isolation },
  optimizeDeps: { exclude: ["esbuild-wasm"] },
});
