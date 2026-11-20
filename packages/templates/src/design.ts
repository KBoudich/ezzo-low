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
  /**
   * The web fonts the look uses, as Fontsource packages (OFL fonts on npm). The site's build bundles the font
   * files, so the site serves them itself: visitors' browsers never contact a font service.
   */
  fonts: { pkg: string; family: string }[];
  vars: Record<string, string>;
};

const SYSTEM_SANS =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

export const LOOKS: readonly Look[] = [
  {
    id: "studio",
    label: "Studio",
    description: "Warm paper background, near-black ink, a burnt-orange accent. Calm and crafted.",
    fonts: [{ pkg: "@fontsource-variable/inter-tight", family: "Inter Tight Variable" }],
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
      "--font-body": `"Inter Tight Variable", ${SYSTEM_SANS}`,
      "--font-heading": `"Inter Tight Variable", ${SYSTEM_SANS}`,
      "--shadow": "0 1px 2px rgb(27 26 23 / 0.06), 0 4px 16px rgb(27 26 23 / 0.06)",
    },
  },
  {
    id: "midnight",
    label: "Midnight",
    description: "Dark slate, soft contrast, an electric indigo accent. For tools and dashboards.",
    fonts: [{ pkg: "@fontsource-variable/sora", family: "Sora Variable" }],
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
      "--font-body": `"Sora Variable", ${SYSTEM_SANS}`,
      "--font-heading": `"Sora Variable", ${SYSTEM_SANS}`,
      "--shadow": "0 1px 2px rgb(0 0 0 / 0.4), 0 8px 24px rgb(0 0 0 / 0.3)",
    },
  },
  {
    id: "fresh",
    label: "Fresh",
    description:
      "Bright white, generous space, an emerald accent, rounded shapes. Friendly consumer apps.",
    fonts: [{ pkg: "@fontsource-variable/figtree", family: "Figtree Variable" }],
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
      "--font-body": `"Figtree Variable", ${SYSTEM_SANS}`,
      "--font-heading": `"Figtree Variable", ${SYSTEM_SANS}`,
      "--shadow": "0 1px 2px rgb(15 31 26 / 0.05), 0 6px 20px rgb(15 31 26 / 0.06)",
    },
  },
  {
    id: "editorial",
    label: "Editorial",
    description:
      "Off-white, serif headings, ink-blue accent, fine rules. Content and marketing pages.",
    fonts: [
      { pkg: "@fontsource-variable/newsreader", family: "Newsreader Variable" },
      { pkg: "@fontsource-variable/public-sans", family: "Public Sans Variable" },
    ],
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
      "--font-body": `"Public Sans Variable", ${SYSTEM_SANS}`,
      "--font-heading": `"Newsreader Variable", Georgia, "Times New Roman", serif`,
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
   The look's fonts are bundled with the site (the font imports marked "theme font" in the entry file),
   so the site never loads them from a third-party server. */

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

/** The pinned version of every Fontsource package a look uses. */
export const FONT_VERSION = "5.3.0";
const FONT_TAG = "// theme font";
const FONT_IMPORT = /^import "@fontsource(?:-variable)?\/[^"]+";[ \t]*\/\/ theme font[ \t]*\n/gm;
/** An old look's font link to Google Fonts, from before fonts were bundled. */
const GOOGLE_FONT_LINK = /^[ \t]*<link[^>]*data-theme-font[^>]*>[ \t]*\n?/m;

/** The entry-file lines that bundle a look's fonts. */
export function fontImports(id: string): string {
  return lookById(id)
    .fonts.map((f) => `import "${f.pkg}"; ${FONT_TAG}\n`)
    .join("");
}

/**
 * An entry file (React main.tsx, or the Astro layout) importing this look's fonts instead of any earlier ones.
 * In an Astro file they go inside the frontmatter fence. Any old Google Fonts link is removed.
 */
export function withFontImports(entry: string, id: string): string {
  const cleaned = entry.replace(FONT_IMPORT, "").replace(GOOGLE_FONT_LINK, "");
  const lines = fontImports(id);
  return cleaned.startsWith("---\n") ? `---\n${lines}${cleaned.slice(4)}` : `${lines}${cleaned}`;
}

/** package.json depending on exactly this look's font packages. */
export function withFontDeps(packageJson: string, id: string): string {
  try {
    const pkg = JSON.parse(packageJson) as { dependencies?: Record<string, string> };
    const deps = Object.fromEntries(
      Object.entries(pkg.dependencies ?? {}).filter(([name]) => !name.startsWith("@fontsource")),
    );
    for (const f of lookById(id).fonts) deps[f.pkg] = FONT_VERSION;
    pkg.dependencies = Object.fromEntries(
      Object.entries(deps).sort(([a], [b]) => a.localeCompare(b)),
    );
    return `${JSON.stringify(pkg, null, 2)}\n`;
  } catch {
    return packageJson; // not JSON: leave it to the person
  }
}

/** The Fontsource packages an entry file imports, for the browser preview. */
export function fontPackagesIn(entry: string | undefined): string[] {
  return [...(entry ?? "").matchAll(/^import "(@fontsource(?:-variable)?\/[^"]+)";/gm)].map(
    (m) => m[1]!,
  );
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
  /** A file that may still hold a Google Fonts link from an earlier version; it is removed. */
  head: string;
};

/** The files a change of look touches: the theme, the font imports, the font packages, any old font link. */
function fontChanges(
  kit: KitShape,
  files: Record<string, string>,
  id: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  const entry = files[kit.entry.file];
  if (entry !== undefined) out[kit.entry.file] = withFontImports(entry, id);
  if (files["package.json"] !== undefined)
    out["package.json"] = withFontDeps(files["package.json"], id);
  const head = kit.head !== kit.entry.file ? files[kit.head] : undefined;
  if (head !== undefined) out[kit.head] = head.replace(GOOGLE_FONT_LINK, "");
  return out;
}

const changedOnly = (files: Record<string, string>, out: Record<string, string>) =>
  Object.fromEntries(Object.entries(out).filter(([path, text]) => files[path] !== text));

/** The files that change to switch a site to another look. */
export function applyLook(
  kit: KitShape,
  files: Record<string, string>,
  id: string,
): Record<string, string> {
  return changedOnly(files, { [kit.theme]: themeCss(id), ...fontChanges(kit, files, id) });
}

/**
 * What an older site needs to get the design kit: the theme and kit files it lacks, the entry file loading them
 * and the look's fonts, and the font packages. Files the site already has are otherwise left alone.
 */
export function kitUpgrade(
  kit: KitShape,
  files: Record<string, string>,
  look: string = DEFAULT_LOOK,
): Record<string, string> {
  const id = lookOf(files[kit.theme]) ?? look;
  const out: Record<string, string> = {};
  if (!(kit.theme in files)) out[kit.theme] = themeCss(id);
  for (const [path, text] of Object.entries(kit.files)) if (!(path in files)) out[path] = text;
  Object.assign(out, fontChanges(kit, files, id));
  const entry = out[kit.entry.file] ?? files[kit.entry.file];
  const first = kit.entry.line.split("\n")[0]!;
  if (entry !== undefined && !entry.includes(first)) {
    // After an Astro frontmatter fence (and its font imports) if there is one, otherwise after the font imports.
    const fonts = fontImports(id);
    out[kit.entry.file] = entry.startsWith(`---\n${fonts}`)
      ? `---\n${fonts}${kit.entry.line}\n${entry.slice(4 + fonts.length)}`
      : entry.startsWith(fonts)
        ? `${fonts}${kit.entry.line}\n${entry.slice(fonts.length)}`
        : `${kit.entry.line}\n${entry}`;
  }
  return changedOnly(files, out);
}
