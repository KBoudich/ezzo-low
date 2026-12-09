// The ESM browser build; the package default is CommonJS, which Vite does not convert when excluded from pre-bundling.

import type { Files } from "@ezzo-low/graph";
import * as esbuild from "esbuild-wasm/esm/browser.js";
import { bundle, PREVIEW_SANDBOX, previewHtml } from "./bundle";
import { NAVIGATED_AWAY_MESSAGE, NavigationWatch } from "./navigation-watch";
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
  private readonly navigation = new NavigationWatch();
  private watching?: HTMLIFrameElement;
  private listener?: (e: MessageEvent) => void;

  async start(files: Files, frame: HTMLIFrameElement, log: (line: string) => void) {
    this.files = { ...files };
    this.frame = frame;
    this.log = log;
    if (this.watching !== frame) {
      this.watching = frame;
      frame.addEventListener("load", () => {
        if (!this.navigation.loaded()) return;
        // The page went somewhere on its own. Whatever it sent is sent; put an empty page back so it stops.
        this.log(`error in preview: ${NAVIGATED_AWAY_MESSAGE}`);
        this.navigation.expect();
        frame.srcdoc = "";
      });
    }
    log("loading esbuild");
    initialized ??= esbuild.initialize({ wasmURL: BundlerRuntime.wasmURL });
    await initialized;
    await this.render();
  }

  async update(changed: Files, removed: string[] = []) {
    for (const p of removed) delete this.files[p];
    Object.assign(this.files, changed);
    await this.render();
  }

  async stop() {
    if (this.listener) window.removeEventListener("message", this.listener);
    this.listener = undefined;
    if (this.frame) {
      this.navigation.expect();
      this.frame.srcdoc = "";
    }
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
        // Only the preview's own window, and only the two messages it sends. Its text is the app's, so it is
        // shortened and shown as text, never run.
        if (e.source !== this.frame!.contentWindow) return;
        const type = (e.data as { type?: unknown } | null)?.type;
        if (type === "preview-error")
          this.log(
            `error in preview: ${String((e.data as { message?: unknown }).message).slice(0, 500)}`,
          );
        if (type !== "preview-ready") return;
        clearTimeout(timer);
        resolve();
      };
      // Kept after the first paint: a crash in an effect or a click handler comes later and must still be reported.
      // One listener at a time, replaced on every render and dropped on stop.
      if (this.listener) window.removeEventListener("message", this.listener);
      this.listener = onMessage;
      window.addEventListener("message", onMessage);
      // Set before every load: a sandbox change only applies to the next document.
      this.frame!.setAttribute("sandbox", PREVIEW_SANDBOX);
      this.navigation.expect();
      this.frame!.srcdoc = previewHtml(this.files, b);
    });
  }
}
