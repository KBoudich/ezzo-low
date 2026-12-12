import { describe, expect, test } from "bun:test";
import { ordersScreen, reactVite } from "@ezzo-low/templates";
import * as esbuild from "esbuild";
import {
  bundle,
  PREVIEW_CSP,
  PREVIEW_CSP_HOSTS,
  PREVIEW_SANDBOX,
  previewHtml,
} from "../src/bundle";

const starter = reactVite.files;

describe("bundling a generated frontend without Node in the browser", () => {
  test("the starter bundles, keeps npm packages external, and collects CSS", async () => {
    const b = await bundle(esbuild, starter);
    expect(b.packages).toEqual(["lucide-react", "react-dom/client", "react/jsx-runtime"]);
    expect(b.css).toContain("@tailwind base");
    expect(b.css).toContain("--accent");
    // The look's font is a package: not imported as a module, and linked in the preview at its pinned version.
    expect(b.fonts).toEqual(["@fontsource-variable/instrument-sans"]);
    const html = previewHtml(starter, b);
    expect(html).toContain(
      'href="https://cdn.jsdelivr.net/npm/@fontsource-variable/instrument-sans@5.3.0/index.css"',
    );
    expect(html).not.toContain("fonts.googleapis.com");
    // A version that is not a plain version string never reaches the page's markup.
    const odd = {
      ...starter,
      "package.json": JSON.stringify({
        dependencies: { "@fontsource-variable/instrument-sans": '1"><script>x()</script>' },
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

describe("the preview's network policy", () => {
  const policy = Object.fromEntries(
    PREVIEW_CSP.split("; ").map((d) => [d.split(" ")[0]!, d.split(" ").slice(1)]),
  ) as Record<string, string[]>;

  test("nothing is reachable by default, and nothing can be sent anywhere", () => {
    expect(policy["default-src"]).toEqual(["'none'"]);
    // These are how a page sends data out: requests, sockets, images, frames, forms, a rewritten base.
    for (const sink of ["connect-src", "frame-src", "object-src", "form-action", "base-uri"])
      expect(policy[sink]).toEqual(["'none'"]);
    // An image is a request too; only inline ones.
    expect(policy["img-src"]?.every((v) => v === "data:" || v === "blob:")).toBe(true);
    expect(PREVIEW_CSP).not.toContain("*");
    // A bare scheme (`https:`) would allow every site.
    expect(PREVIEW_CSP).not.toMatch(/\s(https?|wss?):(\s|;|$)/);
  });

  test("the page asks for the policy before it runs anything", async () => {
    const html = previewHtml(starter, await bundle(esbuild, starter));
    const meta = html.indexOf('http-equiv="Content-Security-Policy"');
    expect(meta).toBeGreaterThan(-1);
    expect(html).toContain(`content="${PREVIEW_CSP}"`);
    expect(meta).toBeLessThan(html.indexOf("<script"));
    expect(meta).toBeLessThan(html.indexOf("<link"));
  });

  test("every host the page loads from is allowed, and nothing else is", async () => {
    const withTailwind = { ...starter };
    const b = await bundle(esbuild, withTailwind);
    // Tailwind's CDN script is only added when the project uses it, so make sure this page does.
    const html = previewHtml(withTailwind, { ...b, css: `@tailwind base;\n${b.css}` });
    const body = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "");
    const used = new Set(
      [...body.matchAll(/https:\/\/[a-z0-9.-]+/g)]
        .map((m) => m[0])
        .filter((h) => h !== "https://example.org"),
    );
    const allowed = new Set<string>([
      ...PREVIEW_CSP_HOSTS.scripts,
      ...PREVIEW_CSP_HOSTS.styles,
      ...PREVIEW_CSP_HOSTS.fonts,
    ]);
    expect([...used].filter((host) => !allowed.has(host))).toEqual([]);
    expect([...used].sort()).toEqual([...allowed].sort());
  });

  test("a blocked request is reported to the designer with where it went", async () => {
    const html = previewHtml(starter, await bundle(esbuild, starter));
    expect(html).toContain("securitypolicyviolation");
    expect(html).toContain("The preview blocked a request to");
    expect(html.indexOf("securitypolicyviolation")).toBeLessThan(html.indexOf('type="module"'));
  });
});
