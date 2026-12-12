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
`;

export const ASTRO_KIT_GUIDE = `CSS classes in src/styles/kit.css (already loaded by the Layout):
- Page frame: <div class="page"><header class="page-header"><div><h1 class="page-title">…</h1><p class="page-lead">…</p></div>…actions…</header>…</div>
- Layout helpers: stack (vertical gap), row (horizontal, wraps), muted, small, mono.
- card, card-title; btn with btn-primary | btn-secondary | btn-ghost.
- Forms: field > label.label + input.input (or textarea.textarea) + p.hint; aria-invalid="true" marks an error.
- badge, badge-accent; alert (error) and alert alert-ok; empty (empty state).
- Tables: div.table-wrap > table.table.
For colours in your own CSS use the variables, e.g. color: var(--muted); background: var(--surface).`;
