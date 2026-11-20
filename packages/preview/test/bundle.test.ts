import { describe, expect, test } from "bun:test";
import { ordersScreen, reactVite } from "@ezzo-low/templates";
import * as esbuild from "esbuild";
import { bundle, PREVIEW_SANDBOX, previewHtml } from "../src/bundle";

const starter = reactVite.files;

describe("bundling a generated frontend without Node in the browser", () => {
  test("the starter bundles, keeps npm packages external, and collects CSS", async () => {
    const b = await bundle(esbuild, starter);
    expect(b.packages).toEqual(["lucide-react", "react-dom/client", "react/jsx-runtime"]);
    expect(b.css).toContain("@tailwind base");
    expect(b.css).toContain("--accent");
    // The look's font is a package: not imported as a module, and linked in the preview at its pinned version.
    expect(b.fonts).toEqual(["@fontsource-variable/inter-tight"]);
    const html = previewHtml(starter, b);
    expect(html).toContain(
      'href="https://cdn.jsdelivr.net/npm/@fontsource-variable/inter-tight@5.3.0/index.css"',
    );
    expect(html).not.toContain("fonts.googleapis.com");
    // A version that is not a plain version string never reaches the page's markup.
    const odd = {
      ...starter,
      "package.json": JSON.stringify({
        dependencies: { "@fontsource-variable/inter-tight": '1"><script>x()</script>' },
      }),
    };
    expect(previewHtml(odd, b)).not.toContain("<script>x()");
    // Icons come from the CDN at the version the template pins, sharing the page's React.
    expect(previewHtml(starter, b)).toContain(
      '"lucide-react":"https://esm.sh/lucide-react@1.68.0?external=react,react-dom"',
    );
    expect(b.js).toContain("Your app");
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

describe("the preview cannot reach the designer", () => {
  test("the sandbox lets scripts run but gives the page its own opaque origin", () => {
    const flags = PREVIEW_SANDBOX.split(" ");
    expect(flags).toContain("allow-scripts");
    expect(flags).not.toContain("allow-same-origin");
    expect(flags).not.toContain("allow-top-navigation");
    expect(flags).not.toContain("allow-popups-to-escape-sandbox");
  });

  test("storage works in the page through an in-memory stand-in, set up before the app runs", async () => {
    const b = await bundle(esbuild, starter);
    const html = previewHtml(starter, b);
    const shim = html.indexOf('for (const name of ["localStorage", "sessionStorage"])');
    expect(shim).toBeGreaterThan(-1);
    expect(shim).toBeLessThan(html.indexOf('<script type="module">'));
  });
});

test("a site with the sign-in module bundles, with OpenAuth's client from the CDN", async () => {
  const { authClientSource } = await import("@ezzo-low/templates");
  const files = {
    ...starter,
    "src/auth.ts": authClientSource("VITE_AUTH_URL", "./api"),
    "src/api.ts": `${starter["src/api.ts"]}\nexport function signRequestsWith(_: unknown) {}\n`,
    "src/App.tsx":
      'import { currentUser, signIn } from "./auth";\nexport function App() { return <button onClick={() => void signIn()}>{currentUser()?.email ?? "Sign in"}</button>; }\n',
    "package.json": JSON.stringify({
      dependencies: { "@openauthjs/openauth": "0.4.3", react: "^18.3.1", "react-dom": "^18.3.1" },
    }),
  };
  const b = await bundle(esbuild, files);
  expect(b.packages).toContain("@openauthjs/openauth/client");
  expect(previewHtml(files, b)).toContain(
    '"@openauthjs/openauth/client":"https://esm.sh/@openauthjs/openauth@0.4.3/client?external=react,react-dom"',
  );
});

test("any import.meta.env variable the preview does not set reads as undefined, as in Vite", async () => {
  const files = {
    ...starter,
    "src/App.tsx":
      'export const flag = import.meta.env.VITE_AUTH_URL ?? "unset";\nexport function App() { return null; }\n',
  };
  const b = await bundle(esbuild, files);
  expect(b.js).toContain('MODE: "preview"');
  expect(b.js).not.toMatch(/^[^/]*\bimport\.meta\.env\./m);
});
