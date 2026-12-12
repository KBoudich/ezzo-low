import { describe, expect, test } from "bun:test";
import {
  applyLook,
  astro,
  contrast,
  dealLooks,
  filesAt,
  fontPackagesIn,
  hasData,
  hasLayout,
  hasMotion,
  kitUpgrade,
  LOOKS,
  layoutUses,
  lookOf,
  MOTION_CSS,
  nextjs,
  OVERUSED_FONTS,
  reactRouter,
  reactVite,
  tellsOf,
  themeCss,
} from "../src";
import { REACT_KIT_GUIDE } from "../src/react-kit";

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
      '---\nimport "@fontsource-variable/onest"; // theme font\nimport "../styles/theme.css";\nimport "../styles/kit.css";\nimport "../styles/global.css";',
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
    expect(pkg.dependencies["@fontsource-variable/instrument-sans"]).toBe("5.3.0");
    expect(fontPackagesIn(reactVite.files["src/main.tsx"])).toEqual([
      "@fontsource-variable/instrument-sans",
    ]);
    expect(fontPackagesIn(astro.files["src/layouts/Layout.astro"])).toEqual([
      "@fontsource-variable/instrument-sans",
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
    expect(deps["@fontsource-variable/instrument-sans"]).toBeUndefined();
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

describe("the look library", () => {
  const hex = (look: (typeof LOOKS)[number], name: string) => look.vars[`--${name}`]!;

  test("there are enough looks to deal from, each with its own id and accent", () => {
    expect(LOOKS.length).toBeGreaterThanOrEqual(16);
    expect(new Set(LOOKS.map((l) => l.id)).size).toBe(LOOKS.length);
    expect(new Set(LOOKS.map((l) => hex(l, "accent"))).size).toBe(LOOKS.length);
  });

  test("no look sits on a published tell of AI-made pages", () => {
    for (const l of LOOKS)
      expect([l.id, ...tellsOf(hex(l, "bg"), hex(l, "accent"))]).toEqual([l.id]);
  });

  test("the tell check catches the looks it was written against", () => {
    // The old Studio (cream and burnt orange) and the old Midnight (near-black and indigo), and the Tailwind default.
    expect(tellsOf("#f6f4ef", "#c2410c")).toEqual([
      "terracotta or clay accent",
      "warm cream background",
    ]);
    expect(tellsOf("#0d1017", "#7c83ff")).toEqual([
      "indigo, violet or purple accent",
      "tinted near-black background",
    ]);
    expect(tellsOf("#ffffff", "#6366f1")).toEqual(["indigo, violet or purple accent"]);
    expect(tellsOf("#0b0b0b", "#c6ff3d")).toContain("acid green or vermilion on a dark background");
    expect(tellsOf("#16202a", "#22d3ee")).toEqual(["cyan on a dark background"]);
  });

  test("every look is readable: text, muted text, buttons and states pass WCAG contrast", () => {
    for (const l of LOOKS) {
      const on = (fg: string, bg: string, min: number) =>
        expect([l.id, fg, bg, contrast(hex(l, fg), hex(l, bg)) >= min]).toEqual([
          l.id,
          fg,
          bg,
          true,
        ]);
      on("ink", "bg", 7);
      on("ink", "surface", 7);
      on("muted", "bg", 4.5);
      on("muted", "surface", 4.5);
      on("accent-ink", "accent", 4.5);
      on("accent", "bg", 3);
      on("danger", "bg", 4.5);
      on("ok", "bg", 4.5);
    }
  });

  test("no look uses a face so common it reads as a default", () => {
    for (const l of LOOKS)
      for (const f of l.fonts) expect([l.id, OVERUSED_FONTS.test(f.family)]).toEqual([l.id, false]);
  });

  test("looks are dealt by subject: the same subject the same looks, different subjects different ones", () => {
    const ids = (s: string) => dealLooks(s).map((l) => l.id);
    expect(ids("crumb-bakery Web")).toHaveLength(3);
    expect(new Set(ids("crumb-bakery Web")).size).toBe(3);
    expect(ids("crumb-bakery Web")).toEqual(ids("crumb-bakery Web"));
    expect(ids("crumb-bakery Web")[0]).toBe("crumb");
    expect(ids("url-shortening Web")).toContain("signal");
    expect(ids("open-shelf charity Site")).toContain("grove");
    expect(ids("tinder Web")).toContain("kin");
    // Subjects no tag matches still get different looks, so there is no default everyone lands on.
    const firsts = new Set(
      ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"].map((s) => ids(s)[0]),
    );
    expect(firsts.size).toBeGreaterThan(2);
  });

  test("a new site is seeded in the look it is given, fonts and packages included", () => {
    const files = filesAt(reactVite, "packages/web", "crumb");
    expect(lookOf(files["packages/web/src/theme.css"])).toBe("crumb");
    expect(fontPackagesIn(files["packages/web/src/main.tsx"])).toEqual([
      "@fontsource-variable/bricolage-grotesque",
      "@fontsource-variable/karla",
    ]);
    expect(
      JSON.parse(files["packages/web/package.json"]!).dependencies["@fontsource-variable/karla"],
    ).toBe("5.3.0");
  });
});

describe("motion", () => {
  test("every theme carries the motion values and the reduced-motion block", () => {
    for (const l of LOOKS) {
      const css = themeCss(l.id);
      for (const v of ["--dur-fast", "--dur-ui", "--dur-enter", "--ease-out", "--ease-in"])
        expect(css).toContain(`${v}:`);
      expect(css).toContain("@media (prefers-reduced-motion: reduce)");
      // Not `animation: none` (no animationend) and a scroll-driven animation must stop following the scroll.
      expect(css).not.toMatch(/animation:\s*none/);
      expect(css).toContain("animation-timeline: auto !important");
      expect(css).toContain("::view-transition-group(*)");
      expect(css).not.toMatch(/bounce|cubic-bezier\([^)]*-\d/);
    }
  });

  test("feedback that has to move opts out: the kit's spinner", () => {
    expect(reactVite.files["src/components/ui/feedback.tsx"]).toContain('data-motion="essential"');
    expect(themeCss("studio")).toContain(':not([data-motion="essential"])');
  });
});

describe("the layout pieces", () => {
  const all = [reactVite, reactRouter, nextjs, astro];

  test("every starter has them, and the model is told how to use them", () => {
    for (const t of all) {
      expect(hasLayout(t.kit, t.files)).toBe(true);
      expect(t.kit.layout.guide).toContain("only for repeated items");
      expect(t.kit.guide).toContain("Never invent addresses");
      expect(t.kit.guide).toContain("no small label");
      expect(t.kit.guide).toContain("Never a note to the owner");
    }
    expect(reactVite.files["src/components/ui/index.ts"]).toContain('from "./layout"');
  });

  test("the React Router and Next.js guides still say where their pages are", () => {
    for (const t of [reactRouter, nextjs]) expect(t.kit.guide).not.toBe(REACT_KIT_GUIDE);
  });

  test("an older React site lacks them until the kit is updated, which adds the file", () => {
    const old = { ...reactVite.files };
    delete old["src/components/ui/layout.tsx"];
    expect(hasLayout(reactVite.kit, old)).toBe(false);
    const up = kitUpgrade(reactVite.kit, old);
    expect(Object.keys(up)).toContain("src/components/ui/layout.tsx");
    expect(hasLayout(reactVite.kit, { ...old, ...up })).toBe(true);
  });

  test("an older Astro site's kit.css is given the classes at its end, once", () => {
    const css = astro.files["src/styles/kit.css"]!;
    const before = css.slice(0, css.indexOf("/* Layout:")).trimEnd();
    const old = { ...astro.files, "src/styles/kit.css": before };
    expect(hasLayout(astro.kit, old)).toBe(false);
    const up = kitUpgrade(astro.kit, old);
    expect(up["src/styles/kit.css"]!.startsWith(before)).toBe(true);
    const after = { ...old, ...up };
    expect(hasLayout(astro.kit, after)).toBe(true);
    expect(kitUpgrade(astro.kit, after)["src/styles/kit.css"]).toBeUndefined();
  });

  test("pages that use them are counted; a page of cards is not", () => {
    const files = {
      "src/App.tsx":
        '<main><Section tone="muted"><Split media={<Media alt="Bread" />}>hi</Split></Section></main>',
      "src/pages/index.astro":
        '<section class="section"><div class="section-inner">hi</div></section>',
      "src/Cards.tsx": "<Card /><Card /><Card />",
      "src/theme.css": ".section {}",
    };
    expect(layoutUses(files)).toBe(2);
    expect(layoutUses(files, ["src/Cards.tsx"])).toBe(0);
  });
});

describe("the motion pieces", () => {
  test("every theme has them, before the reduced-motion reset, and their resting style is visible", () => {
    for (const l of LOOKS) {
      const css = themeCss(l.id);
      expect(css.indexOf("@keyframes reveal")).toBeGreaterThan(0);
      expect(css.indexOf("@keyframes reveal")).toBeLessThan(
        css.indexOf("prefers-reduced-motion: reduce"),
      );
    }
    // Only a "from": with no animation at all, the element rests at full opacity, in place.
    const frames = MOTION_CSS.slice(
      MOTION_CSS.indexOf("@keyframes reveal"),
      MOTION_CSS.indexOf(".reveal {"),
    );
    expect(frames).toContain("from");
    expect(frames).not.toContain("to {");
    const rules = MOTION_CSS.match(/^\s*\.reveal(-on-scroll)? \{[^}]*\}/gm) ?? [];
    expect(rules).toHaveLength(2);
    for (const r of rules) expect(r).not.toContain("opacity");
    // Scroll reveals only where view timelines exist; page transitions only for people who did not ask for less.
    expect(MOTION_CSS).toMatch(
      /@supports \(animation-timeline: view\(\)\)\s*\{\s*\.reveal-on-scroll/,
    );
    expect(MOTION_CSS).toMatch(/no-preference\)\s*\{\s*@view-transition/);
  });

  test("an older theme lacks them until the kit is updated, which appends them once", () => {
    for (const t of [reactVite, astro]) {
      const theme = t.files[t.kit.theme]!.replace(MOTION_CSS, "");
      const old = { ...t.files, [t.kit.theme]: theme };
      expect(hasMotion(t.kit, old)).toBe(false);
      const after = { ...old, ...kitUpgrade(t.kit, old) };
      expect(hasMotion(t.kit, after)).toBe(true);
      expect(kitUpgrade(t.kit, after)[t.kit.theme]).toBeUndefined();
      expect(t.kit.motion.guide).toContain("at most two");
    }
  });
});

describe("the data pieces", () => {
  test("every starter has them, with the real-data rule", () => {
    for (const t of [reactVite, reactRouter, nextjs, astro]) {
      expect(hasData(t.kit, t.files)).toBe(true);
      expect(t.kit.data.guide).toContain("Never type in a figure");
    }
  });

  test("an older site gets them from the kit update: the React file, or the Astro classes appended", () => {
    const react = { ...reactVite.files };
    delete react["src/components/ui/data.tsx"];
    expect(hasData(reactVite.kit, react)).toBe(false);
    expect(hasData(reactVite.kit, { ...react, ...kitUpgrade(reactVite.kit, react) })).toBe(true);
    const css = astro.files["src/styles/kit.css"]!;
    const old = {
      ...astro.files,
      "src/styles/kit.css": css.slice(0, css.indexOf("/* Data:")).trimEnd(),
    };
    expect(hasData(astro.kit, old)).toBe(false);
    expect(hasData(astro.kit, { ...old, ...kitUpgrade(astro.kit, old) })).toBe(true);
  });
});
