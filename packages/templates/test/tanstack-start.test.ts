import { describe, expect, test } from "bun:test";
import { fontPackagesIn, tanstackStart, templateFor } from "../src";

describe("tanstack-start template", () => {
  test("is the starter for SST's TanStackStart component", () => {
    expect(templateFor("aws.TanStackStart")).toBe(tanstackStart);
  });

  test("every file it points the model at exists", () => {
    const generated = [tanstackStart.ai.contract, tanstackStart.ai.auth];
    for (const path of tanstackStart.ai.context)
      if (!generated.includes(path)) expect(tanstackStart.files[path]).toBeDefined();
    expect(tanstackStart.files[tanstackStart.kit.theme]).toBeDefined();
    expect(tanstackStart.files[tanstackStart.kit.entry.file]).toBeDefined();
    // The last context file is the starter page: it is how a blank site is recognised.
    expect(tanstackStart.ai.context.at(-1)).toBe("src/routes/index.tsx");
  });

  test("builds with Nitro's aws-lambda preset, the only one SST's component deploys", () => {
    const vite = tanstackStart.files["vite.config.ts"]!;
    expect(vite).toContain('nitro: { preset: "aws-lambda" }');
    expect(vite).toContain('tanstackStart({ srcDirectory: "src" })');
    const pkg = JSON.parse(tanstackStart.files["package.json"]!);
    expect(pkg.scripts.build).toBe("vite build");
    // Start's peer range is Vite 8; Nitro 3 is a release candidate, so it is pinned exactly.
    expect(pkg.devDependencies.vite).toMatch(/^\^8\./);
    expect(pkg.devDependencies.nitro).toMatch(/^\d/);
  });

  test("the root route loads the theme and starts with the font imports, so a look change finds them", () => {
    const root = tanstackStart.files["src/routes/__root.tsx"]!;
    expect(root).toContain(tanstackStart.kit.entry.line);
    expect(root.startsWith('import "@fontsource')).toBe(true);
    const deps = JSON.parse(tanstackStart.files["package.json"]!).dependencies;
    for (const pkg of fontPackagesIn(root)) expect(deps[pkg]).toBeDefined();
  });

  test("the route tree and the router are locked with the generated files; the starter page is a file route", () => {
    for (const path of [
      tanstackStart.ai.apiClient,
      tanstackStart.ai.contract,
      tanstackStart.ai.auth,
      "src/routeTree.gen.ts",
      "src/router.tsx",
    ]) {
      expect(tanstackStart.ai.locked).toContain(path);
      expect(tanstackStart.ai.writable.some((w) => path.startsWith(w))).toBe(true);
    }
    // The plugin writes the route tree when the dev server or the build starts; the starter does not ship one.
    expect(tanstackStart.files["src/routeTree.gen.ts"]).toBeUndefined();
    expect(tanstackStart.files["src/routes/index.tsx"]).toContain('createFileRoute("/")');
    expect(tanstackStart.ai.rules.join("\n")).toContain("createFileRoute");
  });

  test("its site component takes the folder as its path", () => {
    expect(tanstackStart.nodeProps("web")).toEqual({ path: "web" });
  });
});
