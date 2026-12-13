import { describe, expect, test } from "bun:test";
import { frontends } from "@ezzo-low/catalog";
import {
  astro,
  astroCloudflare,
  reactRouter,
  reactRouterCloudflare,
  SST_WRANGLER_CHECK,
  tanstackStart,
  tanstackStartCloudflare,
  templateFor,
  WORKERS_RULE,
  WRANGLER_MAIN,
  wranglerConfigFor,
} from "../src";

/** Kind, starter, its AWS base, the config SST checks, the base files it changes, the files it locks on top. */
const cloudflareStarters = [
  ["cloudflare.Astro", astroCloudflare, astro, "astro.config.mjs", ["package.json"], []],
  [
    "cloudflare.ReactRouter",
    reactRouterCloudflare,
    reactRouter,
    "vite.config.ts",
    ["package.json", "react-router.config.ts"],
    ["src/entry.server.tsx"],
  ],
  [
    "cloudflare.TanStackStart",
    tanstackStartCloudflare,
    tanstackStart,
    "vite.config.ts",
    ["package.json"],
    [],
  ],
] as const;

describe("Cloudflare starters", () => {
  for (const [kind, t, base, config, changed, locked] of cloudflareStarters) {
    describe(t.id, () => {
      test(`is the starter of ${kind}`, () => {
        expect(frontends[kind]?.template).toBe(t.id);
        expect(templateFor(kind)).toBe(t);
      });

      test("passes SST's own config check and has no wrangler file", () => {
        // SST refuses a deploy otherwise (cloudflare/helpers/validation.ts).
        expect(t.files[config]).toMatch(SST_WRANGLER_CHECK);
        expect(
          Object.keys(t.files).filter((p) => /(^|\/)wrangler\.(toml|json|jsonc)$/.test(p)),
        ).toEqual([]);
      });

      test("keeps the base's pages, kit, locks and env, and tells the model it runs on Workers", () => {
        const sameFile = (p: string) => t.files[p] === base.files[p];
        expect(
          Object.keys(base.files)
            .filter((p) => !sameFile(p))
            .sort(),
        ).toEqual([...changed, config].sort());
        expect(t.kit).toEqual(base.kit);
        expect(t.ai.locked).toEqual([...base.ai.locked, ...locked]);
        expect(t.ai.writable).toEqual(base.ai.writable);
        expect(t.ai.rules).toEqual([...base.ai.rules, WORKERS_RULE]);
        expect(t.ai.summary).toContain("Cloudflare");
      });
    });
  }

  test("the Astro one swaps astro-sst for the Cloudflare adapter and keeps the platform proxy off", () => {
    const pkg = JSON.parse(astroCloudflare.files["package.json"]!);
    expect(pkg.dependencies["astro-sst"]).toBeUndefined();
    expect(pkg.dependencies["@astrojs/cloudflare"]).toMatch(/^\^12\./);
    expect(pkg.dependencies.astro).toBe(
      JSON.parse(astro.files["package.json"]!).dependencies.astro,
    );
    // The proxy starts workerd, which the in-browser preview cannot run.
    expect(astroCloudflare.files["astro.config.mjs"]).toContain("enabled: false");
  });

  test("the React Router one is set up as SST documents, with the plugin left out of the dev server", () => {
    const vite = reactRouterCloudflare.files["vite.config.ts"]!;
    expect(vite).toContain('viteEnvironment: { name: "ssr" }');
    expect(vite).toContain('command === "build"');
    expect(reactRouterCloudflare.files["react-router.config.ts"]).toContain(
      "v8_viteEnvironmentApi: true",
    );
    // SST's wrangler config points at this Worker entry (cloudflare/react-router.ts, buildWrangler).
    expect(WRANGLER_MAIN[reactRouterCloudflare.id]).toBe("workers/app.ts");
    expect(reactRouterCloudflare.files["workers/app.ts"]).toContain(
      "virtual:react-router/server-build",
    );
    expect(reactRouterCloudflare.files["src/entry.server.tsx"]).toContain("renderToReadableStream");
    const pkg = JSON.parse(reactRouterCloudflare.files["package.json"]!);
    expect(pkg.dependencies.react).toMatch(/^\^19\./);
    expect(pkg.devDependencies["@cloudflare/vite-plugin"]).toBeDefined();
  });

  test("the TanStack Start one builds with the Cloudflare plugin instead of Nitro, in builds only", () => {
    const vite = tanstackStartCloudflare.files["vite.config.ts"]!;
    expect(vite).toContain('viteEnvironment: { name: "ssr" }');
    expect(vite).toContain('command === "build"');
    expect(vite).not.toContain("nitro");
    const pkg = JSON.parse(tanstackStartCloudflare.files["package.json"]!);
    expect(pkg.devDependencies.nitro).toBeUndefined();
    expect(pkg.devDependencies["@cloudflare/vite-plugin"]).toBeDefined();
    // SST's wrangler config names Start's own server entry (cloudflare/tan-stack-start.ts, buildWrangler).
    expect(WRANGLER_MAIN[tanstackStartCloudflare.id]).toBe("@tanstack/react-start/server-entry");
  });

  test("a variant's summary names the React its package.json installs", () => {
    for (const t of [astroCloudflare, reactRouterCloudflare, tanstackStartCloudflare]) {
      const react = JSON.parse(t.files["package.json"]!).dependencies?.react;
      if (!react) continue;
      const major = /\d+/.exec(react)![0];
      for (const named of t.ai.summary.match(/React \d+/g) ?? [])
        expect(named).toBe(`React ${major}`);
    }
    expect(reactRouterCloudflare.ai.summary).toContain("React 19");
  });

  test("the wrangler stand-in names the Worker entry SST uses", () => {
    expect(wranglerConfigFor("react-router-cloudflare", "/site/")).toMatchObject({
      main: "/site/workers/app.ts",
      compatibility_flags: ["nodejs_compat"],
    });
    expect(wranglerConfigFor("tanstack-start-cloudflare", "/site")).toMatchObject({
      main: "@tanstack/react-start/server-entry",
    });
    expect(wranglerConfigFor("astro-cloudflare", "/site")).toBeUndefined();
  });
});
