/**
 * A site's design brief, as CSS variables: one file that every generated page and component reads, so all
 * screens share one look and "make it warmer" is a change to one file. The same variables serve React (the kit
 * uses them through Tailwind arbitrary values) and Astro (plain CSS classes).
 *
 * The looks are a library dealt by the site's subject (dealLooks), not one default for everyone: a model left
 * with an empty slot fills it with the average, and the average is what reads as AI-made. No look may sit on a
 * published tell of generated pages (TELLS; a test holds every look to it). See docs/web-templates-anti-slop.md.
 */

export type Look = {
  id: string;
  label: string;
  /** One line a person (and the model) can choose by. */
  description: string;
  /** What the look suits, matched against the site's subject by dealLooks. */
  tags: readonly string[];
  /**
   * The web fonts the look uses, as Fontsource packages (OFL fonts on npm). The site's build bundles the font
   * files, so the site serves them itself: visitors' browsers never contact a font service.
   */
  fonts: { pkg: string; family: string }[];
  vars: Record<string, string>;
};

const SYSTEM_SANS =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const SYSTEM_SERIF = 'Georgia, "Times New Roman", serif';

type Font = { pkg: string; family: string; serif?: boolean };
const font = (name: string, serif = false): Font => ({
  pkg: `@fontsource-variable/${name}`,
  family: `${name
    .split("-")
    .map((w) => (/^(ibm|eb)$/.test(w) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ")} Variable`,
  serif,
});
const stack = (f: Font) => `"${f.family}", ${f.serif ? SYSTEM_SERIF : SYSTEM_SANS}`;

type Spec = {
  id: string;
  label: string;
  description: string;
  tags: string[];
  heading: Font;
  body?: Font;
  /** The colours a person picks; the in-between ones (second surface, lines, soft accent) are mixed from them. */
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  accent: string;
  accentInk: string;
  danger: string;
  ok: string;
  /** Cards and panels, and the smaller controls inside them: one radius on everything is a tell of its own. */
  radius: string;
  radiusControl: string;
  shadow: string;
  accentSoft?: string;
};

function look(s: Spec): Look {
  const body = s.body ?? s.heading;
  return {
    id: s.id,
    label: s.label,
    description: s.description,
    tags: s.tags,
    fonts: (body === s.heading ? [s.heading] : [s.heading, body]).map(({ pkg, family }) => ({
      pkg,
      family,
    })),
    vars: {
      "--bg": s.bg,
      "--surface": s.surface,
      "--surface-2": "color-mix(in oklab, var(--ink) 5%, var(--bg))",
      "--ink": s.ink,
      "--muted": s.muted,
      "--line": "color-mix(in oklab, var(--ink) 13%, var(--bg))",
      "--accent": s.accent,
      "--accent-ink": s.accentInk,
      "--accent-soft": s.accentSoft ?? "color-mix(in oklab, var(--accent) 16%, var(--bg))",
      "--danger": s.danger,
      "--ok": s.ok,
      "--radius": s.radius,
      "--radius-control": s.radiusControl,
      "--font-body": stack(body),
      "--font-heading": stack(s.heading),
      "--shadow": s.shadow,
    },
  };
}

const SOFT = "0 1px 2px rgb(20 20 30 / 0.05), 0 4px 14px rgb(20 20 30 / 0.05)";
const CRISP = "0 1px 0 rgb(20 20 30 / 0.06)";
const NONE = "none";

export const LOOKS: readonly Look[] = [
  look({
    id: "studio",
    label: "Studio",
    description:
      "Cool grey-white, deep teal accent, quiet sans. Calm and crafted, fits most things.",
    tags: ["general", "productivity", "portfolio"],
    heading: font("instrument-sans"),
    bg: "#f3f5f4",
    surface: "#ffffff",
    ink: "#17201d",
    muted: "#5a6662",
    accent: "#0f766e",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#15803d",
    radius: "12px",
    radiusControl: "8px",
    shadow: SOFT,
  }),
  look({
    id: "midnight",
    label: "Midnight",
    description: "Deep blue-green night, sky-blue accent. For tools, dashboards and data.",
    tags: ["dev", "data", "finance", "tools"],
    heading: font("onest"),
    bg: "#0f1a21",
    surface: "#16242d",
    ink: "#e6edf0",
    muted: "#93a4ad",
    accent: "#6cb4ff",
    accentInk: "#0b1620",
    danger: "#ff8a80",
    ok: "#5ee08f",
    radius: "10px",
    radiusControl: "6px",
    shadow: NONE,
  }),
  look({
    id: "fresh",
    label: "Fresh",
    description:
      "Bright white, generous space, emerald accent, round shapes. Friendly consumer apps.",
    tags: ["health", "education", "consumer", "nonprofit"],
    heading: font("figtree"),
    bg: "#f7faf9",
    surface: "#ffffff",
    ink: "#0f1f1a",
    muted: "#55665f",
    accent: "#047857",
    accentInk: "#ffffff",
    danger: "#c81e1e",
    ok: "#047857",
    radius: "20px",
    radiusControl: "999px",
    shadow: SOFT,
  }),
  look({
    id: "editorial",
    label: "Editorial",
    description: "Clean white, serif headings, strong blue links. Articles, docs and long reads.",
    tags: ["media", "blog", "news", "docs"],
    heading: font("newsreader", true),
    body: font("public-sans"),
    bg: "#fcfcfa",
    surface: "#ffffff",
    ink: "#16181d",
    muted: "#5d626d",
    accent: "#1d4ed8",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#15803d",
    radius: "10px",
    radiusControl: "6px",
    shadow: CRISP,
  }),
  look({
    id: "crumb",
    label: "Crumb",
    description:
      "Blush white, cherry red, a chunky grotesque. Bakeries, cafés and small food shops.",
    tags: ["food", "bakery", "shop", "local"],
    heading: font("bricolage-grotesque"),
    body: font("karla"),
    bg: "#fdf8f8",
    surface: "#ffffff",
    ink: "#2a1a14",
    muted: "#6e5a50",
    accent: "#a11d33",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#3f7d20",
    radius: "18px",
    radiusControl: "999px",
    shadow: SOFT,
  }),
  look({
    id: "market",
    label: "Market",
    description: "Pure white, black buttons with yellow, tight sans. Shops and product catalogues.",
    tags: ["shop", "fashion", "catalogue"],
    heading: font("archivo"),
    bg: "#ffffff",
    surface: "#f6f6f4",
    ink: "#121212",
    muted: "#5e5e5a",
    accent: "#18181b",
    accentInk: "#fde047",
    accentSoft: "#fef3a3",
    danger: "#c2261b",
    ok: "#18794e",
    radius: "4px",
    radiusControl: "999px",
    shadow: NONE,
  }),
  look({
    id: "ledger",
    label: "Ledger",
    description:
      "Cool grey, navy ink, deep green, serif headings. Money, invoices and business tools.",
    tags: ["finance", "b2b", "legal"],
    heading: font("source-serif-4", true),
    body: font("ibm-plex-sans"),
    bg: "#f4f6f6",
    surface: "#ffffff",
    ink: "#0e1b2c",
    muted: "#566273",
    accent: "#166534",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#166534",
    radius: "6px",
    radiusControl: "4px",
    shadow: CRISP,
  }),
  look({
    id: "signal",
    label: "Signal",
    description:
      "Neutral light grey, ocean-blue accent, a sharp grotesque. Developer tools and APIs.",
    tags: ["dev", "tools", "links"],
    heading: font("schibsted-grotesk"),
    bg: "#f5f6f7",
    surface: "#ffffff",
    ink: "#141821",
    muted: "#59606e",
    accent: "#0369a1",
    accentInk: "#ffffff",
    danger: "#c0262d",
    ok: "#13795b",
    radius: "8px",
    radiusControl: "6px",
    shadow: CRISP,
  }),
  look({
    id: "harbor",
    label: "Harbor",
    description: "Sea-air white, petrol blue, open geometric sans. Travel, rides and bookings.",
    tags: ["travel", "mobility", "booking"],
    heading: font("urbanist"),
    bg: "#f3f8fa",
    surface: "#ffffff",
    ink: "#0c2430",
    muted: "#506873",
    accent: "#0e7490",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#11794a",
    radius: "16px",
    radiusControl: "10px",
    shadow: SOFT,
  }),
  look({
    id: "pulse",
    label: "Pulse",
    description: "White, a vivid rose, wide readable sans. Health, fitness and sport.",
    tags: ["health", "fitness", "sport"],
    heading: font("lexend"),
    bg: "#ffffff",
    surface: "#f6f7f9",
    ink: "#14161b",
    muted: "#5b616d",
    accent: "#e11d48",
    accentInk: "#ffffff",
    danger: "#b91c1c",
    ok: "#15803d",
    radius: "14px",
    radiusControl: "10px",
    shadow: NONE,
  }),
  look({
    id: "kin",
    label: "Kin",
    description: "Rose-tinted white, raspberry, a warm rounded sans. Social, community and dating.",
    tags: ["social", "community", "dating", "chat"],
    heading: font("gabarito"),
    bg: "#fff8fa",
    surface: "#ffffff",
    ink: "#2a1520",
    muted: "#6f5662",
    accent: "#c2185b",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#1f7a4d",
    radius: "22px",
    radiusControl: "999px",
    shadow: SOFT,
  }),
  look({
    id: "stage",
    label: "Stage",
    description: "Dark wine red, marquee yellow, a wide display face. Events, tickets and music.",
    tags: ["events", "music", "tickets", "nightlife"],
    heading: font("unbounded"),
    body: font("work-sans"),
    bg: "#2a1418",
    surface: "#371c21",
    ink: "#f7ecee",
    muted: "#c2aab0",
    accent: "#ffd23f",
    accentInk: "#2a1418",
    danger: "#ff8a7a",
    ok: "#7ee0a1",
    radius: "6px",
    radiusControl: "4px",
    shadow: NONE,
  }),
  look({
    id: "grove",
    label: "Grove",
    description: "Pale sage, moss green, a humanist serif. Non-profits, nature and gardens.",
    tags: ["nonprofit", "environment", "garden"],
    heading: font("alegreya", true),
    body: font("commissioner"),
    bg: "#f5f7f0",
    surface: "#ffffff",
    ink: "#1b2414",
    muted: "#5b6650",
    accent: "#4d7c0f",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#3f6212",
    radius: "14px",
    radiusControl: "8px",
    shadow: SOFT,
  }),
  look({
    id: "campus",
    label: "Campus",
    description: "Cool white, ochre accent, a highly legible sans. Courses, schools and learning.",
    tags: ["education", "learning", "kids"],
    heading: font("atkinson-hyperlegible-next"),
    bg: "#fbfcfe",
    surface: "#ffffff",
    ink: "#161b26",
    muted: "#596173",
    accent: "#a16207",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#15803d",
    radius: "12px",
    radiusControl: "8px",
    shadow: CRISP,
  }),
  look({
    id: "press",
    label: "Press",
    description: "Deep navy, hot pink, a confident display sans. Video, streaming and podcasts.",
    tags: ["media", "video", "music", "streaming"],
    heading: font("funnel-display"),
    body: font("funnel-sans"),
    bg: "#0f1b2d",
    surface: "#162539",
    ink: "#eef2f8",
    muted: "#9aa9bd",
    accent: "#f472b6",
    accentInk: "#1a0d14",
    danger: "#ff8a80",
    ok: "#6ee7a8",
    radius: "12px",
    radiusControl: "8px",
    shadow: NONE,
  }),
  look({
    id: "atelier",
    label: "Atelier",
    description:
      "Gallery white, walnut brown, a high-contrast Didone. Portfolios, art and fashion.",
    tags: ["portfolio", "art", "fashion"],
    heading: font("bodoni-moda", true),
    body: font("albert-sans"),
    bg: "#ffffff",
    surface: "#f5f5f4",
    ink: "#1c1917",
    muted: "#64605c",
    accent: "#7a4b2a",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#15803d",
    radius: "2px",
    radiusControl: "2px",
    shadow: NONE,
  }),
  look({
    id: "workshop",
    label: "Workshop",
    description: "Light grey, steel blue, a compact grotesque. Task, team and internal tools.",
    tags: ["productivity", "b2b", "tools"],
    heading: font("hanken-grotesk"),
    bg: "#f7f7f8",
    surface: "#ffffff",
    ink: "#17171c",
    muted: "#5f5f6b",
    accent: "#1f6f8b",
    accentInk: "#ffffff",
    danger: "#b42318",
    ok: "#15803d",
    radius: "10px",
    radiusControl: "6px",
    shadow: SOFT,
  }),
  look({
    id: "bistro",
    label: "Bistro",
    description:
      "Espresso dark, brass gold, a classic Garamond. Restaurants, wine bars and hotels.",
    tags: ["food", "restaurant", "hotel"],
    heading: font("eb-garamond", true),
    body: font("epilogue"),
    bg: "#24190f",
    surface: "#2f2217",
    ink: "#f3ebe3",
    muted: "#bcab9c",
    accent: "#e9b44c",
    accentInk: "#24190f",
    danger: "#ff8f80",
    ok: "#8bd5a0",
    radius: "8px",
    radiusControl: "4px",
    shadow: NONE,
  }),
];

export const DEFAULT_LOOK = "studio";

export const lookById = (id: string): Look => LOOKS.find((l) => l.id === id) ?? LOOKS[0]!;

/** Words in a site's subject (the stack's name and the site's) that point to a look tag. */
const TAG_WORDS: Record<string, RegExp> = {
  food: /\b(bak|bread|cake|caf|coffee|food|recipe|menu|kitchen|pizza|meal|grocer)/,
  bakery: /\b(bak|bread|cake|pastr|patisser|cookie|donut|caf|coffee)/,
  restaurant: /\b(restaurant|bistro|dine|dining|wine|bar|brasserie|table)/,
  hotel: /\b(hotel|stay|inn|resort|hostel)/,
  shop: /\b(shop|store|cart|checkout|product|commerce|market|amazon|flipkart|shopify|merch)/,
  fashion: /\b(fashion|cloth|wear|apparel|style|boutique)/,
  finance: /\b(bank|pay|invoice|budget|financ|money|wallet|expense|account|ledger|tax|loan)/,
  b2b: /\b(crm|b2b|saas|admin|erp|backoffice|internal|invoice)/,
  legal: /\b(legal|law|contract|compliance)/,
  dev: /\b(api|dev|code|deploy|log|monitor|git|cli|sdk|server|cloud|infra|status)/,
  links: /\b(link|url|short|redirect|bookmark)/,
  tools: /\b(tool|util|dashboard|console|analytics|metric)/,
  data: /\b(data|analytics|metric|report|dashboard|chart)/,
  health: /\b(health|clinic|care|med|doctor|patient|therap|wellness|pharma)/,
  fitness: /\b(fit|gym|workout|run|yoga|train)/,
  sport: /\b(sport|club|league|match|team score)/,
  social: /\b(social|friend|feed|post|tweet|twitter|follow)/,
  community: /\b(community|forum|group|member|neighbo)/,
  dating: /\b(dat(e|ing)|tinder|match|love)/,
  chat: /\b(chat|message|whatsapp|telegram|inbox)/,
  media: /\b(media|blog|news|article|magazine|journal|write)/,
  video: /\b(video|youtube|netflix|film|movie|watch|stream)/,
  music: /\b(music|song|band|spotify|playlist|concert|album)/,
  streaming: /\b(stream|podcast|episode|channel)/,
  events: /\b(event|ticket|concert|festival|conference|meetup|fandango|ticketmaster|booking)/,
  tickets: /\b(ticket|seat|admission)/,
  travel: /\b(travel|trip|flight|tour|holiday|vacation|airbnb)/,
  mobility: /\b(ride|uber|taxi|car|bike|delivery|transport|map)/,
  booking: /\b(book|reserv|appointment|schedul)/,
  nonprofit: /\b(charit|nonprofit|non-profit|donat|volunteer|ngo|foundation|cause)/,
  environment: /\b(climate|green|eco|environment|nature|recycl|plant)/,
  garden: /\b(garden|farm|plant|flower)/,
  education: /\b(learn|course|school|edu|class|teach|student|tutor|quiz|lesson)/,
  learning: /\b(learn|study|lesson|skill)/,
  kids: /\b(kid|child|family|parent)/,
  portfolio: /\b(portfolio|resume|cv|personal|studio)/,
  art: /\b(art|gallery|museum|photo|design|illustrat)/,
  productivity: /\b(task|todo|note|calendar|project|team|kanban|work)/,
  docs: /\b(doc|wiki|guide|handbook|manual)/,
  local: /\b(local|neighbo|town|village)/,
  catalogue: /\b(catalog|inventory|stock)/,
  consumer: /\b(app|habit|tracker|diary)/,
  nightlife: /\b(night|club|party)/,
  general: /$^/,
};

/** A stable number for a string (FNV-1a), so the same subject always gets the same looks. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** The subject the looks are dealt by: the stack's name and the site's, as the designer and the sync both say it. */
export const lookSubject = (app: string, site: string) => `${app} ${site}`;

/**
 * The looks that fit a subject best, best first: by how many of a look's tags the subject's words point to, then
 * in an order fixed by the subject, so two unrelated subjects do not get the same three. Never the average for all.
 */
export function dealLooks(subject: string, count = 3): Look[] {
  const words = subject.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const hits = new Set(Object.keys(TAG_WORDS).filter((t) => TAG_WORDS[t]!.test(words)));
  return LOOKS.map((l) => ({
    l,
    score: l.tags.filter((t) => hits.has(t)).length,
    order: hash(`${words}|${l.id}`),
  }))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, count)
    .map((x) => x.l);
}

/** A colour in OKLCH: lightness 0–1, chroma, hue in degrees. */
export function oklch(hex: string): { l: number; c: number; h: number } {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(Number.parseInt(hex.slice(i, i + 2), 16) / 255)) as [
    number,
    number,
    number,
  ];
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  return { l: L, c: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

/** WCAG contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const within = (h: number, from: number, to: number) => h >= from && h <= to;

/**
 * Published tells of AI-generated pages, as regions of colour a background and an accent must stay out of
 * (Anthropic's frontend-design skill; impeccable's ai-color-palette rule; the Tailwind indigo default).
 */
export const TELLS: readonly {
  name: string;
  hit: (
    bg: { l: number; c: number; h: number },
    accent: { l: number; c: number; h: number },
  ) => boolean;
}[] = [
  {
    name: "indigo, violet or purple accent",
    hit: (_, a) => a.c >= 0.1 && within(a.h, 268, 325),
  },
  {
    name: "terracotta or clay accent",
    hit: (_, a) => within(a.h, 25, 60) && within(a.c, 0.08, 0.2) && within(a.l, 0.5, 0.78),
  },
  {
    name: "warm cream background",
    hit: (b) => b.l >= 0.93 && b.c >= 0.006 && within(b.h, 60, 110),
  },
  {
    name: "tinted near-black background",
    hit: (b) => b.l < 0.2 && b.c < 0.03,
  },
  {
    name: "acid green or vermilion on a dark background",
    hit: (b, a) =>
      b.l < 0.35 &&
      ((within(a.h, 110, 145) && a.c >= 0.15 && a.l >= 0.75) ||
        (within(a.h, 20, 40) && a.c >= 0.18)),
  },
  {
    name: "cyan on a dark background",
    hit: (b, a) => b.l < 0.35 && within(a.h, 190, 235) && a.c >= 0.08,
  },
];

/** The tells a background and accent pair falls on (both #rrggbb). */
export function tellsOf(bg: string, accent: string): string[] {
  const [b, a] = [oklch(bg), oklch(accent)];
  return TELLS.filter((t) => t.hit(b, a)).map((t) => t.name);
}

/** Faces so common in generated pages that they read as a default (impeccable's list, and Inter's relatives). */
export const OVERUSED_FONTS =
  /\b(inter|roboto|geist|space grotesk|plus jakarta sans|fraunces|poppins|montserrat)\b/i;

/**
 * Motion as numbers, so a model does not guess: arrivals decelerate, exits accelerate at about half the time, no
 * bounce. The same for every look.
 */
const MOTION = {
  "--dur-fast": "150ms",
  "--dur-ui": "250ms",
  "--dur-enter": "500ms",
  "--ease-out": "cubic-bezier(0.22, 1, 0.36, 1)",
  "--ease-in": "cubic-bezier(0.55, 0, 1, 0.45)",
  "--ease-in-out": "cubic-bezier(0.65, 0, 0.35, 1)",
};

/**
 * Less movement for people who ask for it. Durations go to almost zero rather than `animation: none`, which
 * would stop `animationend` from firing; an animation runs once and on time, not on scroll (a scroll-driven one
 * otherwise keeps moving); delays go so nothing waits hidden. Feedback that must move (a spinner) opts out with
 * data-motion="essential".
 */
/**
 * The motion pieces (D5b in docs/web-templates-anti-slop.md), as plain CSS in the theme so every template has them,
 * a Next.js server page included, with no package. The keyframe only says where an entrance starts, so the resting
 * style is the visible one: with no animation (an old theme, reduced motion, no support) the content just shows.
 * Scroll reveals only where the browser supports view timelines; page-to-page transitions only for people who have
 * not asked for less motion.
 */
export const MOTION_CSS = `/* Motion: one entrance when the page opens (.reveal), a few on scroll (.reveal-on-scroll). */
@keyframes reveal {
  from { opacity: 0; transform: translateY(12px); }
}
.reveal {
  animation: reveal var(--dur-enter) var(--ease-out) both;
}
@supports (animation-timeline: view()) {
  .reveal-on-scroll {
    animation: reveal linear both;
    animation-timeline: view();
    animation-range: entry 0% cover 30%;
  }
}
@media (prefers-reduced-motion: no-preference) {
  @view-transition { navigation: auto; }
}`;

/** What the model is told about the motion pieces, for a site whose theme has them. */
export const MOTION_GUIDE = `Motion (classes in the theme, for any element): reveal on the one block that enters when the page opens (usually the first section), and reveal-on-scroll on at most two later blocks. Nothing else animates on entry: no fade or slide on every section, no animation libraries. Both already stop for people who ask for less motion.`;

export const REDUCED_MOTION = `@media (prefers-reduced-motion: reduce) {
  *:not([data-motion="essential"]),
  *:not([data-motion="essential"])::before,
  *:not([data-motion="essential"])::after {
    animation-duration: 0.01ms !important;
    animation-delay: 0ms !important;
    animation-iteration-count: 1 !important;
    animation-timeline: auto !important;
    transition-duration: 0.01ms !important;
    transition-delay: 0ms !important;
    scroll-behavior: auto !important;
  }
  ::view-transition-group(*),
  ::view-transition-old(*),
  ::view-transition-new(*) {
    animation-duration: 0.01ms !important;
    animation-delay: 0ms !important;
  }
}`;

/** The theme file's contents for a look. The first line names the look so the designer can read it back. */
export function themeCss(id: string): string {
  const look = lookById(id);
  const vars = Object.entries({ ...look.vars, ...MOTION })
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");
  return `/* look: ${look.id} — ${look.description}
   The site's design brief. Every page and component reads these variables: change the look here.
   The look's fonts are bundled with the site (the font imports marked "theme font" in the entry file),
   so the site never loads them from a third-party server. */

:root {
${vars}
  color-scheme: ${oklch(look.vars["--bg"]!).l < 0.5 ? "dark" : "light"};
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

${MOTION_CSS}

${REDUCED_MOTION}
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
  layout?: { file: string; marker: string; css?: string };
  motion?: { file: string; marker: string; css?: string };
  data?: { file: string; marker: string; css?: string };
};

/** Whether the site has the data pieces (Stat, NameRow). */
export function hasData(
  kit: { data: { file: string; marker: string } },
  files: Record<string, string>,
): boolean {
  return files[kit.data.file]?.includes(kit.data.marker) ?? false;
}

/** The motion piece of a kit whose theme file is at `theme`: the classes live in the theme itself. */
export const motionPiece = (theme: string) => ({
  file: theme,
  marker: "@keyframes reveal",
  guide: MOTION_GUIDE,
  css: MOTION_CSS,
});

/** Whether the site's theme has the motion classes, so the model may be told about them. */
export function hasMotion(
  kit: { motion: { file: string; marker: string } },
  files: Record<string, string>,
): boolean {
  return files[kit.motion.file]?.includes(kit.motion.marker) ?? false;
}

/** Whether the site has the layout pieces (Section, Split, Prose, Media), so the model may be told about them. */
export function hasLayout(
  kit: { layout: { file: string; marker: string } },
  files: Record<string, string>,
): boolean {
  return files[kit.layout.file]?.includes(kit.layout.marker) ?? false;
}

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
 * What an older site needs to get the design kit: the theme and kit files it lacks, the layout classes its kit.css
 * lacks, the entry file loading them and the look's fonts, and the font packages. Files the site already has are
 * otherwise left alone.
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
  // A file from before a piece (Astro's kit.css before the layout classes, a theme before the motion classes) is
  // given it at its end.
  for (const piece of [kit.layout, kit.motion, kit.data]) {
    const old = piece?.css ? (out[piece.file] ?? files[piece.file]) : undefined;
    if (piece?.css && old !== undefined && !old.includes(piece.marker))
      out[piece.file] = `${old.trimEnd()}\n\n${piece.css}\n`;
  }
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
