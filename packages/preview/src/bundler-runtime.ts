// The ESM browser build; the package default is CommonJS, which Vite does not convert when excluded from pre-bundling.

import type { Files } from "@ezzo-low/graph";
import * as esbuild from "esbuild-wasm/esm/browser.js";
import { bundle, previewHtml } from "./bundle";
import type { PreviewRuntime } from "./runtime";

let initialized: Promise<void> | undefined;

/**
 * No Node.js in the browser at all: the project's source is bundled with esbuild (MIT, WebAssembly)
 * and npm packages come from a CDN. Enough for a client-side React app, which is what we generate.
 */
export class BundlerRuntime implements PreviewRuntime {
  /** Where the host app serves esbuild.wasm from. */
  static wasmURL = "/esbuild.wasm";
  readonly name = "bundler";
  private files: Files = {};
  private frame?: HTMLIFrameElement;
  private log: (line: string) => void = () => {};

  async start(files: Files, frame: HTMLIFrameElement, log: (line: string) => void) {
    this.files = { ...files };
    this.frame = frame;
    this.log = log;
    log("loading esbuild");
    initialized ??= esbuild.initialize({ wasmURL: BundlerRuntime.wasmURL });
    await initialized;
    await this.render();
  }

  async update(changed: Files) {
    Object.assign(this.files, changed);
    await this.render();
  }

  async stop() {
    if (this.frame) this.frame.srcdoc = "";
  }

  private async render() {
    const started = performance.now();
    const b = await bundle(esbuild, this.files);
    this.log(
      `bundled in ${Math.round(performance.now() - started)} ms, packages from CDN: ${b.packages.join(", ")}`,
    );
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("preview did not start within 20 s")), 20000);
      const onMessage = (e: MessageEvent) => {
        if (e.source !== this.frame!.contentWindow) return;
        if (e.data?.type === "preview-error") this.log(`error in preview: ${e.data.message}`);
        if (e.data?.type !== "preview-ready") return;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve();
      };
      window.addEventListener("message", onMessage);
      this.frame!.srcdoc = previewHtml(this.files, b);
    });
  }
}
