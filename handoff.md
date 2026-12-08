# Handoff: vibecoding the frontend, next is V3 self-heal (2026-12-08)

Repo `/Users/kboudich/repos/ezzo-low` (bun monorepo, SST v4 designer). Branch `main`, clean tree, **pushed; in sync with `origin/main` (4c32bee)**.
Push only when the owner says "push". Read `CLAUDE.md` first (commands, architecture, rules), then `docs/product-plan.md` section P6 and its Backlog.
(This file replaces the 2026-11-30 handoff, which is in git history.)

## State

Zero-trust security work is done and pushed (gate, fingerprinted waivers, CI lock v2). The vibecoding work, in order of the plan (P6):

| Step | State |
|---|---|
| V1 search/replace `edits` in `propose_file_changes` | built, tested |
| V2 live draft (streamed, saved only on Accept) | built, tested |
| Reviews by Agy, rounds 4 and 5 | fixed (see git log from `294dfc8` to `8ba426c`) |
| Follow-up refines the open proposal (`carried` in `Workbench.tsx`) | built, no Workbench tests |
| V0 `bun run frontend-eval` | built; Sonnet 5.5 ran 10 cases once, all passed |
| V3 self-heal | **not started: this is next** |
| V5 page plan, V4 context pre-pass, Astro | not started |

1113 tests pass at the last full run (`bun run check`); `check:sst` fails on the Cloudflare sample (known, older).

## Blocked on the owner

- The OpenRouter key is at its limit ($3.05 of $3.00). Weaker models (Haiku, DeepSeek) have **never** run. Once the limit is raised: `MODELS=anthropic/claude-haiku-5.5,deepseek/deepseek-v4.1-flash RUNS=1 bun run frontend-eval`. Do not start paid runs without the owner's word.
- A real AWS deploy of a signed-in stack on a test stage (API Gateway V2 JWT against OpenAuth is unverified). The owner said "before that", so it is still wanted.
- Repo owner's name for CODEOWNERS and branch protection.

## V3: self-heal (start here)

Goal: after the person accepts a proposal, the preview may show build or runtime errors. Today they must click "Fix N errors" (`Workbench.tsx`, sends a fixed prompt). V3 does that for them, a bounded number of times.

What exists and is relevant:
- `Workbench.tsx`: `errors` ref and `errorCount` (cleared at each preview update, ignored while a draft is streaming), `addError`, the preview push effect (500 ms debounce, `sent` ref), `send()` (has a `sending` ref lock, `previous`/`carried` proposal handling), `onAccept` prop (`App.tsx` ~2456: checks that no file moved, calls `siteCheckpoint` for the undo snapshot, then writes `userFiles`).
- `packages/ai/src/agent.ts`: the site focus has `previewErrors: () => string[]` and the `read_preview_errors` tool; error text is wrapped as untrusted. The loop ends after the first clean proposal (`stopWhen: () => proposed`).
- `docs/product-plan.md` P6, V3 line: "after Accept, preview errors go to the agent, up to 2 rounds, each undoable and shown".

Open design decision for the owner (ask first, recommend the first option):
1. **The fix is a normal proposal** (live draft, then the person clicks Accept), shown with a banner "Fix for N errors, round 1 of 2". Keeps the rule "nothing is saved without Accept".
2. The fix is applied automatically with a snapshot for undo. Faster, but it breaks that rule; only do this if the owner says so.

Suggested shape (option 1):
- After Accept, wait for the preview to settle (the update has landed and a short quiet time with no new errors, with a timeout), then read `errors.current`.
- If there are errors and rounds used < 2, call `send()` with a message that names the round, and mark the proposal's label/banner as a fix. Count rounds per accepted proposal; reset on any manual message.
- Stop when the preview is clean, the round limit is reached, the person types, Stops, or discards. The person must always be able to cancel, and the cost (tokens) of each round should show like any other turn.
- Never loop on the same error text twice in a row (compare errors between rounds).
- Tests (scripted model, as in `packages/ai/test/agent.test.ts`): the round limit, no second round when the fix shows the same errors, cancel mid-round, injected text in an error still treated as data. `Workbench.tsx` has no tests today; a small pure helper for "should we heal again" is the easiest thing to test.
- Add a `frontend-eval` case that starts from a site with a build error and checks the model fixes it within the limit (needs the key, ask first).

## Other backlog (see `docs/product-plan.md`)

"Drop" button per proposed file (the model cannot revert a carried file); V5 page plan with a prompt enhancer; starter prompts; Astro; eval gaps (`tsc` check, repeats, cost per case, compare script); generated GitHub workflow never run on GitHub; the `withSignInCors` wildcard (warn only); MFA tiers; FinOps defaults are advice only.

## Ways of working that mattered

- Agy review rounds: write a ranked adversarial prompt, the owner pastes it to Agy and pastes the findings back; fix in severity order, add tests, commit, then push only on request.
- No hardcoded prices anywhere. BYOK users bring cheap models, so judge prompt or schema changes by `frontend-eval` on weaker models, not only Sonnet.
- Commit trailers: end commit messages with the `Co-Authored-By` and `Claude-Session` lines the session gives.
- Known limits to say plainly in reports: nothing has run against a real browser session of the designer itself; `Workbench.tsx` behaviour is checked by typecheck and reasoning only.

## Prompt to start the next session

> Read handoff.md and CLAUDE.md. Start V3 (self-heal) from the section "V3" in handoff.md. First ask me the one open design question (fix as a normal proposal, or applied automatically with undo), then plan with the advisor, build it test-first with a scripted model, run `bun run check`, and commit. Do not push or run paid evals without my word.
