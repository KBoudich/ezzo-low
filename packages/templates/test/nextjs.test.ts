import { describe, expect, test } from "bun:test";
import { apiClientSource, authClientSource, fontPackagesIn, nextjs, templateFor } from "../src";
import { reactKit } from "../src/react-kit";

describe("nextjs template", () => {
  test("is the starter for SST's Nextjs component", () => {
    expect(templateFor("aws.Nextjs")).toBe(nextjs);
  });

  test("every file it points the model at exists", () => {
    // The contract and the sign-in module are generated when the site is connected to a backend.
    const generated = [nextjs.ai.contract, nextjs.ai.auth];
    for (const path of nextjs.ai.context)
      if (!generated.includes(path)) expect(nextjs.files[path]).toBeDefined();
    expect(nextjs.files[nextjs.kit.theme]).toBeDefined();
    expect(nextjs.files[nextjs.kit.entry.file]).toBeDefined();
    // The last context file is the starter page: it is how a blank site is recognised.
    expect(nextjs.ai.context.at(-1)).toBe("src/app/page.tsx");
  });

  test("the layout loads the theme and starts with the font imports, so a look change finds them", () => {
    const layout = nextjs.files["src/app/layout.tsx"]!;
    expect(layout).toContain(nextjs.kit.entry.line);
    expect(layout.startsWith('import "@fontsource')).toBe(true);
    const deps = JSON.parse(nextjs.files["package.json"]!).dependencies;
    for (const pkg of fontPackagesIn(layout)) expect(deps[pkg]).toBeDefined();
  });

  test("the pages live under src/app, so the kit paths and the managed-site marker carry over", () => {
    expect(
      Object.keys(nextjs.files).filter((p) => p.startsWith("src/components/ui/")).length,
    ).toBeGreaterThan(0);
    expect(Object.keys(nextjs.files)).not.toContain("src/App.tsx");
    expect(nextjs.ai.writable).toContain("src/");
  });

  test("the generated files are locked and sit inside what the model may otherwise write", () => {
    for (const path of [nextjs.ai.apiClient, nextjs.ai.contract, nextjs.ai.auth]) {
      expect(nextjs.ai.locked).toContain(path);
      expect(nextjs.ai.writable.some((w) => path.startsWith(w))).toBe(true);
    }
  });

  test('the kit holds no state, so server pages can use it; the rules say where "use client" goes', () => {
    for (const text of Object.values(reactKit))
      expect(text).not.toMatch(/\buse(State|Effect|Ref|Context)\b/);
    const rules = nextjs.ai.rules.join("\n");
    expect(rules).toContain('"use client"');
    expect(rules).toContain("src/auth.ts into a server component");
  });

  test("the generated client reads the API address the way Next replaces it", () => {
    // Next replaces only a literal process.env.NEXT_PUBLIC_NAME; import.meta.env does not exist there.
    const next = apiClientSource(["GET /orders"], "NEXT_PUBLIC_API_URL");
    expect(next).toContain("process.env.NEXT_PUBLIC_API_URL");
    expect(next).not.toContain("import.meta.env");
    expect(authClientSource("NEXT_PUBLIC_AUTH_URL", "./api")).toContain(
      "process.env.NEXT_PUBLIC_AUTH_URL",
    );
    // Vite and Astro keep reading it from import.meta.env.
    expect(apiClientSource(["GET /orders"], "VITE_API_URL")).toContain(
      "import.meta.env.VITE_API_URL",
    );
    expect(nextjs.files["src/api.ts"]).toContain("process.env.NEXT_PUBLIC_API_URL");
  });

  test("its site component takes the folder as its path and builds with the project script", () => {
    expect(nextjs.nodeProps("web")).toEqual({ path: "web" });
    expect(JSON.parse(nextjs.files["package.json"]!).scripts.build).toBe("next build");
  });
});
