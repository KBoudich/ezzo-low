# Cloudflare, non-SST components, and isolating the frontend

Date: 2026-11-25. Status: debate and recommendation, nothing built. Inputs: web and GitHub research (Tavily), three
read-only reviews (Claude, Agy `Gemini 3.8 Flash (Medium)`, Codex through `omc ask`; see the note on models at the
end), and checks against this repo.

## What we checked ourselves

- The catalog has 47 `aws.*` and 17 `cloudflare.*` components, extracted from SST's own sources.
  `home: "cloudflare"` and a Cloudflare provider block are already emitted. Connection rules exist only for
  Cloudflare Queue and Cron. The deploy path (role, workflow, trust) is AWS only.
- Raw Pulumi resources (`new aws.dynamodb.Table`), `sst.Linkable.wrap(...)` and classes from providers SST doesn't
  ship (`stripe.Product`) all parse as locked "custom" nodes and round-trip byte for byte. They can't be created from
  the canvas.
- **A real bug today:** removing a managed node leaves custom code that referenced it pointing at a variable that no
  longer exists (`bucket: files.name` after `files` is deleted). The code is silently broken. Found while checking a
  point Codex raised.

## What the research says

- **Cloudflare has no OIDC federation for its API** (requests since 2023; a wrangler proposal in 2025). A GitHub
  Action can only deploy with a long-lived, scoped API token in secrets, unlike the keyless AWS role here. SST needs
  `CLOUDFLARE_API_TOKEN` (Edit Workers template, plus D1 Edit and DNS Edit if used) and
  `CLOUDFLARE_DEFAULT_ACCOUNT_ID`; other accounts need another provider instance.
- SST supports 150+ Pulumi/Terraform providers (`sst add <name>`; versions pinned, `sst install` after a change) and
  `Linkable.wrap` makes any raw Pulumi resource linkable. SST's pace has slowed (secondary source).
- **Prior art.** bolt.diy (WebContainer, no infra story), Dyad (desktop, React only), Open Lovable and Fragments
  (hosted sandboxes), none generates the backend. Cloudflare VibeSDK is the strongest isolation reference: one
  workspace and agent per project, **bash disabled for the agent**, signed branch-scoped preview URLs, git restore
  points, apps deployed as isolated Workers. On the infra side, cloudwright, Brainboard and TerraVision generate
  Terraform or Pulumi; none does a two-way SST canvas.
- A bolt.diy issue shows the warning Chrome gives for `sandbox` with both `allow-scripts` and `allow-same-origin`;
  our React preview deliberately leaves out `allow-same-origin`.

## Where the three seats agreed

1. **Cloudflare:** treat it as a first-class provider, not a copy of AWS. Fill the connection rules for the bindings
   (Worker, KV, D1, Bucket, Hyperdrive, Ai, DurableObject, Workflow), keep a test that every SST Cloudflare class is in
   the catalog, and give deploy its own credential path.
2. **Cloudflare deploy:** the token is a secret the user provides; the designer never keeps it, it reaches only the
   deploy job, and nothing on a pull request from a fork can use it. Codex adds protected GitHub environments with
   required approval for production.
3. **Frontend isolation:** the generated site becomes its own workspace with its own history, and its agent can edit
   only that workspace, never infra, workflows, credentials or package policy.
4. **Preview runtime** behind a swappable interface, so the SaaS licence question is one adapter.

## Where they differed, and the call

| Question | Claude | Agy | Codex | Call |
| --- | --- | --- | --- | --- |
| Which Cloudflare components first | all, via data | cut Ai, Workflow, Hyperdrive until the core is solid | coverage and deploy are separate milestones | **Core first** (Worker, StaticSite, D1, KV, Bucket, Queue, Cron), the rest by the same data-driven rules after |
| Non-SST components | a generic editable node for `new <provider>.<Class>(name, {literal})`, from a curated allowlist | a generic node wrapped by `Linkable.wrap`, no forms | keep raw Pulumi locked and byte-preserved; add a provider manifest and audited adapters; don't make AI-generated TS editable | **Both, in order.** First the manifest (pinned providers, `sst install` in the workflow, frozen lockfile) and the reference check. Then an editable node only for the narrow, literal, allowlisted form; anything else stays locked |
| Where the site lives | same repo, separate store and agent | isolated directory | separate repo or scoped branch | **Same repo for now** (one deploy), isolation by store, history, agent scope and contract; a separate repo later if a person asks |
| Astro preview | adapter interface | drop WebContainer for a remote sandbox | prove containment first | Unchanged: keep WebContainer for local use, decide the SaaS runtime after the spikes in `preview-runtime-research.md` |

## What isolation already exists, and what is missing

Already: the site agent reads and proposes only the site's own files (writable prefixes, locked API client), has no
shell, treats file contents as untrusted data, and nothing applies until accepted; the React preview runs in an
opaque-origin iframe and can't reach the designer's storage or key.

Missing:
- **History is per stack, not per site.** "Go back" restores the whole stack, so undoing a page also undoes infra
  edits made since.
- **A contract** between the site and the infra it uses: built as a names, methods and sign-in list with no shapes (see step 4).
- **Egress is open** from the preview (it holds no secret, but a hostile page can still reach the network).
- **WebContainer's frame has no sandbox attribute** (it relies on its own origin). Codex asks for an explicit browser
  test of that boundary rather than assuming it equals the sandbox.

## Build order

0. **Reference check (a bug fix).** Refuse, or warn with the exact lines, when removing or renaming a managed node
   that preserved custom code uses.
1. **Cloudflare catalog:** a provider field on each entry driving the config emitter, a coverage test against SST's
   classes, connection rules for the core bindings, fixtures that round-trip.
2. **Cloudflare deploy:** a workflow with no AWS prerequisite; token and account id as secrets of a GitHub environment
   with required approval for production, only in the deploy job; a checklist in the designer; the designer checks
   that the secrets exist without reading them.
3. **Provider manifest:** pinned provider versions in `sst.config`, `sst install` and a frozen lockfile in the
   workflow, SHA-pinned actions.
4. **Site workspace:** its own history and undo, agent scope enforced in the tools, a generated typed contract of the
   resources the site is linked to.
5. **Editable custom-resource node** for `new <allowlisted provider>.<Class>(name, {literal})` only.
6. **Isolation proofs:** adversarial tests for the React and Astro previews; then the SaaS runtime decision.

## Built so far (2026-11-25)

- Step 0 (reference check), step 1 (Cloudflare catalog, Worker URL for sites, Cloudflare home and sample, coverage
  test) and step 2 (Cloudflare deploy workflow, environments, setup checklist) are in.
- Step 3, in part: every action in both workflows is pinned to a commit (the tag is written beside it), and the
  install follows the lockfile (`--frozen-lockfile` / `npm ci`) when there is one. **Provider versions are not
  pinned in `sst.config` on purpose:** SST 4.17.2 bundles `@pulumi/aws` 7.20.0 and `@pulumi/cloudflare` 6.15.0, so for
  the built-in providers the pin is the `sst` version in the lockfile; forcing another version would only make SST
  download it. A manifest of pinned versions is needed once a provider SST does not bundle is added (step 5).

- Step 4, in part (2026-11-25): **a site has its own history.** Restore points can be scoped to one site's folder
  (only its files, folder and file names checked so nothing outside it or with `..` is accepted). Accepting the
  site agent's changes keeps a site point, and "go back" in the workbench restores only that site's files. Going
  back on the stack no longer reverts a page that exists both then and now; a page that was added after the point
  goes with its component, and one removed after it comes back. The site agent's sign-in module is locked like the
  API client (it decides where tokens go), and adversarial tests cover infra, workflows, lockfiles, `.env`, `..`,
  absolute, backslash and control-character paths. **Not exercised end to end in a browser:** it needs a model key to get the site agent to propose a change.

- Step 4, the contract (2026-11-25, Ralph story S6): **a generated, locked `contract.ts` beside the API client** (`src/contract.ts`,
  `src/lib/contract.ts` for Astro), rewritten whenever the canvas changes (an edited copy is overwritten), listed in
  the template's locked files (however its path is spelled, like the client and the sign-in module) and shown to both site
  agents as context. It lists, for the API the site is connected to, each route's client call, method, path, path
  parameters, and `signedIn`: whether the function behind the route is linked to a sign-in server (the same fact the
  designer uses to write a handler that checks the token). For a Worker it says `calls: "any"` (a Worker routes requests
  itself, so there is no list); with no API connected, `"none"`; catch-all routes the client has no function for are named
  under `other`. **It claims no request or response shapes**, says so in the file and in both prompts, and a test pins that
  an entry has only the five fields the canvas knows. This corrects the note above: the client does not show which routes are
  for signed-in people, so the contract is not only a copy of it. Tests (templates, sync, ai) include the locked spellings,
  the prompts and context, rewriting, Worker and no-API cases; deleting the lock from the React template makes a test fail.
  Checked in Chrome on a throwaway stack (deleted): connecting a StaticSite to the API (with the new keyboard list) added
  `contract.ts` to the workbench, marked **generated** and read-only (the workbench's badge now covers it as well as the
  client), with `api.postOrders` and `signedIn: false`.
  **Not verified:** a model actually using it (no key), the `signedIn` value for a route whose handler was edited by hand
  (it reports the link, which the file says), and a hot-reload artifact seen only in dev: after Vite reloaded the workbench
  module the preview showed two "navigate away" errors; a clean load shows none, but I did not find why.

- Step 6, in part (2026-11-25): **isolation proofs for both previews**, in `docs/isolation-proofs.md`. A hostile page
  in the React preview and in the real WebContainer Astro preview could not read the designer's storage, cookies or
  DOM, navigate it away, or call its API; the local server refused a cross-site simple POST. The React preview now has a network policy (CSP) that blocked every resource channel in
  a logged test; only the page navigating itself away still gets a request out, which the runtime now notices and reports. The Astro path now refuses to drop its sandbox unless the
  dev server is on another site. **Not done:** the SaaS runtime decision (Wasmer SDK and unkernel spikes) and
  automating the proofs with a browser test runner.

- Step 5 (2026-11-25): **editable Pulumi resources.** A resource that is not an SST component, such as
  `new aws.dynamodb.Table("Orders", { ... })`, can be added from the palette (type `aws.s3.BucketV2`; wrong input says
  why) and its arguments edited as JSON in the inspector, and it round-trips with the code panel. The deliberately
  narrow rules: (1) only `aws` and `cloudflare` classes, the providers SST bundles, so no version pinning is needed
  yet and a provider SST does not ship (`stripe`) stays locked; (2) arguments are plain values only, so a statement
  that uses another variable, a call, a spread or a template locks, as before; (3) only a statement carrying the
  designer's tag becomes editable, so hand-written Pulumi is never reformatted and keeps its comments (checked: a
  hand-written `new aws.sqs.Queue` with a comment inside stays byte for byte, and the test fails if the tag rule is
  removed); (4) no connections: it cannot be linked or linked to; (5) the assistant cannot add or edit one (its ops
  refuse an unknown kind, now with a test), so a model cannot write an IAM role with a wide policy through the
  canvas; (6) a Pulumi resource brings its provider's credentials into the deploy workflow, like an SST component of
  that cloud. **Not done:** `sst.Linkable.wrap` so a function can use one, other providers (needs the pinned
  manifest from step 3), and form fields from the provider's schema (the editor is JSON).

## Not verified

A real Cloudflare deploy; the minimum token scope per component; whether SST's Cloudflare classes outnumber the 17 in
our catalog; the GitHub environment and secret flow; WebContainer's containment end to end; Wasmer or unkernel
running Astro.

## About the reviews

The Claude and Agy seats ran as `omc team` workers with the models set explicitly (Agy `Gemini 3.8 Flash (Medium)`).
The Codex seat failed to start twice in the team runner, so it ran through `omc ask`, which ignores the model
setting: its banner shows it ran on `gpt-5.6-sol`, not the `gpt-6-luna` requested, at an unknown cost tier.
