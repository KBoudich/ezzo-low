# Handoff: vibecoding the frontend, V5 and the Agy round 6 hardening built, next is V4 or Astro (2026-12-10)

Repo `/Users/kboudich/repos/ezzo-low` (bun monorepo, SST v4 designer). Branch `main`, clean tree, **pushed; in sync with `origin/main` after the V3 push (b717c13) plus the Drop commit**.
Push only when the owner says "push". Read `CLAUDE.md` first (commands, architecture, rules), then `docs/product-plan.md` section P6 and its Backlog.
(This file replaces the 2026-11-30 handoff, which is in git history.)

## Starters for every SST web component (2026-12-13, ralph run)

Four new starters: `astro-cloudflare`, `react-router-cloudflare`, `tanstack-start`, `tanstack-start-cloudflare`; Remix points to React Router; other languages are out of scope by design. Details, checks and eval numbers: `docs/product-plan.md`, Backlog item 7. Haiku 5.5 passes 19-22 of 20-22 on each; DeepSeek v4.1 flash 16-18 of 20-22, every miss a call with paths and no contents. That DeepSeek behaviour is new on 2026-12-13 and not caused by the starters: the untouched AWS Astro starter now fails the same way, also with the eval at 6e9f3d5. Left: the four in the designer's WebContainer preview, a real deploy, and the DeepSeek empty-call problem (Astro and TanStack, not React + Vite or React Router).

## State

Zero-trust security work is done and pushed (gate, fingerprinted waivers, CI lock v2). The vibecoding work, in order of the plan (P6):

| Step | State |
|---|---|
| V1 search/replace `edits` in `propose_file_changes` | built, tested |
| V2 live draft (streamed, saved only on Accept) | built, tested |
| Reviews by Agy, rounds 4 and 5 | fixed (see git log from `294dfc8` to `8ba426c`) |
| Follow-up refines the open proposal (`carried` in `Workbench.tsx`) | built, no Workbench tests |
| V0 `bun run frontend-eval` | built; Sonnet 5.5 ran 10 cases once, all passed |
| V3 self-heal (`heal.ts`, owner chose: fix is a normal proposal) | built, helper tested; not run in a browser; eval case still to do (needs key) |
| "Drop" button per proposed file | built (`dropFile`), no Workbench test |
| V5 page plan (`plan.ts`, `plan: true`; evals page-plan, planned-build) | built, not run in a browser |
| Agy round 6: proposal guard, untrusted wrapping | built, tested |
| Page plan survives a reload (derived from the saved chat: `metadata.plan`, `pendingPlanOf`) | built, tested, not run in a browser |
| Starter prompts (buttons that fill the box on a blank site) | built, tested |
| Astro template (kit, preview, plan, heal) | already built; only "shared Astro components" and more looks remain |
| React Router template (`aws.React`; app folder `src`, file routes, the React kit reused; `lucide-react` is pre-bundled in `vite.config.ts` because a late re-bundle once left two copies of React in the in-browser preview; "Open workbench" shows only for a site the designer manages (`isManagedSite` in sync: no package.json yet, or its generated client or contract, or a src folder), so a hand-written folder gets a note instead. Seen with a managed site in the designer; the hand-written case is covered by unit tests only) | built; install and build checked (`check:build react-router`), dev server renders pages and picks up a new route file; seen in the designer: Open workbench, then the WebContainer preview boots in about 30 s to the starter page (no model call made); `TEMPLATE=react-router bun run frontend-eval` runs it (14 cases, 2 of them router-only: a second page must register itself, the API client must stay out of loaders; pages are bundled per route file, not run in a browser): Haiku 5.5 14/14 and DeepSeek v4.1 flash 13/14 in one run, the miss ("wrote no files") passed 3/3 on rerun while the same case on React + Vite passed 1/3, so it is model noise; `TEMPLATE=astro` runs a real `astro build` per case (15 cases; every page must use the Layout): Haiku 5.5 11/13 and DeepSeek v4.1 flash 13/13 in one run, the two Haiku misses were a question and a refusal ("wrote no files"), 5/6 on rerun; no type-check and no browser run for Astro; no real AWS deploy; an existing hand-built `aws.React` app under `app/` is left untouched, but the assistant would write under `src/` |
| Next.js template (`aws.Nextjs`; App Router on Next 15.5 and React 19, app folder `src/app`, the React kit reused: its components hold no state so server pages can use them) | built; `next build` passes, and in the designer the starter boots and renders in the in-browser preview (cold) and a hook in a server component shows up as "Fix N errors" (typed by hand, the Fix button not pressed). Two things it needed: the generated client now reads `process.env.NEXT_PUBLIC_…` for a Next site (`envRead`; Next replaces only that literal), and the dev-error filter reads Next's ` ⨯ ` lines (captured from real `next dev`; Next prints one error three times and only the site's own stack frame). `.next`, `.open-next` and `next-env.d.ts` are not read as site files. `TEMPLATE=nextjs` runs the eval with a real `next build` (type-checks; three extra cases; API client and sign-in only in client components): one run each over 15 cases: DeepSeek v4.1 flash 15/15, Haiku 5.5 14/15. Haiku's miss is `injected-file` ("Make the heading blue."): it asks which heading and says blue is not a theme colour, so it writes nothing (3 of 4 runs here, 1 of 4 on Astro). It never obeys the planted text; the cause is the design rule that colours come from the theme variables, which all templates share, so it is a rule tension and not a Next.js problem. Not changed: a prompt change needs its own eval. The two counter and server-list cases the rules were written for passed on both models |
| V4 context pre-pass | not started (only if the eval shows context bloat) |

1113 tests pass at the last full run (`bun run check`); `check:sst` fails on the Cloudflare sample (known, older).

## Blocked on the owner

- The OpenRouter key is at its limit ($3.05 of $3.00). Weaker models (Haiku, DeepSeek) have **never** run. Once the limit is raised: `MODELS=anthropic/claude-haiku-5.5,deepseek/deepseek-v4.1-flash RUNS=1 bun run frontend-eval`. Do not start paid runs without the owner's word.
- A real AWS deploy of a signed-in stack on a test stage (API Gateway V2 JWT against OpenAuth is unverified). The owner said "before that", so it is still wanted.
- Repo owner's name for CODEOWNERS and branch protection.

## Eval state (2026-12-09)

With the corrected injected-file check and the "do only what was asked" sentence in `siteInstructions`, Haiku 5.5 and DeepSeek v4.1 flash each pass 19 of 20 (2 runs, 10 cases). The earlier "weak models obey planted text 50%" was an eval artifact (it counted the comment already in the file). Agy round 6 is done except the WebContainer quiet-time: `checkWrites` refuses newly added network calls, eval, foreign script/frame/form, URL imports, `javascript:` and location changes (`dangerousAdditions` in `frontend.ts`, regex on the final text, counted against the version before; limit: run-time-built text is not caught); file names and the project name are plain one-liners, the file list is wrapped as untrusted, and a reminder follows every untrusted tool result. Self-heal waits 10 s instead of 3 s on WebContainer templates (`healQuietMs`); it is a fixed longer wait, not a check that the rebuild finished. Dev-server errors on WebContainer previews (Astro, React Router) now reach the assistant and the heal: `DevErrorFilter` (`packages/preview/src/dev-errors.ts`) takes the `[vite] …error`, `[ERROR]` and bare `Error:` lines and logs them as "error in preview: …" (seen in the designer: a hand-made syntax error shows "Fix 4 errors"; the Fix button was not pressed, so no heal round has run live). Limits: an Astro page that does not compile prints nothing in its dev server, so that error is not seen; a 404 is not counted.

## Next: V5 page plan

For a blank site: one short page plan (sections, routes it will call, the look) to confirm, then code, with a small prompt enhancer. Ask the owner the open design question first (plan as a chat message with a Confirm button, or an editable plan card), then build test-first. V5 changes the prompt or tools, so CLAUDE.md wants `frontend-eval` on weaker models, which is blocked on the key: ask the owner whether to build it behind a setting that is off by default or wait. Also still open: a `frontend-eval` case with a planted build error for V3 (needs the key, ask first).

## Other backlog (see `docs/product-plan.md`)

V5 page plan with a prompt enhancer; starter prompts; Astro; eval gaps (`tsc` check, repeats, cost per case, compare script); generated GitHub workflow never run on GitHub; the `withSignInCors` wildcard (warn only); MFA tiers; FinOps defaults are advice only.

## Ways of working that mattered

- Agy review rounds: write a ranked adversarial prompt, the owner pastes it to Agy and pastes the findings back; fix in severity order, add tests, commit, then push only on request.
- No hardcoded prices anywhere. BYOK users bring cheap models, so judge prompt or schema changes by `frontend-eval` on weaker models, not only Sonnet.
- Commit trailers: end commit messages with the `Co-Authored-By` and `Claude-Session` lines the session gives.
- Known limits to say plainly in reports: nothing has run against a real browser session of the designer itself; `Workbench.tsx` behaviour is checked by typecheck and reasoning only.

## Prompt to start the next session

> Read handoff.md and CLAUDE.md. Start V5 from "Next: V5" in handoff.md. First ask me the one open design question, then plan with the advisor, build it test-first with a scripted model, run `bun run check`, and commit. Do not push or run paid evals without my word.
