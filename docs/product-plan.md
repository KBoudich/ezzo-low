# Product plan: one place for the whole system

Date: 2026-11-20. Status: proposed, not started.

ezzo-low should take a person from an idea to a deployed system without leaving it: the system design
(canvas), the cloud setup (SST, IAM, deploy), the backend code, **a frontend that looks finished**, and
**sign-in**. All of it is done by talking to one assistant that remembers the conversation.

Today the gaps are:

| Area | Today | Gap |
| --- | --- | --- |
| Assistant | `Chat.tsx`: one call, forced single tool (`askForOps`), no streaming, history in `localStorage` | Not a conversation with tools; history lost with the browser; cannot see the site's files or errors |
| Frontend | `Workbench.tsx`: one-shot `askForFiles` overwrites files; chat not saved | No diffs, no undo, no error feedback; output looks bare (the url-shortening site's `index.astro` is empty) |
| Auth | `aws.Auth` / `cloudflare.Auth` exist in the catalog | Nothing generates the issuer, wires the API, or gives the site a login |
| Designer UX | Plain CSS, hand-built chat panel | Chat lacks streaming, tool cards, diff and preview pieces |

## How this plan was made

An OMC team review on 2026-11-20 (`omc team`, read-only), three seats on different models, each with
one lens, followed by my synthesis and checks against the code:

- **Claude (worker-1):** architecture, fit with the code, phase order.
- **Codex `gpt-6-luna` (worker-2):** security and correctness.
- **Antigravity `Gemini 3.8 Flash (Medium)` (worker-3):** product, UX, prior art (bolt.diy, v0, Lovable), what to cut.

Research inputs (Tavily, earlier the same day): SST's OpenAuth component, the AI SDK's message
persistence guide, bolt.diy's design, and the AI Elements status.

### Where the reviewers agreed

1. **One conversation per stack**, with tools chosen by what is in focus (canvas or a site). All three.
2. **Keep the "propose, then accept" gate.** The agent changes nothing until the person accepts. All three.
3. **Do not move the designer to Tailwind for AI Elements.** Copy the patterns into plain CSS. Claude and Agy; Codex had no view.
4. **Fake sign-in in the preview, real OpenAuth only once deployed.** All three.
5. **Feed preview errors back to the agent**, as untrusted data (Codex). All three.

### Where they disagreed, and the call

| Question | Claude | Codex | Agy | Decision |
| --- | --- | --- | --- | --- |
| What comes first | Chat persistence | Preview isolation | Template polish | **Isolation first** (it is small, and a real bug today, see P0), then persistence. Template work runs in parallel because it touches different files. |
| Where the agent loop runs | Browser (key and preview live there) | Not stated; no deploy/shell/secret tools | Server | **Browser.** The BYOK key and the preview are in the browser; a server loop would need the key on the server. The tool layer stays transport-agnostic for a hosted SaaS later. |
| Astro in the workbench | Later | n/a | Cut | **React-Vite first** for "stunning" work; Astro keeps working as now and gets the kit later. |

### Checked against the code

- **Confirmed (Codex):** the preview iframe has no `sandbox` attribute, and the bundler sets it with
  `srcdoc` (`packages/preview/src/bundler-runtime.ts:58`, `packages/web/src/Workbench.tsx:215`).
  An `srcdoc` iframe without `sandbox` runs **in the designer's own origin**. So generated code (and
  any `esm.sh` dependency it pulls) can read `localStorage`, including the model API key from
  `settings.tsx`. PLAN.md §6b says generated code "runs only in the browser sandbox"; it does not yet.
- **Corrected (Agy):** the React-Vite template already has Tailwind 3 (`packages/templates/src/react-vite.ts`).
  What it lacks is pre-built components; its prompt says "Do not add npm packages".
- **Confirmed (Claude):** model calls are browser `fetch`es to OpenRouter with a forced single tool
  call (`packages/ai/src/model.ts`, `frontend.ts`); the repo has no `ai` package dependency yet.

## Phases

Each phase ships on its own and leaves the app working.

### P0. Isolate the preview (small, first) — done 2026-11-20

Checked in Chrome with the real `BundlerRuntime` and the React-Vite starter: the page rendered with React
from esm.sh, its origin was `null`, and reading the designer's `localStorage`, DOM and cookies each threw
`SecurityError`; the app's own `localStorage` worked through an in-memory stand-in. WebContainer previews
drop the sandbox, since they load from WebContainer's own origin. `document.cookie` throws inside the preview.


- `sandbox="allow-scripts allow-forms"` on the bundler iframe, **without** `allow-same-origin`, so
  generated code gets an opaque origin and cannot reach the designer's storage or key.
- Check `event.source === frame.contentWindow` and the message shape on every `preview-*` message.
- The generated `api.ts` in-memory fallback must still work without storage (use memory).
- WebContainer previews already load from another origin; check they stay there.
- **Test:** a preview that tries `parent.localStorage`, `document.cookie` and `top.location` gets errors, and the designer is unaffected.

### P1. Conversations that persist — done 2026-11-20

Built as below, with these specifics: messages are `UIMessage`-shaped with `text` and `data-list` parts
only (tool parts are added in P2, when tools exist); each save carries the revision it was based on and a
stale one is refused with 409, so two windows cannot overwrite each other; text that looks like a provider,
AWS or GitHub key is replaced with `[removed secret]` before it is written; deleting a conversation takes a
second click. Checked in Chrome: an old browser-kept chat moved to the server, survived a reload, and showed
in both the canvas chat and the workbench; "New" and switching back worked.

- Server store: `~/.ezzo-low/stacks/<id>/chats/<chatId>.json`, as AI SDK `UIMessage[]`
  (`{id, role, parts}`, tool parts included). Routes: `GET/PUT /api/stacks/:id/chats/:chatId`,
  `GET /api/stacks/:id/chats` (list), `DELETE`.
- Validate on load and on save (schema, size cap, stack ownership). Old records that fail validation
  are kept on disk and not loaded.
- One conversation per stack by default, with "New conversation" and a list of past ones.
- Move the stack chat off `localStorage` (migrate once), and save the workbench chat in the same conversation.
- Never store the API key, provider secrets or AWS credentials in a chat.

### P2. The assistant becomes an agent — done 2026-11-20

Built with `ai` 7.0.163 and `@ai-sdk/openai-compatible` 3.0.85 (pinned; v7 names the system prompt
`instructions`). The loop runs in the browser with the person's key, up to 8 steps, temperature 0, tool
choice left to the model (a question gets an answer, not a forced tool call). Each turn sends the system
prompt, the graph (canvas) or the file list and API client (site), and the recent conversation cut to
about 12,000 characters. Proposed files show as a line diff; the preview's errors feed a "Fix N errors"
action. A snapshot of the stack is saved on the server just before each accepted change; "Undo" and "Go
back to before this" restore one, after saving the current state, so going back can itself be undone.
Checked live with `anthropic/claude-sonnet-5.5` on OpenRouter: the canvas proposal was valid first time,
and on the url-shortening site the agent read four files and proposed a working form (both discarded).
Not done yet: search/replace edits (whole files only), summarising older turns.

- Adopt AI SDK core in `packages/ai` (`streamText` with tools, a step cap, streaming) with the
  OpenRouter / OpenAI-compatible provider, replacing the two one-shot calls. Keep a forced
  single-tool fallback for models with weak tool calling.
- **Tools, offered by focus:**
  - Canvas: `read_graph`, `propose_canvas_changes` (the existing ops, validated by `applyOps`).
  - Site: `list_files`, `read_file`, `propose_file_changes` (whole-file or search/replace edits, checked by `checkWrites`), `read_preview_errors`.
  - Never: deploy, IAM, secrets, shell, git push. Those stay buttons the person presses.
- Validator errors go back to the model as tool results, so it corrects itself (today there is one fixed retry).
- **Context per turn is built from state, not from history:** system prompt, a compact graph digest,
  the open site's file tree, files the agent read this turn, the last preview errors, then history
  trimmed by tokens with older turns summarised. File contents and errors are wrapped as untrusted data.
- **Snapshots:** each accepted proposal saves a snapshot (the stack file already serialises the graph
  and user files). Diff view against the last snapshot; undo, and "go back to here" from any message.

### P3. Frontends that look finished — first pass done 2026-11-20

Built: a design brief per site as a theme file of CSS variables, chosen from four named looks (Studio, Midnight,
Fresh, Editorial), each with its fonts bundled into the site from Fontsource packages (OFL), so visitors'
browsers never contact a font service (no Google Fonts, which German courts have ruled needs consent under the
GDPR; checked: a real Astro build contains its own .woff2 files and no external font URL); a shadcn-style component kit in the React
template (Page, Card, Button, Field/Input, Table, Badge, Alert, EmptyState, Spinner; lucide-react icons) and the
same look as CSS classes for Astro; the agent is told what the kit offers so it does not spend calls reading it.
The workbench has a Look picker and, for sites made before the kit, "Add the design kit". Both are shown as a
change to accept, with a diff and undo. New template files are no longer dropped one by one into existing sites.

Acceptance: on url-shortening, the kit was added and the agent built the home page in 2 model calls (6.3k
tokens in, 4.7k out): hero, a form that calls `api.postLinks` through the generated client, a copyable result,
a how-it-works row, and field-level errors. Checked in a local Astro dev server against the client's stand-in
backend. Found and fixed on the way: kit classes overrode the `hidden` attribute.

Astro preview (WebContainer), fixed after the first pass: npm there must first download each package's registry
metadata, and Astro's is 4.6 MB; that request stalled for minutes or for good. The local server now works out a
package-lock.json (`npm install --package-lock-only --ignore-scripts`, cached per package.json) and the preview
installs with it: 283 packages in 8 s, the url-shortening site running in about 80 s from a cold tab. The
container is booted once per tab and kept (a second boot after teardown hung), so Restart takes about 26 s;
installs show progress and stop with a plain message after 90 s without output.

Licence: WebContainer needs a paid StackBlitz licence for commercial production use, so it is kept for local
use only for now; free alternatives (Wasmer SDK, unkernel, both MIT) are compared in
[preview-runtime-research.md](preview-runtime-research.md) and are to be spiked before the SaaS.

Not done: shared Astro components (beyond CSS classes) and more looks.

Next (2026-12-12): three of the four looks match published tells of AI-made pages (Studio's cream and terracotta,
Midnight's indigo, Editorial's broadsheet), and impeccable's detector finds 0 issues on a Studio site, so a linter
alone is not enough. Research and the plan (look library dealt by subject, a short `DESIGN.md` per site, a ban list,
a server-side slop check feeding self-heal, CSS-first motion) are in [web-templates-anti-slop.md](web-templates-anti-slop.md).
Done on 2026-12-12: D0 (slop counts and three design cases in `frontend-eval`), D1 (18 looks dealt by subject, held to the
tells by a test; new sites are seeded in the first dealt look) and D5a (motion values and a reduced-motion block in every
theme). Baseline: no first-wave tells from Haiku 5.5 or DeepSeek v4.1 flash, but every page is a grid of cards and the
bakery and charity pages invent addresses, so the kit's layout pieces (D6) come next.
Also done on 2026-12-12: the first slice of D6 (layout pieces `Section`, `Split`, `Prose` and `Media`, plus guide lines on cards and invented contact details, told only to sites that have the pieces). In the same eval as the baseline, slop fell from 14 to 3 (Haiku 5.5) and from 30 to 16 (DeepSeek v4.1 flash), invented contact details fell to 0, and every design page used the layout pieces (`docs/web-templates-anti-slop.md` §5b).
Also done on 2026-12-12: D3, triaged to three copy lines (no label above the h1, no em dashes, only facts the request or backend gives); the other ban-list lines measured zero and moved to D4. Hero eyebrows fell from 10/12 pages to 1/12, em dashes from 4/12 to 0, invented facts from 5/12 to 2/12 (hand count); Haiku put more sections in cards (1/6 to 4/6), and the pages now carry notes to the owner as placeholders, the next thing to fix (§5c).
Also done on 2026-12-12: placeholders are short bracketed values written for visitors, never notes to the owner (an `owner-note` check, then one line). Owner notes went from 4/12 pages to 0/12; from the D0 baseline, our checks went from 14 to 0 (Haiku 5.5) and from 30 to 4 (DeepSeek v4.1 flash), all pages building (§5d).
Also done on 2026-12-12: D4, first slice. After an accepted assistant change the workbench lists design notes on the files it wrote, as plain sentences, with "Fix these" (one proposal that needs Accept) and "Dismiss". The fix request passed 6/6 on Haiku 5.5 and DeepSeek v4.1 flash, with no notes left. impeccable on the server and the automatic Floor loop are deferred because what they target measured zero (§5e).
Anti-slop backlog finished on 2026-12-13: D2 (the plan names the real look; plans contradicting it 7/12 to 0/12), D5b (motion classes in every theme: one reveal, at most two scroll reveals, view transitions; overuse 0), D6 (Stat and NameRow only from data; invented 0), and a tool-call repair for split entries (DeepSeek 12/18 to 13/15). impeccable on the server, the automatic Floor loop, `--kept`, `DESIGN.md` and D7 stay deferred, each with its evidence and a reopen trigger. From the D0 baseline our checks went 14 to 0–4 (Haiku 5.5) and 30 to 0–4 (DeepSeek v4.1 flash) per six pages (§5f–§5i).

This is the feature people will judge ezzo-low by.

- **A curated kit in the React-Vite template:** shadcn-style components copied into `src/components/ui/`
  (Button, Card, Input, Dialog, Table, Tabs, Badge, Avatar, Toast) plus `lucide-react`, preinstalled so
  the bundler resolves them. The prompt then says "compose these" rather than "do not add packages".
- **A design brief per site:** a small `design.json` (palette, type scale, radius, density, tone) chosen
  from a few named looks or written by the assistant from the idea. It becomes CSS variables/Tailwind
  theme, so every generated page shares one look and a later "make it warmer" is one change.
- **Pages wired to the real API:** the agent reads the stack's routes and uses the generated typed
  client, so the url-shortening site gets a working "shorten" form, a links table and redirect stats,
  not an empty page.
- **Self-healing:** a build or runtime error in the preview is offered to the agent as `read_preview_errors`, with one "Fix this" action.
- Fill the sample stacks' sites as the acceptance test.
- Astro gets the same kit after React-Vite proves it.

### P4. Sign-in with OpenAuth (AWS first) — built 2026-11-20, not yet deployed

Built as below with OpenAuth 0.4.3 (the latest; checked against its type definitions): `sst.aws.Auth`
provides the DynamoDB storage itself; the issuer signs people in with an email code (logged until an email
service is connected); a Function connected to Auth gets `requireUser`; a site connected to Auth gets a
second environment variable (`VITE_AUTH_URL` / `PUBLIC_AUTH_URL`, next to its API URL, through the two-way sync)
and a sign-in module (PKCE redirect, token refresh, API calls signed automatically). With no sign-in URL, the
module signs in a labelled test user, so the preview works without deploying. Checked: the generated server and
site code type-check under strict tsc against the real packages; in the sandboxed preview, sign-in and sign-out
of the test user work. Not checked: a real deploy and sign-in on the dev stage.

A catalog recipe, not free-form generation. Adding **Auth** to a stack and connecting it to an API and a site produces:

- `auth/index.ts`: the OpenAuth `issuer` (Hono handler) for `sst.aws.Auth`, with a shared
  `auth/subjects.ts` (valibot) and **one provider first: email code**, then GitHub. Provider secrets
  are `sst.Secret`s that the person sets; ezzo-low never asks for them in chat.
- **The API:** a verify middleware on the routes marked "signed in" on the canvas, which checks the token with the shared subjects and returns 401 otherwise.
- **The site:** an auth client (`createClient`, `authorize` with PKCE, `exchange`, refresh) and a sign-in page plus a "signed in" guard in the template.
- **The preview:** a fake auth mode when the issuer URL is missing, with a "Sign in as test user" button,
  so logged-in screens can be built and tested without deploying. Labelled as fake in the UI.
- **Real check:** the dev-stage deploy (already gated) runs the real flow end to end.
- Cloudflare auth and other social providers come later.

### P5. Designer UX

- Chat pieces in **plain CSS**, borrowing the patterns (MIT) from AI Elements rather than the package:
  streamed message, collapsible tool card ("Read `src/App.tsx`", "Proposed 3 file changes"),
  proposal card with diff and Accept/Discard, prompt input with a focus chip (Canvas / site name) and model picker, preview pane with error badge.
- One right-hand assistant panel that follows the person between canvas and workbench.
- Run `impeccable` critique/polish passes on the panel and the workbench as each piece lands.
- **Why not AI Elements as a package:** it needs Tailwind and shadcn, and the designer is plain CSS;
  Vercel's package is also reported deprecated at the end of November 2026 in favour of shadcn's own
  AI patterns (secondary source, not checked against the repository notice).

### P6. Vibecoding the frontend, bolt.diy as the yardstick (plan, 2026-12-08)

**Where bolt.diy comes from.** The owner named it as the model for the chat-to-app feel (PLAN.md A1, the diagram
conversation, this request). Earlier rounds only had secondary descriptions; `handoff.md` lists "read bolt.diy's source" as
undone. Read now from `stackblitz-labs/bolt.diy` (MIT), by page excerpts, not a clone:

- **Output protocol.** The model writes `<boltArtifact>` with `<boltAction type="file|shell">` tags; a streaming parser
  (`message-parser.ts`) fires open/stream/close callbacks. **File actions are written while the text streams**; shell
  actions wait for their closing tag (`action-runner.ts`: `if (isStreaming && type !== 'file') return`).
- **Error loop.** A failed start command raises an alert with the command output that the person can send back to the model.
- **Context pre-pass.** `select-context.ts` makes a separate model call that sees the file list and a summary of the chat and
  returns the files to load into a "context buffer", so a big project does not go into every prompt.
- **Prompt rules.** Whole files, no placeholders; install file first, then configs, then source, then start; design rules
  (grid, 3-5 colours, contrast, responsive, all states) and "do not explain".
- **No infrastructure story**, no typed client, no sign-in; the shell is the agent's power and its risk.

**What ezzo-low already has that bolt.diy does not:** a generated typed API client for the real routes, the OpenAuth sign-in
module with a test-user preview, a design kit and four looks, a proposal with diff and Accept, snapshots with undo, no shell
for the agent, and a security gate. That is the headline: **a frontend wired to the stack's real API and sign-in on the first
try**, not a feature checklist copied from bolt.

**Gaps against bolt, read from the code, not yet measured** (a live run needs the owner's model key):

1. A proposal arrives whole after the model finishes; nothing shows while it writes. bolt streams files into the editor.
2. Edits are whole-file only (listed as not done in P2). A small change rewrites and re-pays for a whole page.
3. Errors are fixed only when the person clicks "Fix N errors". bolt surfaces the failure at once.
4. No context pre-pass and older turns are cut, not summarised, so a large site loses its thread.
5. A first prompt goes straight to code. No short page plan to agree on, no "enhance my prompt".

**Order of work (each a small, tested step):**

- **V0 Measure.** A frontend eval, like `design-eval`: one prompt per sample site, record model calls, tokens, time to a
  building preview, build errors left. Without it the rest is guesses.
- **V1 Search/replace edits.** `propose_file_changes` accepts `{path, search, replace}` beside whole files, checked by `checkWrites`
  (the search must match once). Cuts tokens and time on every follow-up.
- **V2 Live draft.** Stream the tool call's file contents into the preview and editor as a draft that is **not saved**; Accept
  still writes it. This gives the bolt feel without changing the accept gate (see the decision below).
- **V3 Self-heal.** After a proposal is accepted and the preview reports errors, the agent gets them and proposes a fix,
  up to 2 rounds, each its own undoable step and each shown, never silent.
  **Built (2026-12-08):** the fix is a normal proposal (live draft, banner "Fix for N preview errors, round r of 2", needs Accept), so
  nothing is saved without Accept. After an Accept the preview must stay unchanged for 3 s, then errors start a round; it stops when
  clean, at the limit, when the same errors come back, or when the person types, Stops or Discards (`packages/web/src/heal.ts`).
  Not yet run in a real browser; a `frontend-eval` case with a planted build error is still to do (needs the key).
- **V4 Context.** Per-turn file selection by a cheap pre-pass when a site has many files, and a running summary of older turns.
- **V5 Plan first.** For a blank site, one short page plan (sections, the routes it will call, the look) to confirm, then code.
  **Built (2026-12-10):** on a blank site (starter page unchanged) the first request gets a plan turn with no tools (`plan: true` in `runAgent`, three lines: Sections, Calls, Look), shown as a chat message with "Build this plan" and "Change the plan"; a typed reply changes the plan, Build sends the confirmed plan as the request. Helpers in `packages/web/src/plan.ts`; evals `page-plan` and `planned-build` pass on Haiku 5.5 and DeepSeek v4.1 flash. Not run in a browser.

**Held constant:** the agent never runs shell, deploys or pushes; packages are added through `package.json` so the server-made
lockfile still works; WebContainer stays local-only (licence); pages that call signed-in routes use the generated auth client and
the preview's test user; file contents and errors stay untrusted data.

**Decided 2026-12-08:** a live draft that is saved only on Accept (not bolt's write-as-it-streams), React-Vite first. V1 (search/replace edits) is built: `propose_file_changes` takes `edits` per file, each `search` must match exactly once, edits chain on what is already proposed, and a bad edit leaves the file unchanged. V2 (live draft) is built: while the model writes a `propose_file_changes` call, the arguments are read as they arrive (`packages/ai/src/draft.ts`); a finished file goes to the editor and the preview, the file being written goes to the editor only, nothing is saved, and the proposal replaces the draft. Files given as edits appear when the call ends.

**Built since (2026-12-08):** the fourth and fifth Agy reviews' fixes are in: the preview timer is no longer restarted by draft text, a dropped draft's files leave the preview and the editor, preview errors reflect only the current run, a follow-up request refines the open proposal instead of discarding it (a question leaves it untouched), edits match CRLF files and chain on the same path, and the draft parser is linear and safe on split escapes. **V0 is built** (`bun run frontend-eval`): real-model cases on the React-Vite starter, a bundle check, a package check against `package.json`, a contract check, a browser run of the built page, and two planted-instruction cases (in a file and in a preview error). One model (Sonnet 5.5) has run it, one run per case, all passing; the weaker models have never run (the key's limit was reached).

## Backlog

**Waiting on the owner**
- Push `a9176f3` and `5f3730d`.
- Run `MODELS=anthropic/claude-haiku-5.5,deepseek/deepseek-v4.1-flash bun run frontend-eval`.
- A real AWS deploy of a signed-in stack on a test stage, to verify API Gateway V2 JWT against OpenAuth.
- The repo owner's name for CODEOWNERS and branch protection.

**Vibecoding, in order**
1. ~~V3 self-heal~~ built (see V3 above), and its `frontend-eval` case `heal-undeclared` (2026-12-13): a page that uses `error` and `setError` without declaring them, the preview's real ReferenceError, and the designer's own fix message (`healMessage`, now in `@ezzo-low/ai`). It passes when the names end up declared (a text check that fails the broken page) and the build and browser run pass. Haiku 5.5 and DeepSeek v4.1 flash: 6/6 on React + Vite, 4/4 on Astro, 4/4 on Next.js, every fix as edits. One round only: a second round after a fix that did not work is not measured.
2. ~~"Drop" button per proposed file~~ built: leaves one file out of the open proposal (`dropFile` in `Workbench.tsx`).
3. ~~V5 page plan~~ built (the plan turn is also the prompt enhancer); the guard and wrapping from Agy round 6 are built too (`dangerousAdditions` in `frontend.ts`, untrusted file list and a reminder after each untrusted tool result, 2026-12-10; limit: text built at run time is not caught); next: V4.
4. ~~Starter prompts~~ built: three buttons in the empty chat of a blank site fill the box (never send); `STARTERS` in `plan.ts`. Not run in a browser.
5. ~~Astro as a second template~~ already exists (see P3); the self-heal quiet time is now longer for WebContainer previews. Left: shared Astro components, more looks.
6. React Router as a third template (SST's `aws.React`): built (`packages/templates/src/react-router.ts`). Uses `appDirectory: "src"` so the React kit is shared, and `flatRoutes()` so a new file in `src/routes` is a page. Seen booting in the designer's WebContainer preview. Left: a `frontend-eval` case (unmet rule from CLAUDE.md), `cloudflare.ReactRouter` (needs the Cloudflare adapter).
6. V4 context pre-pass: only if the eval shows context bloat.
7. ~~A starter for every SST web component the designer writes~~ built (2026-12-13). React and Astro only, by design. New: `astro-cloudflare` (cloudflare.Astro), `react-router-cloudflare` (cloudflare.ReactRouter), `tanstack-start` (aws.TanStackStart, Nitro preset `aws-lambda`) and `tanstack-start-cloudflare` (cloudflare.TanStackStart). The Cloudflare ones are their AWS base plus Cloudflare's adapter or Vite plugin, set up as SST checks (`configPath: process.env.SST_WRANGLER_PATH`, no wrangler file); the plugin runs for builds only, because in development it runs workerd, which the in-browser preview cannot. aws.Remix points to React Router (Remix 2 continues as React Router 7); SvelteKit, Nuxt, SolidStart and Analog say they are deployed but written elsewhere (`instead`, `noStarterNote` in `catalog/src/frontends.ts`). Checked per starter: the real build (`check:build`, which writes the wrangler config SST would), the output SST deploys, the built Worker serving the page in `wrangler dev` (TanStack AWS: the Lambda handler with an API Gateway event), and the dev server serving the page with workerd stubbed to fail. `frontend-eval` takes any template id and builds TanStack with `vite build`. Haiku 5.5, one run: astro-cloudflare 19/20, react-router-cloudflare 22/22, tanstack-start 22/22, tanstack-start-cloudflare 21/22. DeepSeek v4.1 flash (rerun after the key was raised): astro-cloudflare 17/20, react-router-cloudflare 18/22, tanstack-start 16/22, tanstack-start-cloudflare 18/22. Every DeepSeek miss wrote no files. Cause found and fixed the same day: OpenRouter spreads DeepSeek over several providers, and one of them (Wafer) fills in only the properties a tool schema marks required. `propose_file_changes` required only `path`, so Wafer sent `{path}` with no contents or edits, every time (12 of 12 traced calls; Ionstream and Relace sent bodies). The "template dependence" was routing luck. Fix: each file entry is `anyOf` `{path, contents}` or `{path, edits}` (`fileChangesJsonSchema` in `agent.ts`), and each canvas operation `anyOf` its own required fields (`opsJsonSchema` in `ops.ts`); `tool-schemas.test.ts` keeps them in step with the op types. After the fix, DeepSeek: React + Vite 20/20, Astro 20/20, TanStack Start 20/22 (the two misses made no call at all); pinned to Wafer, Astro's failing cases 8/8 (were 1 of 4). Haiku unchanged (19/20, 19/20, 22/22). Canvas eval, one run each, before → after: Haiku valid 8/8 → 8/8, does what was asked 3/8 → 4/8; DeepSeek 7/8 → 8/8, 4/8 → 5/8; DeepSeek pinned to Wafer valid 0/8 → 3/8 (left: a route is required only for an Api -> Function connection, which a schema cannot say). Not changed: the diagram designer's schema (its optional fields are optional by meaning) and finops' `compare_stack_variants`, whose operations are untyped objects (same weakness). Fixed in the eval on the way: the look's fonts get a stand-in package in the borrowed install, hidden cache folders (`.nitro`) are no longer linked into it, Cloudflare's "If you see the error" hint is not taken as the error, and `BUILD_LOGS=<folder>` keeps a failed build's whole log. Not verified: the WebContainer preview of these four in the designer, and a real Cloudflare or AWS deploy.

**Known gaps in what is built**
- `Workbench.tsx` has no tests (preview push, follow, errors, carried proposal were checked by typecheck and reasoning).
- Edit-only changes appear at the end of the call, not live.
- Eval: no type check (`tsc`), one model and one run, no cost per case, no compare script, no routing or second page in the test site.
- The generated GitHub workflow has never run on GitHub.

**Security and FinOps**
- The `withSignInCors` wildcard (warns only).
- The existing `check:sst` Cloudflare failure.
- FinOps defaults are advice only, not enforced.
- MFA tiers (TOTP, passkeys on OpenAuth).

## Cut from this plan

Multi-user/shared chat, a server-side agent loop, bolt.diy's text-tag file protocol (function calls
with validation already do the job), arbitrary npm installs in the preview, Cloudflare auth,
social providers beyond GitHub, Tailwind in the designer.

## Risks

- **Token cost on the person's own key.** Bounded context, file reads on demand, summaries, and a per-turn token display.
- **Weak tool calling on cheap models.** Single-tool fallback; validators as tool results; a recommended-models list.
- **Prompt injection** through files, dependencies and errors. Untrusted-data wrapping, no dangerous tools, the accept gate, and P0 isolation.
- **Scope.** Four goals. Ship P0–P2 before the design work in P5; P3 runs alongside.

## Not verified

- The AI SDK API names (`streamText`, `UIMessage`, `validateUIMessages`, `convertToModelMessages`) against a pinned version; nothing is installed yet.
- The AI SDK's OpenRouter provider running in the browser with a BYOK key.
- Whether `sst.aws.Auth` creates its own storage table or needs `DynamoStorage` configured, and the exact issuer/handler shape in SST 4.17.2. Read the component docs before P4.
- The AI Elements deprecation (secondary source).
