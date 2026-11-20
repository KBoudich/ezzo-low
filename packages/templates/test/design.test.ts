import { describe, expect, test } from "bun:test";
import {
  applyLook,
  astro,
  fontLinkIn,
  kitUpgrade,
  LOOKS,
  lookOf,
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
    for (const t of [reactVite, astro]) {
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
      '---\nimport "../styles/theme.css";\nimport "../styles/kit.css";\nimport "../styles/global.css";',
    );
    expect(add["src/styles/global.css"]).toBeUndefined();
  });

  test("the React kit's components all come from one index the guide names", () => {
    const index = reactVite.files["src/components/ui/index.ts"]!;
    for (const name of ["Page", "Card", "Button", "Field", "Table", "Badge", "Alert", "EmptyState"])
      expect(index).toContain(name);
  });

  test("switching the look rewrites the theme and the font link, and nothing else", () => {
    const changed = applyLook(reactVite.kit, reactVite.files, "editorial");
    expect(Object.keys(changed).sort()).toEqual(["index.html", "src/theme.css"]);
    expect(lookOf(changed["src/theme.css"])).toBe("editorial");
    expect(changed["index.html"]).toContain("Newsreader");
    expect(changed["index.html"]!.match(/data-theme-font/g)).toHaveLength(1);
    expect(fontLinkIn(changed["index.html"])).toContain("Newsreader");
  });

  test("an older Astro layout also gets the font link for its look", () => {
    const old = {
      "src/layouts/Layout.astro":
        '---\nimport "../styles/global.css";\n---\n<html><head><title>x</title></head><body><slot /></body></html>\n',
    };
    const add = kitUpgrade(astro.kit, old, "fresh");
    expect(add["src/layouts/Layout.astro"]).toContain("Figtree");
    expect(add["src/layouts/Layout.astro"]).toContain('import "../styles/kit.css"');
  });
});
