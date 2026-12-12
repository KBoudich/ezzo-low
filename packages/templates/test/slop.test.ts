import { describe, expect, test } from "bun:test";
import { astro, nextjs, reactRouter, reactVite, slopCounts, slopFindings } from "../src";

const PLANTED = `export function App() {
  return (
    <section className="text-center">
      <p className="text-xs uppercase tracking-widest">New</p>
      <h1 className="bg-gradient-to-r from-indigo-500 to-purple-500 bg-clip-text text-transparent">
        Supercharge your workflow
      </h1>
      <div className="rounded-2xl backdrop-blur-md bg-white/10">✨ Fast</div>
      <div className="text-gray-500">🚀 Trusted by 10,000+ happy customers</div>
      <a href="/start">Get started →</a>
      <Card>One</Card><Card>Two</Card><Card>Three</Card>
      <p>Visit us at 12 Mill Street or call (555) 123-4567 — any day.</p>
      <style>{".x { font-family: Inter, sans-serif; background: linear-gradient(90deg, #8b5cf6, #fff); }"}</style>
    </section>
  );
}
`;

describe("the static slop checks", () => {
  test("a page with the known tells trips every check", () => {
    const counts = slopCounts(slopFindings({ "src/App.tsx": PLANTED }));
    expect(Object.keys(counts).sort()).toEqual([
      "arrow-on-links",
      "caps-eyebrow",
      "card-sections",
      "em-dash",
      "emoji-icon",
      "glass",
      "gradient-text",
      "hard-coded-colour",
      "hero-eyebrow",
      "hype-copy",
      "invented-detail",
      "invented-stat",
      "overused-font",
      "violet-gradient",
    ]);
    expect(counts["violet-gradient"]).toBe(3); // from-indigo, to-purple, and the hex gradient
    expect(counts["emoji-icon"]).toBe(2);
    expect(counts["invented-detail"]).toBe(2); // the street and the phone number
  });

  test("a label straight above the h1 is an eyebrow in any case; a heading on its own is not", () => {
    const eyebrow = (t: string) =>
      slopCounts(slopFindings({ "src/A.tsx": t }))["hero-eyebrow"] ?? 0;
    expect(
      eyebrow(
        '<p className="text-sm text-[var(--accent)]">Neighbourhood bakery</p>\n<h1>Bread</h1>',
      ),
    ).toBe(1);
    expect(
      eyebrow(
        '<Badge tone="accent">\n<Link2 aria-hidden />\nFor developers\n</Badge>\n<h1>Links</h1>',
      ),
    ).toBe(1);
    expect(eyebrow("<header><h1>Bread</h1><p>Baked daily.</p></header>")).toBe(0);
  });

  test("copy written to the owner is a note; a short placeholder or ordinary copy is not", () => {
    const notes = (t: string) => slopCounts(slopFindings({ "src/A.tsx": t }))["owner-note"] ?? 0;
    expect(notes("<p>This list is a starting point. Edit it to match what you bake.</p>")).toBe(2);
    expect(notes("<p>Replace these times with your real hours.</p>")).toBe(2);
    expect(notes("<p>[One or two sentences about the bakery and how it started.]</p>")).toBe(1);
    expect(notes("<p>[Your address]</p><p>[Opening hours]</p>")).toBe(0);
    expect(notes("<p>Help with the accounts, from home, on your own hours.</p>")).toBe(0);
  });

  test("an em dash in a comment is not copy", () => {
    expect(
      slopFindings({ "src/A.tsx": "// one — two\n/* three — four */\n<p>Plain.</p>" }),
    ).toEqual([]);
    expect(slopFindings({ "src/A.tsx": '<Td>{row.total ?? "—"}</Td>\n<td>—</td>' })).toEqual([]);
  });

  test("cards for a list are fine; a page made of cards is not", () => {
    const list = "{links.map((l) => <Card key={l.code}>{l.url}</Card>)}\n<Card>Add a link</Card>";
    expect(slopFindings({ "src/A.tsx": list })).toEqual([]);
  });

  test("the starters, as shipped, have none", () => {
    for (const t of [reactVite, astro, reactRouter, nextjs])
      expect([t.id, slopFindings(t.files)]).toEqual([t.id, []]);
  });

  test("a table header in capitals is not an eyebrow, and the theme may hold colours", () => {
    const files = {
      "src/T.tsx": '<th className="uppercase tracking-wide">Code</th>',
      "src/theme.css": ":root { --accent: #0f766e; }",
    };
    expect(slopFindings(files)).toEqual([]);
  });

  test("a site that animates must handle reduced motion somewhere", () => {
    const page = { "src/A.tsx": '<div className="animate-bounce" />' };
    expect(slopCounts(slopFindings(page))["no-reduced-motion"]).toBe(1);
    const withTheme = { ...page, "src/theme.css": reactVite.files["src/theme.css"]! };
    expect(slopCounts(slopFindings(withTheme))["no-reduced-motion"]).toBeUndefined();
    // A spinner is feedback, not decoration.
    expect(slopFindings({ "src/S.tsx": '<Loader2 className="animate-spin" />' })).toEqual([]);
  });

  test("only the paths asked for are checked", () => {
    const files = { "src/A.tsx": PLANTED, "src/B.tsx": "<p>Plain.</p>" };
    expect(slopFindings(files, ["src/B.tsx"])).toEqual([]);
  });
});
