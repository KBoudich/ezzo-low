import { describe, expect, test } from "bun:test";
import { fontPackagesIn, reactRouter, templateFor } from "../src";

describe("react-router template", () => {
  test("is the starter for SST's React component; Cloudflare's has its own variant", () => {
    expect(templateFor("aws.React")).toBe(reactRouter);
    expect(templateFor("cloudflare.ReactRouter")?.id).toBe("react-router-cloudflare");
  });

  test("every file it points the model at exists", () => {
    // The contract and the sign-in module are generated when the site is connected to a backend.
    const generated = [reactRouter.ai.contract, reactRouter.ai.auth];
    for (const path of reactRouter.ai.context)
      if (!generated.includes(path)) expect(reactRouter.files[path]).toBeDefined();
    expect(reactRouter.files[reactRouter.kit.theme]).toBeDefined();
    expect(reactRouter.files[reactRouter.kit.entry.file]).toBeDefined();
  });

  test("the entry loads the theme and starts with the font imports, so a look change finds them", () => {
    const root = reactRouter.files["src/root.tsx"]!;
    expect(root).toContain(reactRouter.kit.entry.line);
    expect(root.startsWith('import "@fontsource')).toBe(true);
    expect(fontPackagesIn(root).length).toBeGreaterThan(0);
    const deps = JSON.parse(reactRouter.files["package.json"]!).dependencies;
    for (const pkg of fontPackagesIn(root)) expect(deps[pkg]).toBeDefined();
  });

  test("pages register themselves from src/routes, and the routes file is locked", () => {
    expect(reactRouter.files["src/routes.ts"]).toContain("flatRoutes()");
    expect(reactRouter.files["react-router.config.ts"]).toContain('appDirectory: "src"');
    expect(reactRouter.ai.locked).toContain("src/routes.ts");
    // The last context file is the starter page: it is how a blank site is recognised.
    expect(reactRouter.ai.context.at(-1)).toBe("src/routes/_index.tsx");
  });

  test("the generated files are locked and sit inside what the model may otherwise write", () => {
    for (const path of [reactRouter.ai.apiClient, reactRouter.ai.contract, reactRouter.ai.auth]) {
      expect(reactRouter.ai.locked).toContain(path);
      expect(reactRouter.ai.writable.some((w) => path.startsWith(w))).toBe(true);
    }
  });

  test("route types work in both import forms: no verbatimModuleSyntax, generated types in reach", () => {
    // `import { type Route } from "./+types/x"` is kept as a runtime import under verbatimModuleSyntax,
    // and the build then fails on a module that only exists as types.
    const tsconfig = JSON.parse(reactRouter.files["tsconfig.json"]!);
    expect(tsconfig.compilerOptions.verbatimModuleSyntax).toBeUndefined();
    expect(tsconfig.compilerOptions.rootDirs).toContain("./.react-router/types");
    expect(tsconfig.include).toContain(".react-router/types/**/*");
  });

  test("its site component takes the folder as its path and builds with the project script", () => {
    expect(reactRouter.nodeProps("web")).toEqual({ path: "web" });
    expect(JSON.parse(reactRouter.files["package.json"]!).scripts.build).toBe("react-router build");
  });
});
