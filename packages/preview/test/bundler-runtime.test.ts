import { describe, expect, test } from "bun:test";
import { PREVIEW_SANDBOX } from "../src/bundle";

// The runtime needs esbuild-wasm and a DOM, so this checks the one line that matters by reading the source:
// the sandbox is set on the frame before the document is written into it.
describe("the bundler runtime", () => {
  test("sets the sandbox before every srcdoc load", async () => {
    const src = await Bun.file(new URL("../src/bundler-runtime.ts", import.meta.url)).text();
    const sandbox = src.indexOf('setAttribute("sandbox", PREVIEW_SANDBOX)');
    const load = src.indexOf("srcdoc = previewHtml(");
    expect(sandbox).toBeGreaterThan(-1);
    expect(sandbox).toBeLessThan(load);
    expect(PREVIEW_SANDBOX).not.toContain("allow-same-origin");
  });
});
