import type { Files } from "@ezzo-low/graph";

/** Minimal slice of the esbuild API, so the same code runs with esbuild-wasm (browser) and esbuild (tests). */
type Esbuild = {
  build(options: Record<string, unknown>): Promise<{ outputFiles?: { text: string }[] }>;
};

/** The part of esbuild's plugin API used here. */
type PluginBuild = {
  onResolve(
    options: { filter: RegExp },
    callback: (args: { path: string; importer: string; kind: string }) => unknown,
  ): void;
  onLoad(
    options: { filter: RegExp; namespace?: string },
    callback: (args: { path: string }) => unknown,
  ): void;
};

const EXT = ["", ".tsx", ".ts", ".jsx", ".js", ".css", "/index.tsx", "/index.ts"];

function resolve(files: Files, from: string, spec: string): string | undefined {
  const base = spec.startsWith("/")
    ? spec.slice(1)
    : [...from.split("/").slice(0, -1), spec].join("/");
  const parts: string[] = [];
  for (const p of base.split("/")) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  const path = parts.join("/");
  return EXT.map((e) => path + e).find((p) => p in files);
}

/** `fonts`: Fontsource packages the project imports for their CSS (self-hosted fonts in a real build). */
export type Bundle = { js: string; css: string; packages: string[]; fonts: string[] };

/**
 * Bundles the project's own source with esbuild. npm packages are left as bare imports
 * and listed, so the page can load them from a CDN through an import map.
 */
export async function bundle(
  esbuild: Esbuild,
  files: Files,
  entry = "src/main.tsx",
): Promise<Bundle> {
  const packages = new Set<string>();
  const fonts = new Set<string>();
  const css: string[] = [];
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    // Errors are returned to the caller, which decides how to show them.
    logLevel: "silent",
    format: "esm",
    jsx: "automatic",
    target: "es2022",
    define: {
      // As in Vite: import.meta.env is an object, and a variable that is not set reads as undefined. The
      // preview sets none, so the API client uses its stand-in and sign-in is faked.
      "import.meta.env": JSON.stringify({ DEV: true, PROD: false, MODE: "preview", BASE_URL: "/" }),
      "import.meta.env.VITE_API_URL": "undefined",
      "import.meta.env.DEV": "true",
      "import.meta.env.MODE": '"preview"',
    },
    plugins: [
      {
        name: "project-files",
        setup(build: PluginBuild) {
          build.onResolve(
            { filter: /.*/ },
            (args: { path: string; importer: string; kind: string }) => {
              if (args.kind === "entry-point")
                return { path: args.path.replace(/^\.?\//, ""), namespace: "project" };
              if (args.path.startsWith(".") || args.path.startsWith("/")) {
                const found = resolve(files, args.importer, args.path);
                if (!found)
                  return {
                    errors: [{ text: `Cannot find "${args.path}" imported from ${args.importer}` }],
                  };
                return { path: found, namespace: "project" };
              }
              // A font package is CSS plus font files. A real build bundles them into the site; the preview
              // links the same package's stylesheet instead of importing it as a module.
              if (/^@fontsource(-variable)?\/[a-z0-9-]+$/.test(args.path)) {
                fonts.add(args.path);
                return { path: args.path, namespace: "font" };
              }
              packages.add(args.path);
              return { path: args.path, external: true };
            },
          );
          build.onLoad({ filter: /.*/, namespace: "font" }, () => ({ contents: "", loader: "js" }));
          build.onLoad({ filter: /.*/, namespace: "project" }, (args: { path: string }) => {
            const contents = files[args.path]!;
            if (args.path.endsWith(".css")) {
              css.push(contents);
              return { contents: "", loader: "js" };
            }
            return {
              contents,
              loader: args.path.endsWith(".tsx")
                ? "tsx"
                : args.path.endsWith(".ts")
                  ? "ts"
                  : args.path.endsWith(".jsx")
                    ? "jsx"
                    : "js",
            };
          });
        },
      },
    ],
  });
  return {
    js: result.outputFiles![0]!.text,
    css: css.join("\n"),
    packages: [...packages].sort(),
    fonts: [...fonts].sort(),
  };
}

/**
 * The preview iframe's sandbox. Scripts run, but without `allow-same-origin` the page gets an opaque origin:
 * generated code (and any package it loads from the CDN) cannot reach the designer's storage, where the
 * model API key lives, nor its DOM or cookies. Navigating the top window is not allowed either.
 */
export const PREVIEW_SANDBOX = "allow-scripts allow-forms";

/**
 * Runs before the app. In an opaque origin `localStorage` and `sessionStorage` throw, so generated apps that
 * keep state there would break; give them an in-memory stand-in that lasts until the next reload.
 */
const STORAGE_SHIM = `(() => {
  const memory = () => {
    const m = new Map();
    return {
      get length() { return m.size; },
      key: (i) => [...m.keys()][i] ?? null,
      getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
      setItem: (k, v) => { m.set(String(k), String(v)); },
      removeItem: (k) => { m.delete(String(k)); },
      clear: () => m.clear(),
    };
  };
  for (const name of ["localStorage", "sessionStorage"]) {
    try { window[name].length; } catch { Object.defineProperty(window, name, { value: memory(), configurable: true }); }
  }
})();`;

/**
 * What the preview page may load and send. The sandbox keeps it from the designer; this keeps it from the rest of
 * the internet, so a generated page (or a package it pulls in) cannot send what a person types into the preview
 * to a server of its own. Only the three CDNs the preview itself uses are reachable, and only to fetch from:
 * no `fetch`, XHR, WebSocket, image, frame or form request goes anywhere else, so the site's own API is not
 * reachable from the preview either (the generated client answers from its in-memory stand-in there).
 */
export const PREVIEW_CSP_HOSTS = {
  scripts: ["https://esm.sh", "https://cdn.tailwindcss.com"],
  styles: ["https://cdn.jsdelivr.net"],
  fonts: ["https://cdn.jsdelivr.net"],
} as const;

export const PREVIEW_CSP = [
  "default-src 'none'",
  // The page's own scripts are inline; Tailwind's in-browser compiler builds its styles with eval.
  `script-src 'unsafe-inline' 'unsafe-eval' ${PREVIEW_CSP_HOSTS.scripts.join(" ")}`,
  `style-src 'unsafe-inline' ${PREVIEW_CSP_HOSTS.styles.join(" ")}`,
  `font-src data: ${PREVIEW_CSP_HOSTS.fonts.join(" ")}`,
  "img-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** Tells the designer, in words, what the policy stopped, instead of a page that just fails to load something. */
const CSP_REPORTER = `(() => {
  const told = new Set();
  window.addEventListener("securitypolicyviolation", (e) => {
    let host = e.blockedURI;
    try { host = new URL(e.blockedURI).host || e.blockedURI; } catch {}
    const key = e.effectiveDirective + host;
    if (told.has(key)) return;
    told.add(key);
    parent.postMessage({ type: "preview-error", message: "The preview blocked a request to " + host + " (" + e.effectiveDirective + "). The preview only reaches its own package CDNs; this works on the deployed site." }, "*");
  });
})();`;

/** A self-contained page for the preview iframe. */
export function previewHtml(files: Files, b: Bundle): string {
  const deps: Record<string, string> = {
    ...JSON.parse(files["package.json"] ?? "{}").dependencies,
  };
  const version = (pkg: string) => (deps[pkg] ?? "latest").replace(/^[\^~]/, "");
  const imports: Record<string, string> = {};
  // React is always mapped: packages loaded with ?external=react import it by bare name
  // even when the app's own code does not.
  for (const spec of new Set([...b.packages, "react", "react-dom"])) {
    const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!;
    const sub = spec.slice(name.length);
    // Every package must share one copy of React, so React is kept external for the others.
    const external =
      name === "react"
        ? ""
        : name === "react-dom"
          ? "?external=react"
          : "?external=react,react-dom";
    imports[spec] = `https://esm.sh/${name}@${version(name)}${sub}${external}`;
  }
  const usesTailwind = /@tailwind\s/.test(b.css);
  // The look's web font, from the project's own page head (the preview builds its own page).
  // The fonts' stylesheets, at the versions the project pins. This reaches only the person designing, in the
  // preview; the deployed site serves the same fonts itself from its build.
  const font = b.fonts
    .map(
      (pkg) =>
        `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/${pkg}@${/^[\w.-]+$/.test(version(pkg)) ? version(pkg) : "latest"}/index.css" />`,
    )
    .join("\n    ");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}" />
    <script>${CSP_REPORTER}</script>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    ${font}
    <script type="importmap">${JSON.stringify({ imports })}</script>
    ${usesTailwind ? '<script src="https://cdn.tailwindcss.com"></script>' : ""}
    <style${usesTailwind ? ' type="text/tailwindcss"' : ""}>${b.css.replace(/<\/style/g, "<\\/style")}</style>
  </head>
  <body>
    <div id="root"></div>
    <script>${STORAGE_SHIM}</script>
    <script>
      window.addEventListener("error", (e) => parent.postMessage({ type: "preview-error", message: String(e.message) }, "*"));
      window.addEventListener("unhandledrejection", (e) => parent.postMessage({ type: "preview-error", message: String(e.reason) }, "*"));
    </script>
    <script type="module">${b.js.replace(/<\/script/g, "<\\/script")}
parent.postMessage({ type: "preview-ready" }, "*");</script>
  </body>
</html>`;
}
