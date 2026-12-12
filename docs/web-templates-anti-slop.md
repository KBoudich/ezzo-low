# Web templates without AI slop: research and proposal (2026-12-12)

Goal: a site the assistant builds in ezzo-low should not be recognisable as AI-made. This note covers what was found
(Tavily research plus reading the repositories themselves), what our own templates do today, and a plan in small,
measured steps that fit the rules in CLAUDE.md: no shell for the agent, cheap BYOK models, fonts bundled, packages only
through `package.json`, and a proposal saved only on Accept.

## 1. Where we stand: our default look is a known tell

Published lists of the looks that generated pages converge on include three of our four looks
(`packages/templates/src/design.ts`) or come close to them:

| Look | Ours | Published tell |
|---|---|---|
| **Studio** (the default) | paper `#f6f4ef`, burnt-orange accent `#c2410c` | Anthropic's `frontend-design` skill: "warm cream background (near #F4F1EA) … terracotta or warm-clay accent (near #D97757)" |
| **Midnight** | dark slate, indigo accent `#7c83ff` | The indigo/violet accent: Anthropic's frontend-design blog post ("purple gradients"), the Tailwind `bg-indigo-500` history, and impeccable's `ai-color-palette` rule |
| **Editorial** | off-white, serif headings, fine rules, 6px radius | `frontend-design` skill: "broadsheet-style layout with hairline rules … dense newspaper-like columns" (close, not exact) |
| Fresh | white, emerald accent, 16px radius | not listed; but one radius and one shadow on everything is the "SaaS-card kit" |

The kit also pushes toward the card tell: the guide offers `Page` and `Card*` as the only layout pieces, so every section
becomes a card.

**Detector baseline.** `npx impeccable detect --json` (impeccable's deterministic engine, no model, no key):

- On the four starters (`packages/templates/out/*/src`): 0 findings.
- On a planted page with the first-wave tells (Inter, violet gradient hero, gradient text, emoji icons, side-tab
  cards, bounce easing): it reports side-tab, gradient text, overused font and AI colour palette. So it works.
- On the one site the assistant built (`url-shortening`, Studio look, Astro): **0 findings** (a literal `[]`, no
  error). Its `theme.css` alone: also `[]`.
- The detector does read our formats. The same tells planted in a copy of that `index.astro` (gradient text) and in
  a `.tsx` written as Tailwind classes (`from-indigo-500 … bg-clip-text`, `rounded-2xl border-l-4`) were reported.
  It did **not** flag emoji used as icons or `backdrop-blur` cards.

So the linter catches the first wave of tells and misses the second wave, including our own default palette. A linter
is necessary but not enough. The look itself has to change, and the checks have to know about the look.

## 2. What the research found

**The tells come in two waves.** First wave: Inter or Roboto only, indigo/violet gradients, a centred hero with one
CTA, three identical feature cards with emoji or small icons, glass cards, `rgba(0,0,0,.1)` shadows, and the same
radius everywhere. The indigo has a traced origin: Tailwind UI's `bg-indigo-500` buttons, for which Adam Wathan
apologised in August 2025. Second wave (after the first was banned): cream plus serif plus terracotta; near-black plus
one acid-green or vermilion accent; the broadsheet look; and template chrome. Template chrome means all-caps eyebrows
over every heading, `A · B · C` meta strings, `WORD — fragment` labels, `#0B0B0B` instead of black, monospace small
labels, and `→` on every link. The cause is the same each time: with no decision made, the model returns the
statistical centre of its training data, and the shadcn defaults ship unchanged. One write-up puts it as "the absence
of decisions". Copy is part of it: "Supercharge your team's productivity" fits any product.

**The tools that work all do three things:**

1. **Direction before code.** A brief or token plan is written first and reviewed against the brief. Anthropic's skill
   asks for 4–6 named hex values, typefaces with roles, an ASCII layout and one principle, then "revise anything that
   reads like the generic default".
2. **A short list of named bans.** The list is specific, not "make it beautiful".
3. **A deterministic check after the build.** This is a linter or a real-browser render at several widths. Its
   failures are fixed, not argued with.

| Tool | Mechanism | Useful to us | Licence |
|---|---|---|---|
| [impeccable](https://github.com/pbakaus/impeccable) | Skill plus a standalone detector (Rust engine, `npx impeccable detect`, JSON, scans files or a URL) | **Yes: run the detector on the local server** | Apache-2.0 (NOTICE asks for attribution) |
| [taste-skill](https://github.com/Leonxlnx/taste-skill) | Deals a palette, a font pairing and one of 11 tested hero layouts; finish gate and copy linter in headless Chrome at 5 widths | The idea of *dealing* from a vetted set; the copy linter rules. Its fonts are Google Fonts, so they must be remapped to Fontsource | MIT |
| [Hallmark](https://github.com/Nutlope/hallmark) | Markdown skill: a 16-rule "Floor" that never ships, "Reflex" gates, 50 themes (≤8 KB each), `sloplint` at 8 widths, `--before/--kept` for redesigns | The Floor/Reflex split; `--kept` (a restyle must not drop a link, field or handler) fits our Look picker | MIT |
| [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | Local BM25 search over 80 styles, 192 palettes, 74 font pairings, with anti-patterns per product type | A source of data for the look library (pick by product type) | MIT; one bundled subskill has mixed MIT/Apache texts (issue #544), so do not vendor it |
| [awesome-design-md](https://github.com/VoltAgent/awesome-design-md) | `DESIGN.md` files in a 9-section format | **The format only**, not the brand files. Copying Stripe's or Linear's look into a user's site is an impersonation and trademark risk | MIT |
| [Motion Design Skill](https://github.com/LottieFiles/motion-design-skill) | Timing and easing tables, motion personalities, choreography rules | Motion tokens (durations, curves) as numbers | MIT |
| [GSAP](https://github.com/greensock/GSAP) | Animation library, free with all plugins since 2025 | Opt-in only, see §4 | Proprietary "No Charge" licence |
| Motion (framer-motion) | React animation, `useReducedMotion()` | Default for React templates | MIT |
| Lenis | Smooth scroll; respects reduced motion by default from 1.3.26 | Opt-in | MIT |

**How the builders do it.**

- **v0** stores a design system as a "skill" and applies tokens to the shadcn theme before generating.
- **Lovable** keeps a `.lovable/design-system.json` with rules rendered from it and read on every generation.
- **bolt.new** has Plan Mode and pre-loaded design systems. Its own sample prompt still asks for a blue-to-purple
  gradient hero.

None of the three checks the output.

**Detection beyond lint.** A vision-model critique loop works: capture at 375, 768 and 1440 px, then critique against
a rubric file with ranked findings, then fix tokens rather than pixels. Critique and fix must be separate steps.
UI-Bench (300 sites, 4,000+ expert pairwise judgments) found that image metrics such as CLIP and FID rank design
badly. So human or model pairwise judgment is the real eval; automated scores are diagnostics.

**Motion, as of December 2026.** CSS scroll-driven animations are Baseline (Chromium 115, Safari 26, Firefox 159).
View Transitions work across documents in Chrome 126+ and Safari 18.2+. Firefox 162 (8 Dec 2026) is reported to add
them; that is one source, not checked against the release notes. For reduced motion, the correct reset uses
`animation-duration: .01ms` (not `animation: none`, which breaks `animationend`), `animation-iteration-count: 1` and
`scroll-behavior: auto`. Scroll-driven animations also need **`animation-timeline: none`**, or the compositor keeps
driving them. Reduced motion means less movement, not no feedback: spinners stay.

## 3. The list you sent, sorted

| Keep as a dependency or tool | Borrow the ideas, write our own | Out of scope for web templates |
|---|---|---|
| impeccable detector (server side), Motion, Fontsource (already), Lenis (opt-in) | taste-skill (dealing, copy lint), Hallmark (Floor/Reflex, `--kept`), UI UX Pro Max (palette and pairing data, rewritten), awesome-design-md (format), Motion Design Skill (tokens), frontend-design (direction step, tells) | **Video and film tools:** Motionmaxxing, mg-styles-15, Cinetic, Remotion, HyperFrames, EffectCraft, Huashu Art Motion, Reanimate. **Heavy 3D:** Three.js, three.quarks, react-postprocessing (an opt-in "3D hero" recipe later at most, never a default). **Input tools:** Open Design, screenshot-to-code, Figma-Context-MCP (see D7) |

Tweakpane (MIT) is a possible control panel for the "tune the look" sliders in the designer (D6). It is not needed in
the templates.

## 4. Proposal: art direction as data, checked by the server

The idea in one line: **a site's look is a decision recorded in a file, made from the subject before any code, and
checked by the server after every Accept.** No skill gets pasted into the prompt (too long for cheap models). The
agent gets a short brief and a short ban list, and the server does the checking.

### D0. Measure first (extends `frontend-eval`)

- After each case, run the slop checks (D4) on the proposal and record the counts per rule beside build/runtime.
- Add 3 design cases with different subjects (a bakery, a dev tool, a non-profit). Also record whether two runs pick
  different looks: sameness across subjects is itself the tell.
- Optional, costs money: a pairwise judge (two sites, which looks less generic and why) on a strong model, run by
  hand, never in `check`.
- Acceptance: a baseline table in this doc for Haiku 5.5 and DeepSeek v4.1 flash, the two models in the last evals.

### D1. Replace the looks with a library, and deal one from the subject

- Retire Studio's cream and terracotta, and Midnight's indigo, as defaults. Keep them in the library only with the
  accent moved off the tell hues. Old sites keep their file; the Look picker offers the new ones.
- About 16–24 looks, each a small record in `design.ts`:
  - palette (5–6 named colours with roles),
  - a Fontsource pairing taken from a list that **excludes** the overused faces (Inter, Roboto, Geist, Space Grotesk,
    Plus Jakarta Sans, Fraunces, per impeccable's list),
  - radius **by level** (control, card, section), not one value,
  - shadow style, density, and
  - `fitsFor` tags (food, finance, dev tools, health, culture …).
  - Seeds: UI UX Pro Max's data and Hallmark's themes, both MIT, rewritten as our records with credit.
- **Deal, don't default.** When a site is created, pick the 3 looks whose tags best match the stack's subject and
  offer them as the Look choice, with a preview swatch. This is taste-skill's and Hallmark's mechanism: the model
  never sees an empty slot it fills with the average.
- A unit test fails if any look's accent is within a small colour distance of a listed tell hue. Same idea as the
  "no hardcoded prices" rule: a known-bad value cannot come back.

### D2. A design brief per site: `DESIGN.md`, short

- Next to `theme.css`, write `DESIGN.md` in a cut-down awesome-design-md format, about 40 lines:
  - theme and mood,
  - colours with roles,
  - type scale,
  - radius and elevation per level,
  - layout principle (alignment, grid),
  - **one signature element** (the one bold thing),
  - do and don't, and
  - motion tokens.
- `PLAN_RULES` changes its free-text `Look:` line to: the chosen look id, the signature element in one line, and the
  hero form (headline, image, live demo, form). These are three short answers a cheap model can give.
- On the first build the agent writes `DESIGN.md` from the plan. Later turns read it (it is one small file) instead of
  reinventing the look. "Make it warmer" stays a change to `theme.css` plus one line of `DESIGN.md`.
- Locked or writable: writable, so the person and the agent can evolve it. The server reads it in D4.

### D3. The ban list in the kit guide (≤ 12 lines, measured)

Added to every template's `kit.guide`. Each line is a concrete ban the server can check, not an adjective:

1. No gradient text, no purple, violet or indigo gradients, no glass or blurred cards.
2. Not every section is a card: use `Section`, `Split`, `Prose` and `Stat` for content, and cards only for things
   that are repeated items.
3. No emoji as icons; use lucide.
4. No all-caps eyebrow above every heading, no `01 / 02 / 03` unless it is a real sequence, no `→` on every link.
5. One accent colour; text and buttons meet contrast (4.5:1 for text).
6. Copy says what this product does for this person: no "supercharge", "unlock", "seamless", "next-level", and no
   invented numbers, logos or testimonials (PRODUCT.md already forbids fabricated evidence).
7. One orchestrated entrance at most; no fade-up on every section.
8. Headings: no single accented word.

Each line must survive a `frontend-eval` run on the cheap models before it ships (CLAUDE.md rule). Lines a model
ignores move to the server check (D4) instead of growing the prompt.

### D4. A server-side slop check that feeds self-heal

- After an Accept, the local server runs, on the site folder:
  - **impeccable's detector** (Apache-2.0; pin the version; call the binary, do not vendor its rules; attribution in
    our NOTICE). It catches the first-wave tells and general quality issues.
  - **Our own look checks**, which the detector misses:
    - The accent and background against the tell hues.
    - Fonts against the overused list, including through CSS variables.
    - Emoji used as icons and `backdrop-blur` / glass cards (checked: the detector reports neither).
    - Card count against section count.
    - Banned copy words and invented-stat patterns in the JSX/Astro text.
    - `prefers-reduced-motion` present whenever motion is used, and `animation-timeline: none` inside it.
- Findings fall into two classes, after Hallmark:
  - **Floor:** contrast, focus visible, reduced motion, invented facts, broken phone width. These go to the V3
    self-heal loop exactly like preview errors: shown, one proposal per round, needs Accept, at most 2 rounds.
  - **Taste:** everything else. Shown as a "Design notes" list with a "Fix these" button. Never automatic, because
    the person's brief wins ("the brief's own words win, even when it asks for one of these looks").
- No shell for the agent: the server runs the check; the agent only receives the findings as untrusted data, like
  preview errors.
- Redesign safety (Hallmark's `--kept`): when the Look picker or a "restyle" proposal changes a page, check that every
  link, form field, handler and API call that was there is still there before offering Accept.

### D5. Motion layer, CSS first

- **Motion tokens** in `theme.css`:
  - durations: `--dur-fast` .15s, `--dur-ui` .25s, `--dur-enter` .5s;
  - curves: `--ease-out` decelerating, `--ease-in` accelerating, no bounce.
  - Exits run at about half the entrance time; stagger at most 6 items.
  - These are taken from the LottieFiles skill and the kinomo rules, written as numbers so a cheap model does not
    guess.
- **A reduced-motion block in every `theme.css`**, with the correct reset from §2 including
  `animation-timeline: none`. It is checked by D4 and covered by a unit test on `themeCss()`.
- **React templates:** `motion` (MIT) preinstalled, plus two kit pieces, `Reveal` (one orchestrated entrance,
  reduced-motion aware through `useReducedMotion`) and `Presence` (enter/exit for dialogs and toasts). The guide
  says "use these, not your own".
- **Astro:** CSS scroll-driven `view()` reveals and cross-document View Transitions (`@view-transition`), both
  progressive enhancement with no JavaScript. This matches Astro's static-first nature.
- **GSAP:** not in the templates. Its licence permits AI-written GSAP code on any site (its FAQ: AI-generated code
  "is not a Prohibited Use"). It prohibits GSAP in tools that let users build animations visually without code in
  competition with Webflow. ezzo-low is a visual builder, so we stay clear of that line: **no GSAP-driven visual
  animation editor in the designer, ever.** If a person asks for GSAP, the agent may add it through `package.json`
  like any package.
- **Lenis:** opt-in recipe for long marketing pages only; it respects reduced motion by default.

### D6. A kit that is not only cards

- Add layout pieces to the React kit and the Astro classes:
  - `Section` (with tone and width),
  - `Split` (text plus media, either side),
  - `Prose` (measured line length, under 75 characters),
  - `Stat` (number plus label, only with real data from the API),
  - `Media` (image with aspect ratio and a real alt text), and
  - `Marquee` or `LogoRow`, only fed by real data.
- **Hero anatomies** as named recipes the plan turn chooses from (taste-skill deals 11; start with 5): headline-only,
  split with media, form-first (the url-shortener's case: the form *is* the hero), live data, and full-bleed image.
- Images: no invented brand logos and no fake people. Offer a set of openly licensed photos per subject later
  (Hallmark ships 755; check each licence before bundling) and otherwise use a neutral placeholder the person
  replaces.
- Optional, in the designer: a "Tune the look" panel (Tweakpane or our own plain-CSS sliders) for accent hue, radius,
  density and motion intensity. It writes `theme.css` as a proposal with a diff, as the Look picker does today.

### D7. Later: reference in, critique out (uses what we have)

- **Reference to brief:** `vision.ts` already reads diagram images for import. The same path can read a screenshot or
  a URL the person likes and write a `DESIGN.md` (tokens, type, layout principle) from it, not a copy of the page.
  This is screenshot-to-code's idea, limited to the brief.
- **Vision critique:** when the person's model accepts images, an optional "Critique" button renders the preview at
  375, 768 and 1440 px and asks for ranked findings against `DESIGN.md` and the ban list. Separate from fixing. It
  costs the person tokens, so it is never automatic.
- Figma-Context-MCP: only if Figma import is asked for. Not part of this work.

## 5. Order of work

| Step | What | Done when |
|---|---|---|
| D0 | Slop counts and 3 subject cases in `frontend-eval` | **Done**: baseline in §5a |
| D1 | Look library (16+), tell-distance test, deal 3 by subject | **Done**: 18 looks; the tell test catches the old Studio, Midnight and `#6366f1` |
| D5a | Motion tokens and the reduced-motion block in `themeCss()` | **Done**: unit tests; a real Astro build keeps it |
| D5b | Motion pieces: one entrance, scroll reveals, view transitions (§5g) | **Done**: 9/9 written pages use one `reveal` and at most two scroll reveals; overuse 0, missing reduced motion 0 |
| D3 | Ban list in `kit.guide` | **Done** (three lines, §5c): eyebrows, dashes and invented facts drop; build pass rate unchanged. The other lines measured zero and moved to D4 |
| D2 | The plan turn names the site's real look (§5f) | **Done**: plans contradicting the look 7/12 → 0/12, theme rewritten 0/12. `DESIGN.md` and hero recipes deferred by measurement |
| D4 | Design notes after Accept, "Fix these" as one proposal (§5e, §5i) | **Done**: the fix case passes 6/6. impeccable on the server, the automatic Floor loop and `--kept` stay deferred, with the evidence in §5i |
| D6 | Layout pieces, data pieces (§5b, §5h) | **Done**: every design page uses the layout pieces; `Stat`/`NameRow` used only with data (1 page, from the API), invented-stat and invented-names 0. Hero recipes and `Marquee` not built: measured not needed |
| D7 | Reference to `DESIGN.md`, optional critique | **Deferred by decision** (§5i): on request only; reopen triggers listed |

D0, D1 and D5a do not touch prompts and can go first. D3 and D2 change prompts, so each needs a cheap-model eval
before it is trusted.

## 5a. Built (2026-12-12): D0, D1, D5a

- **D1 – looks.** `design.ts` now has 18 looks, each with tags and its own fonts (Fontsource 5.3.0, none from the
  overused list).
  - Studio and Midnight were retuned off their tells:
    - **Studio:** cool grey-white with a teal accent, Instrument Sans.
    - **Midnight:** blue-green night with a sky-blue accent, Onest.
  - The in-between colours (second surface, lines, soft accent) are mixed from the main ones with `color-mix`, so a
    person edits fewer values.
  - Cards and controls have separate radii (`--radius`, `--radius-control`); the kits' buttons and inputs use the
    second one.
  - `TELLS` describes the tells as OKLCH regions, not single colours, because every near-white background is "near"
    cream by distance:
    - indigo, violet or purple accent,
    - terracotta or clay accent,
    - warm cream background,
    - tinted near-black background,
    - acid green or vermilion on dark,
    - cyan on dark.
  - Tests hold every look to: no tell; WCAG contrast (ink ≥ 7, muted, danger and ok ≥ 4.5 on background and
    surface, accent ≥ 3); no overused face. The tell test catches the old Studio, the old Midnight and Tailwind's
    `#6366f1`.
  - `dealLooks(subject)` ranks the looks by tags matched in the stack's and site's names. Ties are broken by a hash of
    the subject, so names with no match still spread over the library.
  - The sync seeds a **new** site in the first dealt look. Existing sites keep their theme file.
  - The workbench's Look picker shows the 3 dealt looks first ("Suggested for this site").
- **D5a – motion.** Every theme file has:
  - motion values (`--dur-fast` 150ms, `--dur-ui` 250ms, `--dur-enter` 500ms, `--ease-out`, `--ease-in`,
    `--ease-in-out`; no bounce),
  - a reduced-motion block: durations 0.01ms, delays 0, one iteration, `animation-timeline: auto`, transitions and
    view transitions covered.
  - `auto` was chosen over `none`: with `none` the animation becomes inactive, and an element whose resting style is
    hidden would stay hidden. With `auto` it finishes at once in its end state.
  - The kit's spinner opts out with `data-motion="essential"`.
  - The kit's table headers lost their tracked capitals (sentence case), so the starters pass our own eyebrow check.
  - Checked in a real `astro build`: the built CSS keeps the block, the variables and the bundled `.woff2` files.
- **No prompt text changed.** The kits use the new variables (`--radius-control`, `--dur-*`, `--ease-*`) inside their
  own components, but the model is not told about them yet, because a site made before today has a theme without
  them. Telling the model belongs in D3/D6, with `var()` fallbacks and a full eval.
- **Checked:** `bun run check` passes, and `check:build` builds all four starters for real (Next type-checks). A sync
  test seeds a bakery stack's new site in Crumb and checks that it stays managed and blank, so the plan step still
  runs.
- **D0 – measure.** `packages/templates/src/slop.ts` holds the static checks (gradient text, violet gradient, glass,
  emoji icons, hype copy, invented stats, hard-coded colour, overused font, caps eyebrow, arrows, missing reduced
  motion). The starters have none; a planted page trips them all.
  - `frontend-eval` adds a slop column per row: ours plus impeccable's detector, pinned at 4.13.11, `IMPECCABLE=0`
    to skip. The column is never a failure.
  - Three design cases, a bakery, a dev tool and a non-profit, each start in the look dealt for its subject.
  - `DRY=1` proves both checks fire.

**Baseline (2026-12-12, React + Vite, `RUNS=2`, the three design cases).**

| Model | Passed | Our checks | impeccable | By rule |
|---|---|---|---|---|
| Haiku 5.5 | 5/6: one non-profit page did not build (it no longer exported `App`), a failure that has nothing to do with design | 14 | 0 | card-sections 12, invented-detail 2 |
| DeepSeek v4.1 flash | 6/6 | 30 | 0 | card-sections 24, invented-detail 5, caps-eyebrow 1 |

- The dealt looks were crumb (bakery), signal (dev tool) and grove (non-profit), so the three subjects no longer
  share one look.
- **What this says:**
  - The first-wave tells are already gone: no gradients, no violet, no emoji, no hype copy, 0 detector findings.
    This was measured after D1 with no run before it, so it does not say whether the looks or the kit cause it.
  - What is left is **structural**. 12 of 12 pages are `Page` plus a 3-column grid of `Card`s, the "SaaS-card kit"
    tell.
  - The bakery and non-profit pages **invent addresses and phone numbers** ("12 Mill Street").
- The first scoring missed both. `card-sections` and `invented-detail` were added after reading the pages; the
  numbers above come from re-scoring the saved outputs, with no new model calls.
- **So the next steps that matter:**
  - **D6:** layout pieces other than `Card`, plus hero recipes. The kit guide offers only `Page` and `Card` today.
  - **D3's line 2:** cards only for repeated items.
  - **A line on not inventing contact details** (use a clear placeholder the person fills in).
  - A ban list aimed at gradients would change nothing that was measured.

## 5b. Built (2026-12-12): D6, first slice

- **Layout pieces.**
  - **React kit:** a new file, `src/components/ui/layout.tsx`, with:
    - `Section` (a full-width band with a tone and a width),
    - `Split` (text beside media, stacked on phones),
    - `Prose` (text at 65ch),
    - `Media` (an image at a fixed shape; with no `src`, a dashed placeholder labelled with its alt text).
  - **Astro kit:** the same pieces as classes at the end of `kit.css`.
  - All of them hold no state, so Next.js server pages can use them.
- **Two guide lines**, sent only together with the layout pieces, so their effect can be traced to them:
  - Use cards only for repeated items.
  - Never invent addresses, phone numbers, emails or opening hours; write a marked placeholder instead.
  - The rest of D3's ban list is not added yet.
- **Older sites.** The model is told about the pieces only when the site has them (`hasLayout`: the file holds its
  marker).
  - Otherwise a site made before today would be told to import a file it lacks, and its build would break.
  - For such sites the workbench shows **Update the design kit**:
    - `kitUpgrade` adds the missing file (React) or appends the classes to `kit.css` (Astro).
    - The change is shown as a proposal to accept.
  - Tests cover both template kinds and both kinds of instructions.
- **Left out on purpose:**
  - `Stat`, `LogoRow` and `Marquee` invite the invented numbers and logos just measured.
  - `Reveal` and Motion need a client component and a new package in three templates.
  - Hero recipes belong with the plan turn (D2).
- **Eval:** a new "layout pages" column counts the written pages that use `Section`, `Split` or `Prose`.
- **Checked:**
  - `bun run check` passes, with 1207 tests.
  - `check:build` builds all four starters for real.
  - `DRY=1` gives slop 0 in the starter, and the planted page is still caught.

**After D6 (2026-12-12, same configuration as the baseline: React + Vite, `RUNS=2`, the three design cases).**

| Model | Passed | Our checks (baseline) | impeccable | By rule | Pages using layout pieces |
|---|---|---|---|---|---|
| Haiku 5.5 | 5/6: one bakery page did not build (no `App` export, the same failure as in the baseline; it wrote the page without reading it first) | 3 (14) | 0 | card-sections 3 | 6/6 |
| DeepSeek v4.1 flash | 6/6 | 16 (30) | 0 | card-sections 14, caps-eyebrow 2 | 6/6 |

- **Invented addresses and phone numbers:** gone. invented-detail went from 2 and 5 to 0 for both models.
- **Pages built only from cards:** gone. Every page now has sections and a split.
  - The remaining card-sections findings are grids of 3 to 5 cards inside a section, mostly the dev tool's and the
    non-profit's "what we offer" lists.
  - Some of these are what the guide allows (repeated items), so the rule now over-counts somewhat. DeepSeek uses
    them more than Haiku.
- **No regression on the other cases.**
  - Every case once on Haiku: 15/15 passed, slop 3 in total.
  - The app-screen cases still use `Page` and no layout pieces, which is right for screens.
- **Next:**
  - D3's remaining lines, each measured the same way.
  - Making card-sections tell a list of items from a page of cards.
  - D2 with hero recipes.

## 5c. Built (2026-12-12): D3, the ban list, triaged

- **Triage first.** Each of the 8 planned lines was held against the 12 pages the models wrote after D6.
  - **Lines 1, 3, 5 and 7 measured zero:** gradients, violet, glass, emoji, hype words, a second accent, entrance
    motion. Per the rule above, they move to the server check (D4) instead of growing the prompt.
  - **Line 8 (an accented word in a heading):** 0 of 12 pages. Also moved to D4.
  - **Line 2 (cards) and the contact half of line 6:** already shipped in D6.
  - **What the pages still did, and no check saw:**
    - a small label straight above the h1, in sentence case ("Neighbourhood bakery", "For developers"): 10 of 12
      pages;
    - em dashes in the copy: 4 of DeepSeek's 6 pages;
    - facts nobody gave, which moved out of the contact fields into the prose ("the corner with the red awning",
      "Registered non-profit", "Pickups across the region", a click count the backend does not offer): 5 of
      DeepSeek's 6 pages, by hand count.
- **Detectors before lines.** Two rules were added to `slop.ts`:
  - `hero-eyebrow`: a short element straight before `<h1`, in any case.
  - `em-dash`: dashes in copy; comments and a lone dash (an empty table cell) do not count.
  - The saved D6 output was re-scored with them, with no new calls, to give the "before" column.
  - Invented facts have no rule; they were counted by reading the pages, and are marked as a hand count.
- **Three lines** in `COPY_RULES`, sent to every site that has the kit (they name no kit piece):
  1. Start the page with its heading: no label, badge or tagline above the h1.
  2. Plain sentences, without em dashes.
  3. State only facts the request or the backend gives. Anything else about the business (where it is, what it is
     registered as, areas served, reply times, features the backend lacks) becomes a marked placeholder. This line
     absorbs D6's contact-details line.

**After D3 (2026-12-12, same configuration: React + Vite, `RUNS=2`, the three design cases). Pages with the tell,
before (D6 output, re-scored) → after.**

| Model | Passed | Hero eyebrow | Em dash | Invented facts (hand count) | Card-sections | Our checks total |
|---|---|---|---|---|---|---|
| Haiku 5.5 | 5/6 → 6/6 | 5/6 → 1/6 | 0/6 → 0/6 | 0/6 → 1/6 | 1/6 → **4/6** | 8 → 14 |
| DeepSeek v4.1 flash | 6/6 → 6/6 | 5/6 → 0/6 | 4/6 → 0/6 | 5/6 → 1/6 | 4/6 → 0/6 | 30 → 2 |

- **The three lines work** on both models.
  - The one invented fact left on each: DeepSeek's "nobody is paid, the books are never sold"; Haiku's "we work with
    the schools to find out which books they need".
  - impeccable still finds 0.
- **Haiku's card-sections went up**, from 1 to 4 pages. These are not invented content:
  - the bakery puts "Opening hours" and "Find us" in cards, which is a real sections-as-cards tell;
  - the dev tool and the non-profit write out 3–4 feature or step cards, which is close to what the guide allows.
  - With 6 pages per model this may be noise. It may also be a side effect of the heading line, since the hero lost
    its label but nothing replaced it. Not tuned here.
- **A new tell the lines caused: instructions to the owner in the visitor's copy.**
  - DeepSeek: "This list is a starting point. Edit it to match what you actually bake." "Our times are not filled in
    yet."
  - Haiku: whole sentences as placeholders: "[One or two sentences about the bakery and how it started.]"
  - Both are better than invented facts, but they are a tell of their own.
  - **Next:**
    - say that placeholders are short bracketed values, never notes to the owner;
    - a rule that finds "edit this", "replace these", "not filled in" in copy.
- **No regression.**
  - Every case once on Haiku: 15/15 passed.
  - The only finding outside the design cases was an em dash in an empty table cell; the rule now ignores a lone
    dash.

## 5d. Built (2026-12-12): placeholders for visitors, not notes to the owner

- **The detector came first.** `owner-note` finds copy written to the owner:
  - phrases: "edit it", "replace these times", "not filled in", "a starting point", "before you publish", "your real
    hours";
  - placeholders that describe what to write: "[One or two sentences about the bakery]".
  - Short placeholders ("[Your address]") and ordinary copy ("on your own hours") do not count.
  - Re-scoring the saved outputs, before the line:
    - D3: 2/6 pages for each model.
    - D6: DeepSeek 2/6. DeepSeek already did this before D3; D3 made Haiku start.
- **The line:**
  - Placeholders are short values in brackets ("[Your address]", "[Opening hours]").
  - Every line is written for visitors: no note to the owner, and no placeholder that describes what to write
    (leave that part out).

**After (2026-12-12, same configuration: React + Vite, `RUNS=2`, the three design cases). Pages with the tell,
D3 → now.**

| Model | Passed | Owner note | Hero eyebrow | Em dash | Invented facts (hand count) | Card-sections | Our checks total |
|---|---|---|---|---|---|---|---|
| Haiku 5.5 | 6/6 → 6/6 | 2/6 → 0/6 | 1/6 → 0/6 | 0/6 → 0/6 | 1/6 → 0/6 | 4/6 → 0/6 | 14 → 0 |
| DeepSeek v4.1 flash | 6/6 → 6/6 | 2/6 → 0/6 | 0/6 → 0/6 | 0/6 → 0/6 | 1/6 → 1/6 | 0/6 → 1/6 | 2 → 4 |

- **impeccable still finds 0.**
- **From the D0 baseline to here,** on the same cases and models, our checks went:
  - Haiku: 14 → 0.
  - DeepSeek: 30 → 4.
  - Every page now uses the layout pieces.
- **Haiku's card-sections went 1/6 → 4/6 → 0/6 over three runs,** with no card-related change in the last one. So
  last round's rise was most likely noise. Six pages per model cannot tell a change of one or two pages from chance.
- **What is left:**
  - DeepSeek's "Open six days a week" (an invented fact, by hand count).
  - One caps eyebrow on a section.
  - One page of three literal cards.
  - Haiku's "[Donation guidelines, such as accepted age ranges and formats]", a describing placeholder the rule does
    not catch (it names no "sentence", "line" or "about").
- **No regression.** Every case once on Haiku: 15/15 passed. The only findings were in the design cases (a hero
  eyebrow and card-sections on two pages).
- **Next:**
  - More runs or more subjects before trusting differences of one page.
  - D4, the server-side check, to take over the zero-measured lines.
  - D2, the per-site `DESIGN.md` and hero recipes.

## 5e. Built (2026-12-12): D4, first slice, design notes in the workbench

- **Triage first, as for D3.** Two parts of D4 as specified aim at things that measured zero. Both are deferred.
  - **impeccable on the server.** It found 0 issues on all 36 design pages across four paid runs. Running it would
    mean a server subprocess and `npx` fetching from npm when the person accepts a change. It comes back when it
    first fires in the eval.
  - **An automatic Floor loop.** Today it could never fire:
    - `no-reduced-motion` cannot fire on a kit site, because every kit theme has the block;
    - contrast, visible focus and phone width have no check;
    - `invented-detail` has been 0 since D6.

    An automatic chain would spend the person's tokens without asking, for nothing.
  - **`--kept` on restyle.** The Look picker touches only the theme, fonts and `package.json`, so there is nothing
    for it to protect yet. It belongs with a future restyle proposal.
- **What is built:**
  - **The notes.** After the person accepts an assistant proposal, the workbench runs our checks in the browser on
    the files that proposal wrote (`changeNotes`).
    - Only those files are checked, so earlier pages and the person's own edits are not flagged again, and the
      brief's words still win.
    - A site without the kit gets no notes: it styles with its own colours.
    - A site without the layout pieces is not told to use them.
  - **What a note looks like.** Each finding becomes one plain sentence that says what is wrong and what to do
    instead (`designNotes`). The person sees the sentence, the files, and two buttons:
    - **Fix these** sends one request, `designFixRequest`. It comes back as an ordinary proposal that needs Accept.
    - **Dismiss** clears the notes.
  - **What the request carries:** only our own sentences, file names (stripped of quotes and brackets) and counts,
    never text from the page. So it has no injection surface. A test plants an order in a page and checks that it
    does not reach the request.
  - **Kept apart from the preview-error self-heal.** Notes never enter `nextHeal`. Any send clears them.
- **The request is a prompt, so it was measured.**
  - The `design-fix` case (React templates) starts from a bakery page using the kit, with:
    - a label above the h1,
    - three sections boxed as cards,
    - an em dash,
    - two notes to the owner.
  - It sends the exact text the button sends, and passes only if the page builds with none of those findings left.

**Result (2026-12-12, React + Vite, `RUNS=3`).**

| Model | Passed | Notes left | Uses the layout pieces | Content kept | Edits or rewrite |
|---|---|---|---|---|---|
| Haiku 5.5 | 3/3 | 0 | 3/3 | 3/3 | rewrite 3/3 |
| DeepSeek v4.1 flash | 3/3 | 0 | 3/3 | 3/3 (one reworded "[Opening hours]" to "[Your opening hours]") | rewrite 3/3 |

- Both models **rewrote the whole page** despite "with edits". On a 25-line page whose structure changes (cards to
  sections) a rewrite is reasonable, and the content survived each time. Not tuned.
- **Not covered yet:**
  - The notes panel has no browser test; it is a few lines over the tested `changeNotes`.
  - The fix case does not run on Astro, because its page is React.

## 5f. Built (2026-12-12): D2, measured down to one line

- **What D2 was for, checked against the pages first:**
  - **Different looks per subject:** D1's dealing already does it (crumb, signal, grove).
  - **Hero variety:** the hero already follows the subject. The dev tool opened with its form 11 of 12 times; the
    bakery and the non-profit mostly with text beside an image (rough classifier, indicative).
  - **`DESIGN.md`** would fix "later turns reinvent the look", which no case has shown. It is deferred, and
    reopened if a follow-up case shows drift.
- **The real gap: every design case skipped the plan turn,** and every new site goes through it.
  - The plan turn has no tools, so it cannot see the theme, yet it was asked for "colours, mood, density".
  - The eval now runs that path: `design-*-planned` sends the plan turn, then `buildRequest(plan)`.
    `buildRequest` and `changeRequest` moved into `@ezzo-low/ai`, so the eval and the designer send the same text.
  - Each row reports whether the build rewrote the theme, and with which tells.
- **Baseline** (`RUNS=2`, both models): all 12 built.
  - Theme rewritten 0/12. Slop is card-sections only: 6 for Haiku, 7 for DeepSeek.
  - **But 7 of 12 plans described colours the site does not have:** "cream and soft brown" for Crumb (blush white
    and cherry red), "warm, cream background" for Grove (pale sage and moss).
  - The build ignored those words, but the person confirms that plan and then sees a different page.
- **The line:** `planRules(look)`. The Look line now says the look is already set, names it with its description,
  forbids choosing colours or fonts, and asks how the page uses it. A site without a library look keeps the old
  line. Tests cover both cases.
- **After** (`RUNS=2`, both models, plus `page-plan` and `planned-build`):
  - Plans naming or matching the real look: 12/12. Plans contradicting it: 0/12.
  - Theme rewritten 0/12.
  - Passed 19/20. The miss was one DeepSeek build turn that proposed nothing after 5 calls; rerun twice it passed
    both times, so it is not attributed to the change.

## 5g. Built (2026-12-12): D5b, motion pieces in the theme

- **Pure CSS in `theme.css` (`MOTION_CSS`), not components and not a package.** Every template gets them, including
  Next.js server pages; there is no client boundary and nothing to install.
  - `@keyframes reveal` has only a `from`. The resting style is the visible one, so with no animation (an old
    theme, reduced motion, an unsupported browser) the content simply shows.
  - `.reveal`: one entrance on load, on the motion values (`--dur-enter`, `--ease-out`).
  - `.reveal-on-scroll`: only inside `@supports (animation-timeline: view())`.
  - Cross-document view transitions: only inside `prefers-reduced-motion: no-preference`.
  - The existing reduced-motion reset comes after them and ends any animation in its end state.
- **Gated like the layout pieces.** The model is told about them only when the theme has them (`hasMotion`). "Update
  the design kit" appends them to an older theme, once. The guide line: `reveal` on the one block that enters when
  the page opens, `reveal-on-scroll` on at most two later blocks, nothing else animates on entry, no animation
  libraries.
- **Detector first:** `entrance-overuse` counts:
  - more than one `reveal`,
  - more than two scroll reveals,
  - hand-made fade, slide and `animate-in` entrances.
- **Builds:** `check:build` built all four starters for real (React + Vite, React Router, Astro, Next.js, which
  type-checks) after the motion change, and again after the data pieces.
- **Changed from the plan:** no `Reveal` or `Presence` components and no `motion` package. Classes do the same with
  no client code. The kit has no dialog or toast to give enter and exit motion to.
- **Measured** (React + Vite, the three design cases, `RUNS=2`, both models):
  - Every written page used exactly one `reveal` and 0–2 scroll reveals.
  - entrance-overuse 0, no-reduced-motion 0, impeccable 0.
  - Haiku's card-sections were 3 pages of 6 (0 in the previous run; this count has moved between 0 and 4 with no
    card-related change, see §5d).
- **A failure that is not motion.** DeepSeek wrote nothing on 3 of 6 design pages. The A/B option
  `GUIDE_OFF=motion,data` showed it is not the new lines:
  - with both guides off: 2 of 9 runs failed;
  - with motion on: 1 of 9;
  - with everything on: 1 of 9.

  The rows now keep what the model tried (`tried`). DeepSeek sends `{"path": "src/App.tsx"}` with no contents or
  edits, again and again. The refusal said only "a file without a path and either contents or edits". It now says
  which file came with neither and what to send instead (measured in §5h).

## 5h. Built (2026-12-13): the rest of D6, and a fix for split tool calls

- **Data pieces**, gated like the others (`hasData`, appended by "Update the design kit"):
  - React: `src/components/ui/data.tsx` with:
    - `Stat({ value, label })`;
    - `NameRow({ names, label? })`: partner or customer names as text, so there are never logos nobody supplied.
  - Astro: `.stat`, `.stat-value`, `.stat-label` and `.name-row` classes.
  - The guide: values come from the backend's response or the person's request, and names only from the person.
    Never type in a figure, a customer or a logo; leave the piece out when there is no such data.
- **Detectors first:**
  - `invented-stat` now also counts a `Stat` whose value is typed in (a quoted or literal number), and an Astro
    `stat-value` that starts with a digit.
  - `invented-names` counts "trusted by", "as seen in" and similar lines, and literal name lists in `NameRow` or
    `.name-row`.
  - Re-scoring the latest saved pages gave 0 for both before the pieces existed.
- **Measured.** Every case once on both models, plus the design cases on DeepSeek ×4: 37 written pages.
  - One page used `Stat`, twice, both values computed from the API response (`rows.length`, a total).
  - No `NameRow`. invented-stat 0, invented-names 0.
  - Haiku passed 19/19 with all of today's guides on.
- **Known limit:** the checks cannot see the request.
  - A page that rightly writes figures or names the person supplied is still flagged.
  - The note's sentence ends "keep a figure (or names) my request gave", so "Fix these" leaves supplied data in
    place, and nothing changes without Accept.
- **Not built:**
  - **Hero recipes:** the hero already follows the subject (§5f).
  - **`Marquee`:** a moving row of names is the logo wall the rules forbid.
- **The DeepSeek failures** (see §5g) are a tool-call shape problem, not a prompt one.
  - The rows show `[{path}, {contents}]`: one file split over two entries. They also show the path alone, sent
    again and again.
  - **Two fixes in `checkWrites`:**
    - That exact adjacent pair is joined back into one entry. Every path check still applies: a locked file stays
      refused.
    - An entry with a path but no body is now refused with what to send instead.
  - **Also:** two dev-tool pages stopped at the eval's 16,000-token output cap (`MAX_OUT`) before finishing the call.
    The product sets no cap.
  - The same configuration gave DeepSeek 6/6 earlier on 2026-12-12; the failures appeared during this session with
    the guides switched off too. So the cause is most likely on the provider's side.
  - **After the fixes:** DeepSeek passed 13/15 (design cases, `design-fix`, `orders-table`, ×3), against 12/18 in
    the design runs earlier on 2026-12-13.
    - The 2 failures left are calls that carry the path alone, with no body at all, so there is nothing to join.
    - That is outside what a server-side repair can do. A model choice the person makes, not a prompt to tune.

## 5i. Closed (2026-12-13): what stays deferred, and why

- **impeccable on the server (D4):** 0 findings in 151 scored eval rows across every run of 2026-12-12 and
  2026-12-13. The detector itself works: `DRY=1` shows it catching the planted page's gradient text and AI palette.
  Running it on the person's machine at each Accept (a subprocess, `npx` fetching from npm) buys nothing measured.
  - **Reopen when** a design row shows an `impeccable:` finding our own checks miss.
- **The automatic Floor loop (D4):** none of its rules can fire on a kit site.
  - `no-reduced-motion` is satisfied by every kit theme, which now also holds the motion classes and their reset.
  - `invented-detail` has been 0 since D6.
  - Contrast, focus and phone width have no static check; the looks' contrast is held by unit tests instead.
  - **Reopen when** a Floor rule fires in the eval, or a contrast check on written pages exists.
- **`--kept` on restyle (D4):** the only restyle is the Look picker, which writes the theme, font imports and
  `package.json`, never a page.
  - **Reopen with** a "restyle this page" proposal.
- **`DESIGN.md` (D2):** no case has shown later turns reinventing the look. The plan now names the real look (§5f),
  and the theme file is the brief.
  - **Reopen when** a follow-up case (add a section to a designed page) shows colours, fonts or card-sections
    drifting.
- **D7, reference to brief and vision critique:** kept "on request" by decision.
  - Both need a model that reads images, and they cost the person tokens on every use.
  - Nothing measured asks for them: the eval's slop totals are 0–4 per 6 pages on both cheap models.
  - **Reopen when** a person asks to match a site they like, or for a critique; the doc's D7 entry is the plan.

**The backlog, end to end (D0 → here), on the same three subjects and the same two cheap models:**

| | D0 baseline | Now |
|---|---|---|
| Our checks, Haiku 5.5 (6 pages) | 14 | 0–4 per run (card-sections only) |
| Our checks, DeepSeek v4.1 flash (6 pages) | 30 | 0–4 per run |
| Pages built only from cards | 12/12 | 0 |
| Invented addresses, phones, stats, names | 7 | 0 |
| Plans describing colours the site lacks | not measured | 0/12 (was 7/12) |
| impeccable findings | 0 | 0 (151 rows) |

## 6. Not confirmed

- impeccable's rule count differs by source (24, 41, 61); we only rely on what the pinned version reports.
- Firefox support dates for cross-document View Transitions (162) and scroll-driven animations (159) come from single
  secondary sources.
- How sameness across subjects should be measured (D0) is a choice to make when the eval is built.

Sources: Tavily research run of 2026-12-12; the repositories' READMEs and licence files read directly (impeccable
LICENSE and NOTICE, taste-skill, Hallmark, awesome-design-md, UI UX Pro Max, LottieFiles, Motionmaxxing, mg-styles-15);
`anthropics/skills` frontend-design SKILL.md; gsap.com/standard-license.
