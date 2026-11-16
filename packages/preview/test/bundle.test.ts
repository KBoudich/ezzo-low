import { describe, expect, test } from "bun:test";
import { ordersScreen, reactVite } from "@ezzo-low/templates";
import * as esbuild from "esbuild";
import { bundle, previewHtml } from "../src/bundle";

const starter = reactVite.files;

describe("bundling a generated frontend without Node in the browser", () => {
  test("the starter bundles, keeps npm packages external, and collects CSS", async () => {
    const b = await bundle(esbuild, starter);
    expect(b.packages).toEqual(["react-dom/client", "react/jsx-runtime"]);
    expect(b.css).toContain("@tailwind base");
    expect(b.js).toContain("Starter");
  });

  test("an AI edit that adds imports still bundles, and the page maps packages to one React", async () => {
    const files = { ...starter, ...ordersScreen };
    const b = await bundle(esbuild, files);
    expect(b.packages).toContain("react");
    const html = previewHtml(files, b);
    expect(html).toContain('"react":"https://esm.sh/react@18.3.1"');
    expect(html).toContain(
      '"react-dom/client":"https://esm.sh/react-dom@18.3.1/client?external=react"',
    );
    expect(html).toContain('type="text/tailwindcss"');
  });

  test("a broken import is reported with the file that caused it", async () => {
    const files = {
      ...starter,
      "src/App.tsx": 'import { x } from "./missing";\nexport const App = () => x;',
    };
    await expect(bundle(esbuild, files)).rejects.toThrow(
      /Cannot find "\.\/missing" imported from src\/App\.tsx/,
    );
  });
});
