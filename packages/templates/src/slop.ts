/**
 * Static checks for the tells of AI-made pages that a reader of the source can see, without a browser or a model.
 * They complement impeccable's detector (run by the eval), which misses some of them: emoji used as icons, glass
 * cards, hype copy, invented numbers. Used by `frontend-eval` to count, later by the server after an Accept.
 * See docs/web-templates-anti-slop.md (D0, D4).
 */
import { hasLayout, OVERUSED_FONTS, oklch } from "./design";

export type SlopFinding = { rule: string; file: string; count: number };

/** Markup and style files a page is made of. */
const PAGE_FILE = /\.(tsx|jsx|astro|html|css|vue|svelte)$/;

/** Hex colours in the indigo, violet or purple region (the same region the looks must stay out of). */
const isViolet = (hex: string) => {
  const full =
    hex.length === 4
      ? `#${hex
          .slice(1)
          .split("")
          .map((c) => c + c)
          .join("")}`
      : hex.slice(0, 7);
  const { c, h } = oklch(full);
  return c >= 0.1 && h >= 268 && h <= 325;
};

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

/** Each rule: how many times it occurs in one file. */
const RULES: Record<string, (text: string, path: string) => number> = {
  "gradient-text": (t) => count(t, /\bbg-clip-text\b|background-clip:\s*text/g),
  "violet-gradient": (t) =>
    count(t, /\b(from|via|to)-(indigo|violet|purple|fuchsia)-\d{2,3}\b/g) +
    [...t.matchAll(/(?:linear|radial|conic)-gradient\(([^;]*)\)/g)].filter((m) =>
      (m[1]!.match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) ?? []).some(isViolet),
    ).length,
  glass: (t) => count(t, /\bbackdrop-blur(-\w+)?\b|backdrop-filter:\s*blur/g),
  "emoji-icon": (t, p) =>
    p.endsWith(".css") ? 0 : count(t, /\p{Extended_Pictographic}️?/gu) - count(t, /[©®™]/g),
  "hype-copy": (t) =>
    count(
      t,
      /\b(supercharge[sd]?|unlock(s|ing)? (the|your)|seamless(ly)?|next-level|revolutioni[sz]e[sd]?|game-?changer|elevate your|effortless(ly)?|cutting-edge|world-class|empower(s|ing)?|unleash)\b/gi,
    ),
  "invented-stat": (t) =>
    count(
      t,
      /\b\d{1,3}(,\d{3})*(k|\+)+\s*(happy\s+)?(customers|users|teams|companies|developers|clients)\b|\b99\.9+\s*%|\b\d+x (faster|more)\b/gi,
    ) +
    // A kit Stat whose value is typed in (a number in quotes or a number literal), not read from data.
    count(t, /<Stat\b[^>]*\bvalue=(\{\s*)?["'`]?[\d$€£]/g) +
    count(t, /class="stat-value"[^>]*>\s*[\d$€£]/g),
  // Social proof nobody gave: a "trusted by" line, or a row of customer names written into the page.
  "invented-names": (t) =>
    count(t, /\b(trusted by|loved by|as seen (in|on)|used by teams at)\b/gi) +
    count(t, /<NameRow\b[^>]*\bnames=\{\s*\[\s*["'`]/g) +
    count(t, /<ul class="name-row">\s*<li>/g),
  "hard-coded-colour": (t, p) =>
    p.endsWith("theme.css")
      ? 0
      : count(t, /#[0-9a-f]{6}\b|#[0-9a-f]{3}\b(?![\w-])/gi) +
        count(
          t,
          /\b(bg|text|border|from|via|to|ring|fill|stroke)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g,
        ),
  "overused-font": (t) =>
    [...t.matchAll(/font-family:[^;]+|@fontsource(-variable)?\/[\w-]+|font-\[[^\]]+\]/g)].filter(
      (m) => OVERUSED_FONTS.test(m[0].replace(/[-_]/g, " ")),
    ).length,
  // A tracked-out all-caps label; a table header is the one place it is ordinary.
  "caps-eyebrow": (t) =>
    t
      .split("\n")
      .filter((line) => !/<th\b|<Th\b/.test(line))
      .filter(
        (line) =>
          (/\buppercase\b/.test(line) && /\btracking-(wide|wider|widest|\[)/.test(line)) ||
          (/text-transform:\s*uppercase/.test(line) && /letter-spacing/.test(line)),
      ).length,
  "arrow-on-links": (t) => count(t, /→|&rarr;/g),
  // A small label straight above the page's main heading ("Neighbourhood bakery"), in any case: the hero eyebrow.
  "hero-eyebrow": (t) =>
    count(
      t,
      /<(p|span|div|small|Badge)\b[^>]*>(\s*<[A-Z]\w*[^>]*\/>)?[^<{]{2,60}<\/(p|span|div|small|Badge)>\s*<h1\b/g,
    ),
  // The em dash, the commonest mark of machine-written copy. Comments are not copy, and a dash alone (an empty
  // table cell, {x ?? "—"}) is not a sentence.
  "em-dash": (t, p) =>
    p.endsWith(".css")
      ? 0
      : t
          .split("\n")
          .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
          .map((line) => line.replace(/(["'`>])\s*(—|&mdash;)\s*(["'`<])/g, "$1$3"))
          .reduce((n, line) => n + count(line, /—|&mdash;/g), 0),
  // Copy written to the site's owner instead of its visitors: "Edit this list", "Our times are not filled in yet", or
  // a placeholder that says what to write ("[One or two sentences about the bakery]") instead of what goes there.
  "owner-note": (t, p) =>
    p.endsWith(".css")
      ? 0
      : t
          .split("\n")
          .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
          .reduce(
            (n, line) =>
              n +
              count(
                line,
                /\b(edit|replace|swap|change|update) (this|these|it|them|the (bracketed|times|hours|list|text))\b|\bnot filled in\b|\bstarting point\b|\bbefore you publish\b|\byour (own|real) (list|times|details|text|opening)|\byour real hours/gi,
              ) +
              count(
                line,
                /\[[A-Z][^\]\n"'`{}]*\b(sentences?|lines?|paragraph|describ\w*|about (the|your|how|what))\b[^\]\n]*\]/g,
              ),
            0,
          ),
  // More than one orchestrated entrance: the load reveal on several blocks, scroll reveals on most sections, or
  // hand-made fade and slide entrances (D5b: one entrance, at most two scroll reveals).
  "entrance-overuse": (t, p) => {
    if (p.endsWith(".css")) return 0;
    // Only class names count: the word "reveal" in a sentence is not an animation.
    const classes = [...t.matchAll(/\bclass(?:Name)?=(?:"([^"]*)"|\{?`([^`]*)`)/g)]
      .map((m) => m[1] ?? m[2] ?? "")
      .join("\n");
    const reveals = count(classes, /(?<![-\w])reveal(?![-\w])/g);
    const scroll = count(classes, /(?<![-\w])reveal-on-scroll(?![-\w])/g);
    const handmade = count(
      classes,
      /\banimate-(fade|slide|in|bounce)[\w-]*|\b(fade|slide)-(in|up)\b/g,
    );
    return Math.max(0, reveals - 1) + Math.max(0, scroll - 2) + handmade;
  },
  // The "SaaS-card kit": a page chopped into cards. A card is for a repeated item; three or more written out in one
  // file are sections dressed as cards (a card inside a .map() is a list item, so it counts once).
  "card-sections": (t) => {
    const cards = count(t, /<Card\b|class(Name)?="[^"]*\bcard\b/g);
    return cards >= 3 ? cards : 0;
  },
  // Contact details a model made up: a street address or a phone number nobody gave it.
  "invented-detail": (t) =>
    count(
      t,
      /\b\d{1,4}\s+[A-Z][a-z]+(\s+[A-Z][a-z]+)?\s+(Street|St\.|Road|Rd\.|Avenue|Ave\.|Lane|Way|Boulevard|Blvd\.|Square|Place)\b|\(\d{3}\)\s?\d{3}-\d{4}|\+\d{1,3}[\s-]\(?\d{1,4}\)?[\s-]\d{2,4}[\s-]\d{2,4}/g,
    ),
};

/**
 * The findings in the given files (all page files when `paths` is not given). One more check looks at the whole
 * site: a site that animates must say what happens when someone asks for less motion.
 */
export function slopFindings(files: Record<string, string>, paths?: string[]): SlopFinding[] {
  const out: SlopFinding[] = [];
  for (const path of paths ?? Object.keys(files)) {
    const text = files[path];
    if (text === undefined || !PAGE_FILE.test(path)) continue;
    for (const [rule, check] of Object.entries(RULES)) {
      const n = check(text, path);
      if (n > 0) out.push({ rule, file: path, count: n });
    }
  }
  const all = Object.entries(files).filter(([p]) => PAGE_FILE.test(p));
  const animates = all.find(([, t]) =>
    /@keyframes|\banimate-(?!spin)\w|<motion\.|animation:/.test(t),
  );
  if (animates && !all.some(([, t]) => t.includes("prefers-reduced-motion")))
    out.push({ rule: "no-reduced-motion", file: animates[0], count: 1 });
  return out;
}

/** Findings summed by rule. */
export function slopCounts(findings: SlopFinding[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of findings) out[f.rule] = (out[f.rule] ?? 0) + f.count;
  return out;
}

/** A page built from the kit's layout pieces: the React components, or the Astro classes. */
const LAYOUT_PIECE = /<(Section|Split|Prose)\b|class(Name)?="[^"]*\b(section|split|prose)\b/;

/**
 * How many of the given page files use the layout pieces (Section, Split or Prose): the measure that pages are
 * not only stacks of cards (D6 in docs/web-templates-anti-slop.md).
 */
export function layoutUses(files: Record<string, string>, paths?: string[]): number {
  return (paths ?? Object.keys(files)).filter((path) => {
    const text = files[path];
    return text !== undefined && /\.(tsx|jsx|astro)$/.test(path) && LAYOUT_PIECE.test(text);
  }).length;
}

/** What each finding means, in words a person and a cheap model both understand, with what to do instead. */
const NOTE_TEXT: Record<string, string> = {
  "gradient-text": "Text filled with a gradient. Use the ink or accent colour.",
  "violet-gradient": "A purple, violet or indigo gradient. Use the theme's colours.",
  glass: "A blurred, see-through panel. Use the surface colour.",
  "emoji-icon": "Emoji used as icons. Use the icons the site already has, or none.",
  "hype-copy": 'Sales words such as "seamless" or "supercharge". Say plainly what the site does.',
  "invented-stat":
    "A figure nobody gave, such as user counts, uptime or a typed-in Stat value. Show only figures read from the backend's data, or remove it; keep a figure my request gave.",
  "invented-names":
    'Customers, partners or a "trusted by" line nobody gave. Remove them, or use a short placeholder such as [Partner names]; keep names my request gave.',
  "hard-coded-colour":
    "Colours written out instead of the theme's variables. Use var(--accent), var(--ink) and the others.",
  "overused-font": "A font that most generated sites use. Keep the look's fonts.",
  "caps-eyebrow": "A small, spaced-out capital label above a heading. Remove it.",
  "arrow-on-links": "Arrows added to links and buttons. Remove them.",
  "hero-eyebrow":
    "A small label or badge above the page's main heading. Remove it; start with the heading.",
  "em-dash": "Em dashes in the copy. Use plain sentences: a full stop, a comma or a colon.",
  "owner-note":
    "Notes to the site's owner in the page, or placeholders that describe what to write. Write for visitors; leave out what is unknown, or use a short placeholder such as [Your address].",
  "card-sections":
    "Sections of the page boxed as cards. Use the layout pieces for content (Section, Split, Prose; in Astro the section, split and prose classes), and cards only for repeated items in a list.",
  "invented-detail":
    "An address or phone number nobody gave. Replace it with a short placeholder such as [Your address].",
  "no-reduced-motion":
    "Animation with nothing for people who ask for less motion. Add a prefers-reduced-motion rule.",
  "entrance-overuse":
    "Too many entrance animations. Keep reveal on one block at the top and reveal-on-scroll on at most two others; remove the rest.",
};

/** One design note: what is wrong, where, and how often. */
export type DesignNote = { rule: string; text: string; files: string[]; count: number };

/** The findings as notes, one per rule, in a fixed order. */
export function designNotes(findings: SlopFinding[]): DesignNote[] {
  const by = new Map<string, DesignNote>();
  for (const f of findings) {
    const n = by.get(f.rule) ?? {
      rule: f.rule,
      text: NOTE_TEXT[f.rule] ?? f.rule,
      files: [],
      count: 0,
    };
    if (!n.files.includes(f.file)) n.files.push(f.file);
    n.count += f.count;
    by.set(f.rule, n);
  }
  return Object.keys(NOTE_TEXT).flatMap((rule) => by.get(rule) ?? []);
}

/** A file name as data inside a request: no quotes, angle brackets or line breaks. */
const plainPath = (p: string) => p.replace(/["'`<>\r\n]/g, "_").slice(0, 120);

/**
 * The request the "Fix these" button sends, and the frontend-eval's design-fix case sends the same. It carries
 * only our own sentences, file names and counts, never text from the page, so it holds nothing to obey.
 */
export function designFixRequest(notes: DesignNote[]): string {
  const lines = notes.map(
    (n) => `- ${n.text} (${n.count} in ${n.files.map(plainPath).join(", ")})`,
  );
  return `Design notes from ezzo-low's checks on the last change:\n${lines.join("\n")}\nFix only these, with edits to the files named. Keep the content, the calls and everything else as it is.`;
}

/**
 * The design notes for an accepted change: only the files it wrote, so earlier pages and the person's own edits
 * are not flagged again. A site without the kit styles with its own colours, so it gets none; a site without the
 * layout pieces is not told to use them.
 */
export function changeNotes(
  kit: { theme: string; layout: { file: string; marker: string } },
  files: Record<string, string>,
  written: Record<string, string>,
): DesignNote[] {
  const after = { ...files, ...written };
  if (!(kit.theme in after)) return [];
  const layout = hasLayout(kit, after);
  return designNotes(
    slopFindings(after, Object.keys(written)).filter((f) => layout || f.rule !== "card-sections"),
  );
}
