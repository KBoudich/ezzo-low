import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const noWebcontainerStub = fileURLToPath(new URL("./src/noWebcontainer.ts", import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Commercial license guard: strip StackBlitz WebContainer from Ezzo Cloud builds completely.
      "@ezzo-low/preview/webcontainer": noWebcontainerStub,
      "@webcontainer/api": noWebcontainerStub,
    },
  },
  server: {
    port: 5200,
    proxy: {
      "/api": "http://127.0.0.1:5190",
    },
  },
});
