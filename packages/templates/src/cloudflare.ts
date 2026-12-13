import { astro } from "./astro";
import { reactRouter } from "./react-router";
import { tanstackStart } from "./tanstack-start";
import type { Template } from "./types";

/**
 * SST's Cloudflare site components build the site with Cloudflare's own adapter and refuse a config without
 * `configPath: process.env.SST_WRANGLER_PATH` (cloudflare/helpers/validation.ts), and any wrangler file in the
 * site. This is the same pattern, so a test can hold the starters to it without a deploy.
 */
export const SST_WRANGLER_CHECK = /configPath\s*[:=]\s*process\.env\.SST_WRANGLER_PATH/;

/** Told to the model on a Cloudflare site: the server half runs on Workers, not Node. */
export const WORKERS_RULE =
  "Server code runs on Cloudflare Workers, not Node: do not import Node built-ins (fs, path, child_process, os, crypto from node:) or packages that need them.";

/** A starter whose page code is the same as `base`, deployed by a Cloudflare component instead of an AWS one. */
function onCloudflare(
  base: Template,
  over: {
    id: string;
    label: string;
    files: Template["files"];
    summary: string;
    /** Files of the variant's own that the model must not write. */
    locked?: string[];
  },
): Template {
  return {
    ...base,
    id: over.id,
    label: over.label,
    files: { ...base.files, ...over.files },
    ai: {
      ...base.ai,
      // The base's summary names its React; a variant may install another one (React Router: 18 on AWS, 19 here).
      summary: `${base.ai.summary.replace(/React \d+/, `React ${reactMajor(over.files["package.json"] ?? base.files["package.json"]!)}`)} ${over.summary}`,
      rules: [...base.ai.rules, WORKERS_RULE],
      locked: [...base.ai.locked, ...(over.locked ?? [])],
    },
  };
}

/** The major version of React a package.json installs. */
function reactMajor(pkgJson: string): string {
  return /\d+/.exec(JSON.parse(pkgJson).dependencies?.react ?? "")?.[0] ?? "";
}

/** A package.json with `drop` removed and the given versions set, each list kept in order. */
function withDeps(
  pkgJson: string,
  change: { drop?: string[]; deps?: Record<string, string>; dev?: Record<string, string> },
): string {
  const pkg = JSON.parse(pkgJson);
  for (const name of change.drop ?? []) {
    delete pkg.dependencies?.[name];
    delete pkg.devDependencies?.[name];
  }
  const sorted = (o: Record<string, string>) =>
    Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  if (change.deps) pkg.dependencies = sorted({ ...pkg.dependencies, ...change.deps });
  if (change.dev) pkg.devDependencies = sorted({ ...pkg.devDependencies, ...change.dev });
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

/**
 * The Worker entry SST names in the wrangler config it writes (`main`, from each component's buildWrangler), by
 * template: a file in the site, or a package's entry. A local build writes the same config itself (check:build),
 * since SST passes it only during a deploy.
 */
export const WRANGLER_MAIN: Readonly<Record<string, string>> = {
  "react-router-cloudflare": "workers/app.ts",
  "tanstack-start-cloudflare": "@tanstack/react-start/server-entry",
};

/**
 * The wrangler config SST writes for a deploy of this template (a Worker entry, its default compatibility date and
 * nodejs_compat), for a local build to use in SST_WRANGLER_PATH; undefined for a template that is not a Worker.
 * `siteDir` is the site's absolute folder: a file entry is given whole, a package's entry as it is, as SST does.
 */
export function wranglerConfigFor(id: string, siteDir: string): object | undefined {
  const main = WRANGLER_MAIN[id];
  if (!main) return undefined;
  return {
    name: `check-${id}`,
    main: main.startsWith("@") ? main : `${siteDir.replace(/\/$/, "")}/${main}`,
    compatibility_date: "2025-05-05",
    compatibility_flags: ["nodejs_compat"],
  };
}

/**
 * Astro on Cloudflare Workers (SST's cloudflare.Astro). Astro 5, like the AWS starter, with the adapter line that
 * supports it (12.x); Astro 5 builds the Worker into dist/_worker.js, which SST deploys. The platform proxy is off:
 * it starts workerd, a native binary the in-browser preview cannot run, and the site needs no Cloudflare bindings
 * in development (it reaches its backend by URL).
 */
export const astroCloudflare: Template = onCloudflare(astro, {
  id: "astro-cloudflare",
  label: "Astro (Cloudflare)",
  files: {
    "package.json": withDeps(astro.files["package.json"]!, {
      drop: ["astro-sst"],
      deps: { "@astrojs/cloudflare": "^12.6.13" },
    }),
    "astro.config.mjs": `import cloudflare from "@astrojs/cloudflare";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  adapter: cloudflare({
    platformProxy: { enabled: false, configPath: process.env.SST_WRANGLER_PATH },
  }),
});
`,
  },
  summary: "It is deployed to Cloudflare Workers.",
});

/**
 * React Router on Cloudflare Workers (SST's cloudflare.ReactRouter), set up as SST and Cloudflare's own starter do:
 * the Cloudflare Vite plugin with SST's wrangler path, the Vite environment API, a Worker entry at workers/app.ts
 * (SST points its wrangler config there) and a streaming server entry. React 19, whose react-dom/server streams on
 * Workers and in Node alike. The plugin is added for builds only: in development it runs the app in workerd, which
 * the in-browser preview cannot run, so the preview uses React Router's own dev server.
 */
export const reactRouterCloudflare: Template = onCloudflare(reactRouter, {
  id: "react-router-cloudflare",
  label: "React Router (Cloudflare)",
  files: {
    "package.json": withDeps(reactRouter.files["package.json"]!, {
      deps: { react: "^19.2.1", "react-dom": "^19.2.1" },
      dev: {
        "@cloudflare/vite-plugin": "^1.52.1",
        "@types/react": "^19.2.7",
        "@types/react-dom": "^19.2.3",
      },
    }),
    "vite.config.ts": `import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

// The Cloudflare plugin builds the Worker. It is left out of the dev server, which then runs in Node: in development
// the plugin runs the app in workerd, and the site needs no Cloudflare bindings (it reaches its backend by URL).
// lucide-react is bundled up front: when Vite finds it later it re-bundles mid-session, and the page can end
// up with two copies of React ("Cannot read properties of null (reading 'useContext')").
export default defineConfig(({ command }) => ({
  plugins: [
    ...(command === "build"
      ? [cloudflare({ viteEnvironment: { name: "ssr" }, configPath: process.env.SST_WRANGLER_PATH })]
      : []),
    reactRouter(),
  ],
  optimizeDeps: { include: ["lucide-react"] },
}));
`,
    "react-router.config.ts": `import type { Config } from "@react-router/dev/config";

export default {
  appDirectory: "src",
  ssr: true,
  future: { v8_viteEnvironmentApi: true },
} satisfies Config;
`,
    "workers/app.ts": `import { createRequestHandler } from "react-router";

// The Worker that serves the site; SST's wrangler config names this file.
const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

export default {
  fetch(request: Request): Promise<Response> {
    return requestHandler(request);
  },
};
`,
    "src/entry.server.tsx": `import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import type { EntryContext } from "react-router";
import { ServerRouter } from "react-router";

// Streams the page with web streams, which Workers have (the default entry uses Node streams).
export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
) {
  let shellRendered = false;
  const body = await renderToReadableStream(
    <ServerRouter context={routerContext} url={request.url} />,
    {
      onError(error: unknown) {
        responseStatusCode = 500;
        if (shellRendered) console.error(error);
      },
    },
  );
  shellRendered = true;
  const userAgent = request.headers.get("user-agent");
  if ((userAgent && isbot(userAgent)) || routerContext.isSpaMode) await body.allReady;
  responseHeaders.set("Content-Type", "text/html");
  return new Response(body, { headers: responseHeaders, status: responseStatusCode });
}
`,
  },
  summary: "It is deployed to Cloudflare Workers.",
  locked: ["src/entry.server.tsx"],
});

/**
 * TanStack Start on Cloudflare Workers (SST's cloudflare.TanStackStart), set up as SST documents: the Cloudflare
 * Vite plugin with SST's wrangler path instead of Nitro, and Start's own server entry as the Worker (SST's wrangler
 * config names it). The plugin is added for builds only, as in the React Router one: in development it runs the app
 * in workerd, which the in-browser preview cannot run, and Start's dev server needs neither it nor Nitro.
 */
export const tanstackStartCloudflare: Template = onCloudflare(tanstackStart, {
  id: "tanstack-start-cloudflare",
  label: "TanStack Start (Cloudflare)",
  files: {
    "package.json": withDeps(tanstackStart.files["package.json"]!, {
      drop: ["nitro"],
      dev: { "@cloudflare/vite-plugin": "^1.52.1" },
    }),
    "vite.config.ts": `import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Cloudflare plugin builds the Worker. It is left out of the dev server, which then runs in Node: in development
// the plugin runs the app in workerd, and the site needs no Cloudflare bindings (it reaches its backend by URL).
// lucide-react is bundled up front: when Vite finds it later it re-bundles mid-session, and the page can end
// up with two copies of React ("Cannot read properties of null (reading 'useContext')").
export default defineConfig(({ command }) => ({
  plugins: [
    ...(command === "build"
      ? [cloudflare({ viteEnvironment: { name: "ssr" }, configPath: process.env.SST_WRANGLER_PATH })]
      : []),
    tanstackStart({ srcDirectory: "src" }),
    viteReact(),
  ],
  optimizeDeps: { include: ["lucide-react"] },
}));
`,
  },
  summary: "It is deployed to Cloudflare Workers.",
});
