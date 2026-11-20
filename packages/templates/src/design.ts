/**
 * A site's design brief, as CSS variables: one file that every generated page and component reads, so all
 * screens share one look and "make it warmer" is a change to one file. The same variables serve React (the kit
 * uses them through Tailwind arbitrary values) and Astro (plain CSS classes).
 */

export type Look = {
  id: string;
  label: string;
  /** One line a person (and the model) can choose by. */
  description: string;
  /** A Google Fonts stylesheet, if the look uses a web font. */
  fontHref?: string;
  vars: Record<string, string>;
};

const SYSTEM_SANS =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

export const LOOKS: readonly Look[] = [
  {
    id: "studio",
    label: "Studio",
    description: "Warm paper background, near-black ink, a burnt-orange accent. Calm and crafted.",
    fontHref:
      "https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700&display=swap",
    vars: {
      "--bg": "#f6f4ef",
      "--surface": "#ffffff",
      "--surface-2": "#efece4",
      "--ink": "#1b1a17",
      "--muted": "#6c6a62",
      "--line": "#e2ded3",
      "--accent": "#c2410c",
      "--accent-ink": "#ffffff",
      "--accent-soft": "#fde8dc",
      "--danger": "#b42318",
      "--ok": "#15803d",
      "--radius": "10px",
      "--font-body": `"Inter Tight", ${SYSTEM_SANS}`,
      "--font-heading": `"Inter Tight", ${SYSTEM_SANS}`,
      "--shadow": "0 1px 2px rgb(27 26 23 / 0.06), 0 4px 16px rgb(27 26 23 / 0.06)",
    },
  },
  {
    id: "midnight",
    label: "Midnight",
    description: "Dark slate, soft contrast, an electric indigo accent. For tools and dashboards.",
    fontHref: "https://fonts.googleapis.com/css2?family=Sora:wght@400;500;600;700&display=swap",
    vars: {
      "--bg": "#0d1017",
      "--surface": "#151a23",
      "--surface-2": "#1d2330",
      "--ink": "#e7eaf0",
      "--muted": "#8b93a5",
      "--line": "#262d3b",
      "--accent": "#7c83ff",
      "--accent-ink": "#0d1017",
      "--accent-soft": "#232650",
      "--danger": "#f97066",
      "--ok": "#4ade80",
      "--radius": "12px",
      "--font-body": `Sora, ${SYSTEM_SANS}`,
      "--font-heading": `Sora, ${SYSTEM_SANS}`,
      "--shadow": "0 1px 2px rgb(0 0 0 / 0.4), 0 8px 24px rgb(0 0 0 / 0.3)",
    },
  },
  {
    id: "fresh",
    label: "Fresh",
    description:
      "Bright white, generous space, an emerald accent, rounded shapes. Friendly consumer apps.",
    fontHref: "https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700&display=swap",
    vars: {
      "--bg": "#f7faf9",
      "--surface": "#ffffff",
      "--surface-2": "#eef5f2",
      "--ink": "#0f1f1a",
      "--muted": "#5b6b66",
      "--line": "#dfe9e5",
      "--accent": "#059669",
      "--accent-ink": "#ffffff",
      "--accent-soft": "#d9f3ea",
      "--danger": "#d92d20",
      "--ok": "#059669",
      "--radius": "16px",
      "--font-body": `Figtree, ${SYSTEM_SANS}`,
      "--font-heading": `Figtree, ${SYSTEM_SANS}`,
      "--shadow": "0 1px 2px rgb(15 31 26 / 0.05), 0 6px 20px rgb(15 31 26 / 0.06)",
    },
  },
  {
    id: "editorial",
    label: "Editorial",
    description:
      "Off-white, serif headings, ink-blue accent, fine rules. Content and marketing pages.",
    fontHref:
      "https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,500;6..72,700&family=Public+Sans:wght@400;500;600&display=swap",
    vars: {
      "--bg": "#fbfaf7",
      "--surface": "#ffffff",
      "--surface-2": "#f3f1ec",
      "--ink": "#16181d",
      "--muted": "#5f6470",
      "--line": "#e4e1da",
      "--accent": "#1d4ed8",
      "--accent-ink": "#ffffff",
      "--accent-soft": "#e3eafd",
      "--danger": "#b42318",
      "--ok": "#15803d",
      "--radius": "6px",
      "--font-body": `"Public Sans", ${SYSTEM_SANS}`,
      "--font-heading": `Newsreader, Georgia, "Times New Roman", serif`,
      "--shadow": "0 1px 0 rgb(22 24 29 / 0.06)",
    },
  },
];

export const DEFAULT_LOOK = "studio";

export const lookById = (id: string): Look => LOOKS.find((l) => l.id === id) ?? LOOKS[0]!;

/** The theme file's contents for a look. The first line names the look so the designer can read it back. */
export function themeCss(id: string): string {
  const look = lookById(id);
  const vars = Object.entries(look.vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");
  return `/* look: ${look.id} — ${look.description}
   The site's design brief. Every page and component reads these variables: change the look here.
   The look's web font is loaded by the <link data-theme-font> in the page head. */

:root {
${vars}
  color-scheme: ${look.id === "midnight" ? "dark" : "light"};
}

html {
  background: var(--bg);
}
/* On body, not html: Tailwind's base styles set html's font and would win. */
body {
  background: var(--bg);
  color: var(--ink);
  font-family: var(--font-body);
  -webkit-font-smoothing: antialiased;
}
h1, h2, h3, h4 {
  font-family: var(--font-heading);
  letter-spacing: -0.015em;
}
`;
}

/** The page-head line that loads a look's web font, marked so it can be found and replaced. */
export function fontLink(id: string): string {
  const href = lookById(id).fontHref;
  return href ? `<link rel="stylesheet" href="${href}" data-theme-font />` : "";
}
const FONT_LINE = /^[ \t]*<link[^>]*data-theme-font[^>]*>[ \t]*\n?/m;

/** A page head with the look's font link in place of any earlier one. */
export function withFontLink(head: string, id: string): string {
  const link = fontLink(id);
  if (FONT_LINE.test(head)) return head.replace(FONT_LINE, link ? `    ${link}\n` : "");
  if (!link || !head.includes("</head>")) return head;
  return head.replace("</head>", `  ${link}\n  </head>`);
}

/** The font link in a page head, for the browser preview, which builds its own page. */
export function fontLinkIn(head: string | undefined): string | undefined {
  return head?.match(FONT_LINE)?.[0].trim();
}

/** Which look a theme file says it is, if any. */
export function lookOf(css: string | undefined): string | undefined {
  return css?.match(/^\/\* look: ([a-z-]+)/)?.[1];
}

/** What the model is told about the brief: the variables and when to use which. */
export const DESIGN_RULES = [
  "Colours, radius, fonts and shadow come from CSS variables in the theme file: --bg, --surface, --surface-2, --ink, --muted, --line, --accent, --accent-ink, --accent-soft, --danger, --ok, --radius, --font-heading, --shadow. Never hard-code other colours.",
  "To change the look (warmer, darker, rounder), edit the variables in the theme file instead of every component.",
  "Make it look finished: a clear page header with a one-line purpose, real copy (no lorem ipsum), one primary action per screen, generous spacing, loading, empty and error states, and a layout that works at phone width.",
];

/**
 * What an older site needs to get the design kit: the theme and kit files it lacks, and its entry file with the
 * line that loads them. Files the site already has are left alone. Empty when nothing is missing.
 */
type KitShape = {
  theme: string;
  files: Record<string, string>;
  entry: { file: string; line: string };
  head: string;
};

/** The files that change to switch a site to another look: the theme, and the font link in the head. */
export function applyLook(
  kit: KitShape,
  files: Record<string, string>,
  id: string,
): Record<string, string> {
  const out: Record<string, string> = { [kit.theme]: themeCss(id) };
  const head = files[kit.head];
  if (head !== undefined) {
    const next = withFontLink(head, id);
    if (next !== head) out[kit.head] = next;
  }
  return out;
}

export function kitUpgrade(
  kit: KitShape,
  files: Record<string, string>,
  look: string = DEFAULT_LOOK,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!(kit.theme in files)) out[kit.theme] = themeCss(look);
  for (const [path, text] of Object.entries(kit.files)) if (!(path in files)) out[path] = text;
  const headFile = files[kit.head];
  if (headFile !== undefined && !fontLinkIn(headFile)) {
    const next = withFontLink(headFile, lookOf(files[kit.theme]) ?? look);
    if (next !== headFile) out[kit.head] = next;
  }
  const entry = out[kit.entry.file] ?? files[kit.entry.file];
  const first = kit.entry.line.split("\n")[0]!;
  if (entry !== undefined && !entry.includes(first)) {
    // After an Astro frontmatter fence if there is one, otherwise at the top.
    out[kit.entry.file] = entry.startsWith("---\n")
      ? `---\n${kit.entry.line}\n${entry.slice(4)}`
      : `${kit.entry.line}\n${entry}`;
  }
  return out;
}
