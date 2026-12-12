import { CONTENT_RULES, COPY_RULES, DATA_RULES } from "./react-kit";

/**
 * The layout classes (D6 in docs/web-templates-anti-slop.md). Kept apart so an older site's kit.css can be given
 * them, and so the model is told about them only when they are there (see `hasLayout`).
 */
export const ASTRO_LAYOUT_CSS = `/* Layout: bands of the page, text beside media, running text, images. */
.section { padding: 4rem 0; }
@media (min-width: 640px) { .section { padding: 6rem 0; } }
.section-muted { background: var(--surface-2); }
.section-accent { background: var(--accent-soft); }
.section-inner { width: 100%; max-width: 64rem; margin: 0 auto; padding: 0 1rem; }
@media (min-width: 640px) { .section-inner { padding: 0 1.5rem; } }
.section-inner.narrow { max-width: 48rem; }
.section-inner.wide { max-width: 80rem; }
.split { display: grid; gap: 2rem; align-items: center; }
@media (min-width: 768px) { .split { grid-template-columns: 1fr 1fr; gap: 3rem; } .split-media-start > :first-child { order: 2; } }
.prose { max-width: 65ch; line-height: 1.7; }
.prose > * { margin: 0; }
.prose > * + * { margin-top: 1rem; }
.media { overflow: hidden; border-radius: var(--radius); background: var(--surface-2); aspect-ratio: 4 / 3; }
.media img { width: 100%; height: 100%; object-fit: cover; }
.media-placeholder { display: flex; align-items: center; justify-content: center; padding: 1rem; text-align: center; border: 1px dashed var(--line); color: var(--muted); font-size: 0.875rem; }
`;

/** The data classes (D6): a figure with its label, and a row of names given as text. */
export const ASTRO_DATA_CSS = `/* Data: figures and names, only from the backend or the person. */
.stat { display: flex; flex-direction: column; gap: 0.25rem; }
.stat-value { font-size: 1.875rem; font-weight: 650; font-variant-numeric: tabular-nums; }
.stat-label { font-size: 0.875rem; color: var(--muted); }
.name-row { display: flex; flex-wrap: wrap; gap: 0.5rem 2rem; margin: 0; padding: 0; list-style: none; font-weight: 550; color: var(--muted); }
`;

/**
 * The Astro template's kit: the same look as the React components, as plain CSS classes, because Astro pages
 * here use no UI framework. It reads the theme's variables.
 */
export const ASTRO_KIT_CSS = `/* The site's components as classes. They read the variables in theme.css. */
*, *::before, *::after { box-sizing: border-box; }
/* The hidden attribute must win over the display these classes set. */
[hidden] { display: none !important; }
body { margin: 0; line-height: 1.5; }
img, svg { display: block; max-width: 100%; }

.page { width: 100%; max-width: 64rem; margin: 0 auto; padding: 2.5rem 1rem 4rem; }
@media (min-width: 640px) { .page { padding: 4rem 1.5rem 5rem; } }
.page-header { display: flex; flex-direction: column; gap: 1rem; margin-bottom: 2rem; }
@media (min-width: 640px) { .page-header { flex-direction: row; align-items: flex-end; justify-content: space-between; } }
.page-title { margin: 0; font-size: clamp(1.9rem, 4vw, 2.6rem); font-weight: 650; line-height: 1.1; }
.page-lead { margin: 0.5rem 0 0; max-width: 60ch; color: var(--muted); }

.stack { display: flex; flex-direction: column; gap: 1rem; }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
.muted { color: var(--muted); }
.small { font-size: 0.875rem; }

.card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow); padding: 1.5rem; }
.card-title { margin: 0 0 0.25rem; font-size: 1.125rem; font-weight: 600; }

.btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; height: 2.5rem; padding: 0 1rem; border-radius: var(--radius-control); border: 1px solid transparent; font: inherit; font-size: 0.875rem; font-weight: 550; cursor: pointer; text-decoration: none; transition: filter var(--dur-fast) var(--ease-out), background var(--dur-fast) var(--ease-out); }
.btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.btn:disabled { opacity: .5; pointer-events: none; }
.btn-primary { background: var(--accent); color: var(--accent-ink); }
.btn-primary:hover { filter: brightness(1.1); }
.btn-secondary { background: var(--surface); color: var(--ink); border-color: var(--line); }
.btn-secondary:hover { background: var(--surface-2); }
.btn-ghost { background: transparent; color: var(--ink); }
.btn-ghost:hover { background: var(--surface-2); }

.field { display: flex; flex-direction: column; gap: 0.375rem; }
.label { font-size: 0.875rem; font-weight: 550; }
.hint { font-size: 0.75rem; color: var(--muted); }
.input, .textarea { width: 100%; padding: 0 0.75rem; height: 2.5rem; border: 1px solid var(--line); border-radius: var(--radius-control); background: var(--surface); color: var(--ink); font: inherit; font-size: 0.875rem; }
.textarea { height: auto; min-height: 6rem; padding: 0.5rem 0.75rem; }
.input:focus, .textarea:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.input[aria-invalid="true"] { border-color: var(--danger); }

.badge { display: inline-flex; align-items: center; padding: 0.125rem 0.625rem; border-radius: 999px; font-size: 0.75rem; font-weight: 550; background: var(--surface-2); color: var(--muted); }
.badge-accent { background: var(--accent-soft); color: var(--accent); }

.alert { display: flex; gap: 0.75rem; padding: 1rem; border-radius: var(--radius); border: 1px solid color-mix(in srgb, var(--danger) 30%, transparent); background: color-mix(in srgb, var(--danger) 8%, transparent); font-size: 0.875rem; }
.alert-ok { border-color: color-mix(in srgb, var(--ok) 30%, transparent); background: color-mix(in srgb, var(--ok) 8%, transparent); }

.empty { display: flex; flex-direction: column; align-items: center; gap: 0.5rem; padding: 3rem 1.5rem; text-align: center; border: 1px dashed var(--line); border-radius: var(--radius); color: var(--muted); }

.table-wrap { width: 100%; overflow-x: auto; }
.table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
.table th { text-align: left; padding: 0.75rem 1rem; border-bottom: 1px solid var(--line); font-size: 0.875rem; font-weight: 550; color: var(--muted); }
.table td { padding: 0.75rem 1rem; border-bottom: 1px solid var(--line); }

.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }

${ASTRO_LAYOUT_CSS}
${ASTRO_DATA_CSS}`;

export const ASTRO_KIT_GUIDE = `CSS classes in src/styles/kit.css (already loaded by the Layout):
- Page frame: <div class="page"><header class="page-header"><div><h1 class="page-title">…</h1><p class="page-lead">…</p></div>…actions…</header>…</div>
- Layout helpers: stack (vertical gap), row (horizontal, wraps), muted, small, mono.
- card, card-title; btn with btn-primary | btn-secondary | btn-ghost.
- Forms: field > label.label + input.input (or textarea.textarea) + p.hint; aria-invalid="true" marks an error.
- badge, badge-accent; alert (error) and alert alert-ok; empty (empty state).
- Tables: div.table-wrap > table.table.
For colours in your own CSS use the variables, e.g. color: var(--muted); background: var(--surface).
${COPY_RULES}`;

export const ASTRO_LAYOUT_GUIDE = `Layout classes, also in kit.css:
- section (add section-muted or section-accent for a tinted band) > div.section-inner (add narrow or wide): one band of the page.
- split (add split-media-start to put the media first): text beside media, stacked on phones.
- prose: running text at a readable width.
- media with an <img> inside and a real alt; with no image yet, div.media.media-placeholder holding a short label the person replaces. Never invent image URLs.
A home or landing page can be sections inside the Layout instead of the page frame; the first section holds the h1.
${CONTENT_RULES}`;

export const ASTRO_DATA_GUIDE = `Data classes, also in kit.css:
- div.stat > span.stat-value + span.stat-label: a figure with what it counts.
- ul.name-row > li: names of partners or customers, as text.
${DATA_RULES}`;
