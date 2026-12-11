import { describe, expect, test } from "bun:test";
import {
  applyLook,
  astro,
  fontPackagesIn,
  kitUpgrade,
  LOOKS,
  lookOf,
  nextjs,
  reactRouter,
  reactVite,
  themeCss,
} from "../src";

describe("the design brief and kit", () => {
  test("every look defines the same variables, and the theme file names its look", () => {
    const names = Object.keys(LOOKS[0]!.vars).sort();
    for (const look of LOOKS) {
      expect(Object.keys(look.vars).sort()).toEqual(names);
      expect(lookOf(themeCss(look.id))).toBe(look.id);
    }
  });

  test("new sites ship with the theme, the kit and the line that loads them", () => {
    for (const t of [reactVite, astro, reactRouter, nextjs]) {
      expect(t.files[t.kit.theme]).toContain("--accent");
      for (const path of Object.keys(t.kit.files)) expect(t.files[path]).toBe(t.kit.files[path]);
      expect(t.files[t.kit.entry.file]).toContain(t.kit.entry.line.split("\n")[0]!);
      expect(kitUpgrade(t.kit, t.files)).toEqual({});
    }
  });

  test("an older Astro site gets the missing files and its layout gains the imports, after the fence", () => {
    const old = {
      "src/layouts/Layout.astro":
        '---\nimport "../styles/global.css";\n---\n<html><slot /></html>\n',
      "src/styles/global.css": "main { max-width: 40rem; }\n",
    };
    const add = kitUpgrade(astro.kit, old, "midnight");
    expect(Object.keys(add).sort()).toEqual([
      "src/layouts/Layout.astro",
      "src/styles/kit.css",
      "src/styles/theme.css",
    ]);
    expect(lookOf(add["src/styles/theme.css"])).toBe("midnight");
    expect(add["src/layouts/Layout.astro"]).toStartWith(
      '---\nimport "@fontsource-variable/sora"; // theme font\nimport "../styles/theme.css";\nimport "../styles/kit.css";\nimport "../styles/global.css";',
    );
    expect(add["src/styles/global.css"]).toBeUndefined();
  });

  test("the React kit's components all come from one index the guide names", () => {
    const index = reactVite.files["src/components/ui/index.ts"]!;
    for (const name of ["Page", "Card", "Button", "Field", "Table", "Badge", "Alert", "EmptyState"])
      expect(index).toContain(name);
  });

  test("no look loads anything from a third-party server: fonts are packages the site bundles", () => {
    for (const t of [reactVite, astro, reactRouter, nextjs])
      for (const text of Object.values(t.files)) expect(text).not.toContain("fonts.googleapis.com");
    const pkg = JSON.parse(reactVite.files["package.json"]!);
    expect(pkg.dependencies["@fontsource-variable/inter-tight"]).toBe("5.3.0");
    expect(fontPackagesIn(reactVite.files["src/main.tsx"])).toEqual([
      "@fontsource-variable/inter-tight",
    ]);
    expect(fontPackagesIn(astro.files["src/layouts/Layout.astro"])).toEqual([
      "@fontsource-variable/inter-tight",
    ]);
  });

  test("switching the look swaps the theme, the font imports and the font packages", () => {
    const changed = applyLook(reactVite.kit, reactVite.files, "editorial");
    expect(Object.keys(changed).sort()).toEqual(["package.json", "src/main.tsx", "src/theme.css"]);
    expect(lookOf(changed["src/theme.css"])).toBe("editorial");
    expect(fontPackagesIn(changed["src/main.tsx"])).toEqual([
      "@fontsource-variable/newsreader",
      "@fontsource-variable/public-sans",
    ]);
    const deps = JSON.parse(changed["package.json"]!).dependencies;
    expect(deps["@fontsource-variable/inter-tight"]).toBeUndefined();
    expect(deps["@fontsource-variable/newsreader"]).toBe("5.3.0");
    expect(deps.react).toBe("^18.3.1");
    // Switching back restores the original files exactly.
    const back = applyLook(reactVite.kit, { ...reactVite.files, ...changed }, "studio");
    expect(back["src/main.tsx"]).toBe(reactVite.files["src/main.tsx"]);
    expect(back["package.json"]).toBe(reactVite.files["package.json"]);
  });

  test("a site that got a Google Fonts link from an earlier version loses it on the next change", () => {
    const layout = astro.files["src/layouts/Layout.astro"]!.replace(
      "</head>",
      '  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X" data-theme-font />\n  </head>',
    );
    const changed = applyLook(
      astro.kit,
      { ...astro.files, "src/layouts/Layout.astro": layout },
      "fresh",
    );
    expect(changed["src/layouts/Layout.astro"]).not.toContain("googleapis");
    expect(fontPackagesIn(changed["src/layouts/Layout.astro"])).toEqual([
      "@fontsource-variable/figtree",
    ]);
  });

  test("an older Astro layout gets the look's font imports and package with the kit", () => {
    const old = {
      "package.json": '{"dependencies":{"astro":"^5.18.2"}}',
      "src/layouts/Layout.astro":
        '---\nimport "../styles/global.css";\n---\n<html><head><title>x</title></head><body><slot /></body></html>\n',
    };
    const add = kitUpgrade(astro.kit, old, "fresh");
    expect(add["src/layouts/Layout.astro"]).toStartWith(
      '---\nimport "@fontsource-variable/figtree"; // theme font\nimport "../styles/theme.css";',
    );
    expect(JSON.parse(add["package.json"]!).dependencies["@fontsource-variable/figtree"]).toBe(
      "5.3.0",
    );
  });
});
