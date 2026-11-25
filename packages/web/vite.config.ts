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
  server: {
    headers: isolation,
    // The designer talks to the local API server through this proxy, so the browser only ever
    // sees one origin. The server accepts requests that come from the designer's origin.
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${process.env.EZZO_LOW_PORT ?? 5190}`,
        changeOrigin: false,
        ws: false,
      },
    },
  },
  preview: { headers: isolation },
  optimizeDeps: { exclude: ["esbuild-wasm"] },
});
