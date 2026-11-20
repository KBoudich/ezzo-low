# ezzo-low: AI-driven low-code builder for SST apps on AWS and Cloudflare

Plan date: 2026-11-16. Status: six spikes passed, one parked (deploy). The monorepo exists: graph, catalog, sync, AI, preview and designer packages, running locally. No hosted service, sign-in or deploy yet.

## 1. What this is

An open-source builder with three ways to work on the same project:

1. **Canvas**: a draw.io-style designer where you drop components and wire them together.
2. **Chat**: describe the system or a screen, and an AI drafts the system design and the web
   frontend, in the style of bolt.diy. You bring your own model key (BYOK).
3. **Code**: a real SST v4 monorepo you can read, edit and take away.

All three edit one project. It deploys to your own AWS and Cloudflare accounts.

The reason this is tractable: SST's model is already a graph. Components are nodes
(`new sst.aws.Function("Api", {...})`), and `link: [...]`, `.route()`, `.subscribe()` are edges.
The canvas is a second view of the same thing, not a separate abstraction to keep alive.

## 2. Assumptions I made (correct any of these)

| #   | Assumption                                                                                                                                                                                                       | Why it matters                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A1  | **Changed by the owner.** Scope is the whole app: system design (infra + handlers) **and web frontends**, with AI chat as a first-class way to create both. Data modelling and CRUD generation still come later. | Roughly doubles the work before a public release. See §8.                                                        |
| A7  | **Confirmed: BYOK.** Users supply their own model provider keys; the project never pays for inference.                                                                                                           | No AI cost on the public instance; decides where keys live (§6b).                                                |
| A8  | Frontends are **generated code, not a drag-and-drop page builder**, in **any frontend framework SST supports** (owner's decision, 2026-11-16), not only React. The AI writes a normal project for that framework; you refine it by chat or by editing code. | A WYSIWYG page builder is a separate product. This is what bolt.diy does, and it keeps the output ordinary code. |
| A9  | The AI changes infrastructure through **typed canvas operations** (add component, connect, set property), not by writing `infra/*.ts` freely. It writes files directly only for frontend and handler code.       | Keeps AI output inside what the canvas can show and validate.                                                    |
| A2  | **Confirmed.** The project is open source, not sold. A user signs up and designs freely; to test or deploy they connect GitHub and their own AWS account (see A10). | Decides the whole security and runner design. No billing. Must be self-hostable. |
| A3  | The **project's file tree is the source of truth** (graph JSON + generated code). The platform stores it by default. **Changed 2026-11-17: deploying requires a GitHub repo** (the platform creates it); designing and previewing do not. Once a repo exists, it holds the truth. | Lets someone design without any account elsewhere, while deploy, history, PR stages and sync all live in git. |
| A5  | "Run/test" means deploying a personal test stage into the user's account through their repo's workflow, not a local `sst dev` session. | A hosted designer cannot run `sst dev` on the user's machine. |
| A6  | **SST v4, latest** (4.17.2 on npm as of 2026-11-16), for both the platform and generated projects. v4 moves to Pulumi AWS provider v7; SST's own docs say components need no code changes from v3.               | `ezzo` is still on v3, so do not copy its provider version pins.                                                 |
| A10 | **Owner's decision, 2026-11-17: deploys run in the user's own GitHub Actions, authenticated to AWS by OIDC.** The platform creates the repo, commits the generated project and a workflow, and monitors runs. It holds **no role into the user's AWS account**: the user creates one IAM role that trusts GitHub's identity tokens for their repo only. The SST Console model (we assume a role and run CodeBuild in their account) is kept only as a possible later fallback. | Removes the standing cross-account trust (the biggest security liability for an open source project), gives monitoring and history for free, and matches the planned code sync. Costs: GitHub is required to deploy; see section 7 and the risks. |
| A4  | Stack follows `ezzo` conventions: Bun workspaces, Hono + tRPC, Drizzle + Postgres, OpenAuth, React + Vite + Tailwind, Biome.                                                                                     | Reuse what you already operate.                                                                                  |

## 3. What the research found

**From the local `sst/console` checkout** (last commit there: Aug 2025)

- Account connection (`infra/connect.ts`): a public CloudFormation template creates an IAM role
  `sst-<workspaceID>` that trusts the Console's AWS account, with `sts:ExternalId = workspaceID`.
  It attaches `AdministratorAccess`. Copy the pattern, not the policy breadth.
- Deploys (`packages/core/src/run/codebuild-runner.ts`, `infra/autodeploy.ts`): the Console creates a
  CodeBuild project **in the customer's account** and starts builds there, with a versioned buildspec
  in S3, a public ECR build image, and EventBridge Scheduler for timeout monitoring and runner cleanup.
- State (`packages/core/src/state/index.ts`): it never parses source. It reads the Pulumi state and
  event log from the app's state bucket (`receiveUpdate`, `receiveLock`, `receiveSummary`,
  `refreshState`) to show resources and their relations.
- Stack: SolidJS, Hono, Drizzle, OpenAuth, Replicache moving to Zero, PlanetScale plus Postgres.
- Licence: not confirmed. Check the repo's LICENSE before copying code rather than patterns.

**From the local `ezzo` repo**

- `sst.config.ts` + `infra/*.ts` split, `home: "aws"`, eu-west-1, Cloudflare used for DNS only.
- A real gotcha recorded in its config: Pulumi validates a declared provider's credentials at init,
  so the `cloudflare` provider is only declared for stages that use it. The generator must emit
  providers conditionally the same way.

**From the web**

- SST v3 supports AWS and Cloudflare components in one config, and `home` can be either.
- SST's original team moved to OpenCode in 2025 and the repo is now `anomalyco/sst`, run with
  community maintainers. It is shipping: v4.0.0 came out in Feb 2026 and 4.17.2 in Oct 2026.
  The Console's future is less clear than the framework's.
- AWS Infrastructure Composer is the closest prior art: canvas and template stay in sync both ways.
  It can do that because CloudFormation is data. TypeScript is a program, so we need the rules in §6.
- Brainboard is diagram to Terraform; round trip from code is unconfirmed.
- Two sync patterns exist in low-code: database-canonical with git export (Appsmith) and git-first
  where the editor opens pull requests (Builder.io Fusion). A3 picks the second.
- Canvas libraries: React Flow (`@xyflow/react`, now v13) is MIT. tldraw needs a paid licence to remove
  its watermark. The draw.io embed is an iframe, which makes typed property panels awkward.
- Cloudflare Dynamic Workers (Worker Loader) run code supplied at runtime in an isolate. Reported as
  open beta in Aug 2026. Workers for Platforms is the GA option for per-tenant Workers.
- bolt.diy (MIT, about 20k stars): chat on one side, a workbench with editor, terminal, diff view and
  live preview on the other. It runs the generated app in the browser with WebContainers. It supports
  22+ providers including local ones (Ollama, LM Studio), and keeps API keys in browser cookies.
- WebContainers are not open source. StackBlitz says the API is free for open-source use and needs a
  commercial licence for production use in a for-profit setting. Anyone self-hosting ezzo-low inside
  a company would have to check that for themselves.
- Alternatives to WebContainers named in bolt.diy's issue tracker (Wasmer's JS SDK, Nodepod) turn
  out not to be plain open source either; see spike (f).

## 4. Architecture

```
      Browser (most of the product runs here)
 ┌───────────────────────────────────────────────────────────────────────────────────┐
 │ Canvas │ Chat │ Workbench: file tree, editor, live preview (in-browser Node runtime) │
 │ Sync engine (ts-morph, web worker) │ Model keys (BYOK, kept in the browser)          │
 └───────────────┬───────────────────────────────────────────────┬───────────────────┘
                 │                                               │ user's own key
            Cloudflare                                           ▼
 ┌──────────────────────────────┐                     Model provider (or local Ollama)
 │ App shell (Worker assets)    │
 │ Model relay Worker: stateless│        AWS (control plane, home)
 │   streaming, for providers   │        ┌──────────────────────────────────────────┐
 │   that block browser calls   │──tRPC─▶│ API (Lambda, Hono + tRPC)                │
 │ Collab room: Durable Object  │        │ Postgres (Drizzle): workspaces, projects │
 │   per project (Yjs)          │        │ Project files (S3)                       │
 │ DNS                          │        │ OpenAuth, EventBridge bus                │
 └──────────────────────────────┘        │ GitHub App webhooks                      │
                                         └───────────────┬──────────────────────────┘
                                                         │ GitHub App: create repo, commit, read runs
                                                         ▼
                                          ┌─────────────────────────────────────────┐
                                          │ User's GitHub repo                      │
                                          │  .github/workflows/deploy.yml           │
                                          │  Actions runner: `sst deploy --stage`   │
                                          │  posts outputs + state back to our API, │
                                          │  proving who it is with its OIDC token  │
                                          └───────┬─────────────────────────────────┘
                                                  │ OIDC: short-lived credentials,
                                                  │ role trusts this repo only
                                          ┌───────▼─────────────────────────────────┐
                                          │ User's AWS account                      │
                                          │ IAM role (created once by the user)     │
                                          │ Deployed app (+ user's Cloudflare)      │
                                          └─────────────────────────────────────────┘
```

Where each cloud is used:

- **AWS**: control-plane API, database, auth and event bus. Nothing of ours runs in a user's account.
- **Cloudflare**: app hosting, the model relay, real-time collaboration (one Durable Object per
  project), DNS. Also a deploy **target**: Worker, R2, D1, KV, Queue nodes in the palette.
- **Browser**: sync engine, AI orchestration, and the frontend preview. This keeps the public
  instance cheap and keeps model keys off our servers.

## 5. The graph model (the contract everything shares)

Stored in the generated repo as `lowcode/app.graph.json`, validated with Zod.

```ts
type Graph = {
  version: 1;
  app: { name: string; home: "aws" | "cloudflare"; region: string };
  nodes: Array<{
    id: string; // stable, survives renames
    kind: string; // "aws.Function", "aws.ApiGatewayV2", "cloudflare.Worker", ...
    name: string; // SST component name
    props: Record<string, unknown>;
    position: { x: number; y: number };
    file: string; // infra file that owns it
    managed: boolean; // false = hand-written, shown locked
  }>;
  edges: Array<{
    id: string;
    from: string;
    to: string;
    kind: "link" | "route" | "subscribe" | "schedule" | "dns";
    props: Record<string, unknown>; // e.g. { route: "GET /orders" }
  }>;
};
```

A **component catalog** (one entry per node kind) drives the palette, the property form, the legal
edge kinds, and the emitter. Generate the catalog's prop schemas from SST's own types in
`.sst/platform` so it tracks the pinned SST version.

v1 palette: `aws.Function`, `ApiGatewayV2`, `Bucket`, `Dynamo`, `Postgres`, `Queue`, `SnsTopic`,
`Bus`, `Cron`, `StaticSite`, `Nextjs`, `Secret`, `Email`, `Router`, and `cloudflare.Worker`, `Bucket`
(R2), `D1`, `Kv`, `Queue`.

## 6. Code sync rules

Generated repo layout (mirrors `ezzo`):

```
sst.config.ts            imports infra/*.ts, providers emitted conditionally
infra/<group>.ts         one file per canvas group, managed statements only
packages/functions/src/  handler stubs: written once, then owned by the developer
packages/web/            frontend app: AI- and user-written, never regenerated
lowcode/app.graph.json   the graph
```

1. **Canvas to code.** A deterministic emitter writes one statement per node, tagged
   `// @low:node <id>`. ts-morph replaces only tagged statements, so comments and hand-written code
   around them survive. Output is Biome-formatted. Each save is a commit on a `designer/*` branch.
2. **Code to canvas.** A GitHub App webhook fires on push. ts-morph reads `infra/*.ts`:
   `new sst.<ns>.<Comp>("Name", { literal props })` becomes a node; `link: [...]`, `.route()`,
   `.subscribe()`, `.notify()` become edges.
3. **Escape hatch.** Anything not statically readable (loops, conditionals, computed props,
   `transform`) becomes a locked "custom code" node that opens the file. It is never rewritten.
4. **Truth check.** After each deploy, reconcile the canvas with the real resource graph read from
   Pulumi state, the way the Console does. Mismatches show as drift badges, not silent edits.
5. **Conflicts.** The designer works on a branch; merging is ordinary git. The graph JSON is sorted
   and one-node-per-line so three-way merges stay readable.

Rule 3 is what keeps this honest: full round trip for the declarative subset, visible and safe
for everything else. Trying to round-trip arbitrary TypeScript is the way this project fails.

## 6a. Web frontends

A frontend is a node on the canvas (`aws.StaticSite`, later `aws.Nextjs` and `cloudflare.StaticSite`)
plus a folder of ordinary code.

- **Frameworks:** every frontend component SST ships is in the palette and can be placed, connected
  and emitted as code: Astro, Next.js, Nuxt, Remix, React Router, SvelteKit, SolidStart,
  TanStack Start, Analog and static sites on AWS; Astro, React Router, TanStack Start and static
  sites on Cloudflare.
- **Starter templates** are what make a framework usable end to end (project files, AI rules,
  preview). Two exist: React + Vite + Tailwind (static site) and Astro (server-rendered, AWS).
  Adding a framework means adding a template; the rest of the product reads the template.
- **Canvas connection:** connecting a frontend to an API writes the API's URL into the frontend's
  environment (`VITE_API_URL`, `PUBLIC_API_URL`, `NEXT_PUBLIC_API_URL`, depending on framework).
  The canvas knows the node and its connections; it does not model pages or components.
- **Preview depends on the framework.** A client-side app (React + Vite) previews with the
  open-source esbuild runtime. Anything with a server (Astro, Next.js, Nuxt, ...) needs a real dev
  server, which in the browser means WebContainers. So the "esbuild by default" recommendation
  from spike (f) now only covers client-side templates; supporting server frameworks makes the
  proprietary runtime a practical requirement for previewing them.
- **Workbench:** file tree, code editor, diff view and live preview, opened from the site node.
- **Preview:** the app runs in the browser behind a small runtime interface. Default: bundle with
  esbuild in the browser and load npm packages from a CDN (open source, sub-second). Opt-in:
  WebContainers for projects that need a real Node dev server (see spike (f) and §3 on licensing). API calls in preview go to a mock generated from the routes, or to the user's
  deployed test stage once one exists.
- **Ownership:** frontend and handler files belong to the user. The designer never regenerates
  them; the AI changes them only as reviewable edits.

## 6b. AI assistant (BYOK)

One chat, two kinds of output:

| The user asks for                                                    | The AI produces                                                                                 | How it is applied                                                                                   |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A system design ("an orders API with a queue and a nightly cleanup") | Canvas operations: `addNode`, `connect`, `setProp`, `removeNode`, validated against the catalog | Shown as a proposed change on the canvas; accept or discard. Code follows from the canvas as usual. |
| A frontend or handler ("a page that lists orders and creates one")   | File operations: write file, edit file, install package, run command                            | Streamed into the workbench bolt-style, visible in the diff view, previewed live.                   |

- **Context given to the model:** the graph, the catalog entries for components in use, the routes,
  and the relevant files. Not the whole SST documentation.
- **Providers:** Vercel AI SDK (already used in `ezzo`) for Anthropic, OpenAI, Google, OpenRouter
  and any OpenAI-compatible endpoint, which covers Ollama and LM Studio locally.
- **Keys:** stored in the browser only, per provider, entered in settings and validated on entry.
  Calls go straight from the browser to the provider where the provider allows it. For those that
  do not, a stateless relay Worker forwards the request and streams the reply; it stores and logs
  nothing. Self-hosters can instead set keys as environment variables for their own instance.
- **Later, optional:** workspace-shared keys encrypted with KMS, for teams.
- **Reuse from bolt.diy:** its prompt structure and file-action protocol are MIT and worth studying.
  I would borrow the patterns, not fork it: our shell is the canvas, and bolt.diy is a Remix app
  built around chat alone.
- **Guardrails:** AI never deploys by itself; deploy stays a user action. Infra changes are
  always a reviewable proposal. Generated code runs only in the browser sandbox until deployed.

## 7. Deploy pipeline (GitHub Actions + OIDC)

Decided 2026-11-17 (A10). Researched, not yet built.

1. **Connect GitHub.** The user installs the platform's GitHub App. The platform creates a repo
   for the project and commits the generated project plus `.github/workflows/deploy.yml` in one
   commit (Git Data API, no git binary). Needs the app's "Contents" and "Workflows" permissions.
2. **Connect AWS, once.** The user launches a CloudFormation stack we link to. It creates an IAM
   role whose trust policy accepts GitHub's OIDC provider, requires audience `sts.amazonaws.com`,
   and pins the token's `sub` claim to this repo and branch or environment. The role ARN is stored
   as an Actions variable on the repo. `sst deploy` creates IAM roles, so the role needs broad
   permissions; offer a permissions boundary and recommend a dedicated AWS account.
3. **Deploy.** The workflow runs on push to the main branch (stage `production`), on pull requests
   (stage `pr-<n>`), and by manual dispatch (a personal test stage). It uses the role through OIDC;
   no long-lived keys exist anywhere.
4. **Report back.** A final workflow step posts the deploy outputs and `sst state export` JSON to
   our API, authenticated with a GitHub-issued OIDC token whose audience is our API. We verify the
   token's signature against GitHub's published keys and check the repo claim, so no shared secret
   is stored. (Proposal, not yet tested.)
5. **Monitor.** The platform reads run status, jobs and logs through the GitHub API and receives
   `workflow_run` and `workflow_job` webhooks (HMAC-verified).
6. **Remove.** A manual-dispatch workflow runs `sst remove --stage`.

Known facts that shape the design (from GitHub's documentation and community reports, 2026-11-17):

- GitHub Apps historically could not create repositories in a personal account, only in
  organizations. A new fine-grained `repository_creation:write` permission now allows it for
  apps, but a community report says a repo created that way on a personal installation is not
  added to the app's repository list, so the app cannot push to it afterwards. **Unverified; the
  first thing the GitHub spike must test.** Fallbacks: create the repo with the user's own token
  through the app's user authorization flow, or have the user create it from a template.
- For repositories created after 2026-07-15, the OIDC `sub` claim contains immutable owner and
  repo IDs (`repo:owner@ownerId/repo@repoId:ref:...`). The role template must match that format,
  so the platform needs the IDs at repo creation.
- A workflow needs `permissions: id-token: write` to request an OIDC token.

## 8. Phases

Durations are my estimates for one developer working with coding agents.

| Phase                          | Outcome                                                                                                                                                      | Est.               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| 0. Spikes                      | Done: round trip, catalog, designer, AI to canvas operations, frontend preview and generation. Parked: deploy into a connected account.                      | done except deploy |
| 1. Foundation                  | Public repo, licence, SST v4 monorepo, OpenAuth, workspaces, Postgres schema, project file storage, tRPC API, CI, one-command self-host.                     | 2 wk               |
| 2. Designer                    | React Flow canvas, palette, property inspector with nested forms, groups, auto-layout, undo/redo, draw.io XML import/export.                                 | 3 wk               |
| 3. Codegen and in-browser sync | Emitter and parser as packages, sync in a web worker, handler stubs, code view, download as zip.                                                             | 2 wk               |
| 4. AI system design (BYOK)     | Provider settings, key storage, relay Worker, chat panel, canvas operations with accept/discard.                                                             | 2 wk               |
| 5. Frontend workbench          | Site node, starter template, file tree, editor, diff view, in-browser preview, AI file operations, typed API client, mock API.                               | 4 wk               |
| 6. Connect and deploy          | GitHub App, repo creation and commit, deploy workflow, one-time AWS role stack (OIDC), run monitoring from the GitHub API and webhooks, report-back endpoint, stages (production, pr-N, test), remove. Frontend deploys with the rest. | 3 wk               |
| 7. State and drift             | State ingestion, resource view, outputs and URLs, drift badges, function logs. Preview can call the deployed test stage.                                     | 2 wk               |
| 8. Two-way sync with GitHub    | Push webhooks to canvas, branch and PR flow, conflict handling. Reuses the GitHub App from phase 6.                                                           | 2 wk               |
| 9. Cloudflare                  | Cloudflare target nodes, Durable Object collaboration, token handling.                                                                                       | 2 wk               |
| 10. Data layer                 | Entity nodes to Drizzle schema + CRUD API, which the AI can then build screens against.                                                                      | open               |

That is about 23 weeks to phase 9, up from 16 before frontends and AI were added. The first
version worth showing is the end of phase 5: design by canvas or chat, generate a frontend, preview
it, all without an AWS account. The first real deploy is the end of phase 6.

Spikes (e) and (f) come before more product work for the same reason as the first ones: they test
whether a model reliably produces valid canvas operations from the catalog, and whether a generated
frontend can be previewed in the browser under an open-source licence story we are comfortable with.

### Monorepo status (2026-11-16)

Bun workspaces under `packages/`, Biome, TypeScript, a CI workflow, 33 tests.

| Package | State |
|---|---|
| `graph` | Schema, ids, sample project. |
| `catalog` | 64 components extracted from SST 4.17.2 (v1 duplicates excluded, frontends included); hand-written connection rules for Function, ApiGatewayV2, Queue, Cron; `link` for anything with a `link` prop. |
| `sync` | Emit, parse, patch, and `projectFiles` (the whole deployable project as a file map). `check:sst` typechecks generated code against SST's types. |
| `ai` | Canvas operations with validation, prompt built from the catalog, checked file writes for frontends, OpenAI-compatible client with the `tool_choice` fallback. Eval via `bun run ai:eval`. |
| `preview` | esbuild-in-browser runtime (default) and WebContainer runtime (separate entry point). |
| `web` | The designer: canvas, palette, property panel, two-way code panel. |

Added since: a `templates` package (React + Vite and Astro starters, each installed and built
for real by `check:build`); the catalog now has 64 components including all of SST's frontends;
a `url` connection from a frontend to an API; and the assistant panel in the designer (key and
model settings kept in the browser, proposal shown on the canvas, accept or discard).

Model eval after adding frontends to the prompt (7 requests x 4 models, 2026-11-16): 27 of 28
did what was asked and all 28 were valid and typechecked. The miss: Claude Haiku 5.5, asked to
remove the nightly cleanup, removed the cron but left its function.

Findings worth remembering:
- Astro 7 does not work with `astro-sst` 3.1.4 (the adapter imports an export Astro 7 removed),
  and Astro 7 needs Node 22.23.4 or newer. The Astro template is pinned to Astro 5, which builds.
- Cloudflare Astro needs a different adapter; it has no template yet.

**Workbench (2026-11-16).** Opened from a frontend component that has a starter. File list,
editor, live preview, and an assistant that writes files as a proposal you accept or discard;
the proposal is shown in the editor and the preview first. The API client is generated from the
routes of the API the frontend is connected to and is read-only; with no API URL it answers from
an in-memory stand-in, so screens can be tried before any deploy. The project (canvas, code,
files) is saved in the browser's local storage until there is a server to save it to.

Checked in Chrome with the React + Vite template: preview starts, typed edits and accepted
proposals show up in it, a refused write (`package.json`) is reported, the project survives a
reload. The assistant path was exercised with the fake endpoint, not a real model.

**Known problem: the Astro preview does not start.** In a WebContainer, `npm install` for the
Astro starter prints its first lines and then stalls (over two and a half minutes, no registry
activity), and the tab eventually became unresponsive. The same runtime on the same page installs
the React + Vite starter in 13 seconds, so it is specific to the Astro project's dependencies
(`astro` 5 and `astro-sst`), cause not yet found. The Astro starter itself is fine: it installs
and builds outside the browser. Until this is solved, Astro projects can be edited and generated
in the workbench but not previewed.

**Assistant at larger scale (2026-11-16).** The same four models, real calls through OpenRouter,
temperature 0, one retry. "Small" is the original 8 components, "wide" is 18 (adds topics, event
buses, VPC, Postgres, Next.js, email, realtime, router, Redis, auth), "all" is the whole 64.

| Palette | Cases per model | Prompt | Sonnet 5.5 | Haiku 5.5 | GPT-6 Luna | DeepSeek v4.1 Flash |
|---|---|---|---|---|---|---|
| small (8) | 8 | ~3.8k chars | 8/8 | 7/8 | 8/8 | 8/8 |
| wide (18) | 12 | ~7k chars | 12/12 | 12/12 | 12/12 | 12/12 |
| all (64) | 12 | ~18k chars | 12/12 | 10/12 | 12/12 | 12/12 |

Cells are cases that did what was asked, were valid and typechecked against SST. The new cases:
a Postgres database in a VPC, an SNS fan-out, a bucket trigger, a Next.js storefront, and a
three-request conversation ("add a nightly job", then "make it run at 2am").

- The whole palette works. Cost is tokens, not accuracy: about 10k tokens per request on the full
  palette against 3.7k on the small one (Sonnet), so a curated default with the rest available is
  still cheaper. The designer's assistant now offers the 18-component palette.
- Only Haiku slipped on the full palette: one image-pipeline run it could not repair, and one
  nightly job where it did not use `aws.Cron` (which cron component it chose was not checked).
- A Haiku failure on the small palette also appeared once in the full-palette run and once earlier
  in the small run, though temperature is 0: answers are not fully repeatable.
- Required props now matter: a database needs its VPC. The assistant is told which props are
  required and which connection supplies them, and a change that leaves one missing is reported
  to the model as unfinished, so the retry can fix it, and to the person as "Still needed".
- Conversation memory works: the three-request case passed on all four models when earlier
  requests and their effects are shown to the model. The designer keeps a request as history only
  once its proposal is accepted.
- Limits: 12 cases is still small; cases are structural checks, not design review; the model
  never saw a canvas larger than about 12 components; frontend generation was not re-run with a
  real model against the new generated API client.

**Three more spikes, delegated and reviewed (2026-11-16).** Two Codex workers and two Antigravity
workers each took one spike in an isolated git worktree; the coordinator reviewed every diff,
re-ran the checks, probed claims independently, and sent findings back until each passed. Workers
ran with all permission prompts off (that is how `omc ask` launches them), with AWS credentials
removed from their environment and a hard-rules brief; transcripts were scanned afterwards.
Review found real defects in three of the four first deliveries, none visible from green tests.

*Which providers allow browser calls* (`docs/provider-browser-access.md`, real unauthenticated
preflights): OpenRouter, OpenAI, Anthropic, Google Gemini, Mistral, DeepSeek, Groq, Together,
Fireworks, Perplexity and Cerebras allow direct calls with an Authorization header. xAI does not:
it answers `Access-Control-Allow-Headers: *`, which the Fetch spec says does not cover
`Authorization`. So the relay Worker is needed for xAI only. Whether Cerebras error responses are
readable by a browser is unknown without a real key. Ollama and LM Studio were not running.
Review caught a wrong Anthropic row: the first probe omitted the headers the real client sends.

*Cloudflare code generation* (merged): rules for Worker, Queue, Cron and storage components; an
app-level `home`; providers declared only when used; queue consumers and cron workers emitted
inline exactly once (SST takes a handler or inline config there, not a Worker component); role
correct stubs (handlers on the default export, which is the only place the runtime looks). A
Cloudflare-only and a mixed project now typecheck against SST's types, with a built-in negative
check. Review caught: a broken round trip, duplicate workers, and stubs that would never have
run. Not verified: deploying any of it to Cloudflare.

*Real-time collaboration on a Durable Object* (merged, `packages/collab`): ran on the real
`workerd` runtime through Miniflare. Two clients editing the graph and a file concurrently
converge, a late joiner gets the full state, state survives a runtime restart, local round trip
is about 1 to 2 ms, a sample project plus React starter persists at about 13 KB. Open problems:
the whole document is stored under one key, which Cloudflare caps at 128 KiB, so production needs
incremental updates with compaction; no authentication on rooms; true hibernation eviction cannot
be forced locally; the package's main entry mixes client and server code; the Cloudflare types
are hand-written.

*Reading deployed state* (merged, `packages/state`): a real SST 4.17.2 deploy with `home: "local"`
and non-cloud providers (no AWS), through deploy, refresh, a changed deploy, a deliberate failed
deploy and removal. Findings:
- `sst state export` prints the full Pulumi snapshot (resources, types, parents, dependencies,
  outputs) as JSON; this is the supported way to read state for any `home`, so the deploy runner
  should call it and send the JSON back. The export carries **no update history**.
- Update history exists only in Pulumi's event log (newline-delimited JSON), which SST writes to a
  transient file per update (`.sst/pulumi/<update-id>/eventlog.json`) while the command runs. A
  runner that wants history has to copy it before the job ends. The human-readable log is
  best-effort only.
- A failed update leaves the previous resources in the export and records the failure in the
  event stream; after removal the export has no resources.
- Every one of the 64 catalog kinds maps to its Pulumi type, generated from SST's sources.
- Review caught: hand-assembled history in the first delivery, a disk-only API, and (at merge) a
  hardcoded local path in a tracked file and a type break from the earlier Cloudflare change.
- Not verified: the layout of state and history for `home: "aws"` (an S3 bucket), which needs AWS.

*GitHub deploy flow, first half (2026-11-16/17): packages, delegated and reviewed.* Two Codex
workers and one Antigravity worker built `packages/github`, `packages/trust` and
`packages/deploy` in parallel worktrees; the coordinator re-ran the checks, wrote probes
independent of the workers' tests, and sent findings back. What review caught, none of it visible
from green tests:
- *trust:* the token verifier let a repository **name without an owner match any owner**, and
  an omitted `expected` option accepted a token from **any repository on GitHub** (both fixed:
  owner and repo are now required, numeric ids enforced, names compared case-insensitively). A
  later "fix" rejected every real token because GitHub sends `repository_id` as a **string**; the
  fixtures had used numbers. Fixtures now mirror GitHub's documented example token.
- *github:* the log download used the run-archive endpoint (a ZIP) as if it were text; the client
  sent its token to any host named in a pagination `Link` header; branch names with slashes were
  encoded in a way GitHub probably rejects. Every endpoint now goes through a helper typed
  against GitHub's OpenAPI `paths`, so an invented path or disallowed method fails the compiler.
- *deploy (in progress):* the generated check job failed on every fresh repo (SST's types do not
  exist until `sst install`, and `@types/node` was missing); closed pull requests could not be
  removed; the report script substituted invented values for missing ones; truncated state
  exports were unparseable JSON.
Lessons: a fake server written from the client's own assumptions cannot reveal a wrong
assumption, so tie fakes to an independent source (OpenAPI types, documented example tokens) and
run the generated artifact itself (`check:fresh`). Merged: `trust`, `github`. Pending: `deploy`.
Still unverified until the live check: the API version header, slash branch names, whether a
GitHub App can push to a repo it created in a personal account, the real token claims, and that
the generated workflow runs green on GitHub.

**Local mode and the dev stage (2026-11-17).** Added before the GitHub integration, at the owner's
request, so the product can be run and reviewed on one machine. `bun run dev` starts a local
server (`packages/server`) and the designer. Stacks are real SST project folders on disk. The Dev
stage panel runs `sst install`, `diff`, `deploy`, `remove` and `state export` for a stack in a
stage fixed to `dev`, using an AWS profile on the developer's machine (no GitHub and no OIDC;
those remain the production path), streams the log, and shows the deployed resources, URLs (the
generated config now returns each API and website URL) and drift from the real state export.
- Safety lives in the server: stage is a constant; every AWS-touching run asks AWS who the
  profile is and requires the confirmed account id to match; loopback only; Host and Origin
  checks against DNS rebinding and cross-site requests; a custom header for anything that changes
  state; stack ids and file paths are validated against traversal; one run per stack.
- Verified in Chrome against the real server with AWS and deploy-type `sst` commands simulated
  (the real `bun install` and `sst install` ran): create, autosave to disk, reload, the account
  gate, install, deploy log streaming, state read-back, cancel, two-step remove, delete, and the
  server-down screen. The three safety gates were mutation-tested (disabling each makes a test fail).
- **Not verified: a real deploy to AWS from this panel.** That needs the owner at the keyboard
  choosing the account. Also unverified: that real `sst state export` output yields URLs in the
  panel (the config returns them as stack outputs, which the reader handles, but no real deploy
  has produced one), and how long a first deploy takes.
- Bugs found by running it rather than reading it: a dev script that left both servers running
  after Ctrl-C (a `bun run` wrapper does not forward the signal), and a proxy 500 that was shown as an
  ordinary error instead of "server not running".

**Testing before production: the cloud preview (2026-11-17).** Decided after comparing the
options with Codex, Antigravity and web research (SST's own docs, Vercel and Netlify previews,
Bolt/WebContainers, Pulumi). Answer to "I have no domain yet": none is needed, because AWS and
Cloudflare give every app a default URL; a custom domain is only a production step. The order we
build the test paths in:
1. Free browser checks (canvas validation, in-browser frontend preview), labelled as simulated.
2. **Test in cloud (built, see below):** a button deploys a `preview-<login>` stage to the user's
   own AWS through the user's own GitHub Actions. Explicit click only, never on every push.
3. A local agent running `sst dev` for the fast loop (later). The self-hosted local server is
   already most of it. Open question: whether a browser lets an HTTPS page call `127.0.0.1`
   without a prompt; not checked.
Not building: platform-hosted sandboxes (the platform would pay for and defend arbitrary user
code), our own emulator of AWS or Cloudflare, or any claim that a green canvas proves the backend
works.

**Emulator-first testing: researched, spiked, and shelved (2026-11-19, owner's decision).** The idea
was a stage before Test in cloud that runs a stack on a third-party emulator (Floci, the official AWS
Emulator, Miniflare) with no cloud account. It was set aside because it needs a second runtime, never
replaces Cloud preview (fidelity gaps), has no deploy target for Cloudflare, and drifts from the
tool's purpose. The one tested result worth remembering: SST 4.17.2 deployed a Bucket, Queue,
Function and ApiGatewayV2 into Floci and the Function, the API route, an S3 object and an SQS message
all worked. Full findings, the spike setup, the failures and what would revive it:
`docs/emulation-research.md`.

What is built for step 2: `previewStage`/expiry rules (`packages/deploy`), an idle-cost warning
for VPC/databases/load balancers/container services (`packages/catalog`), a server preview
service and routes (`packages/server`), and the **Test in cloud** panel (`packages/web`).
- It dispatches the generated workflow (`workflow_dispatch`, `action=deploy|remove`, the stage) on
  the repository's default branch, follows the run, and shows URLs, resources and drift from the
  state the workflow reports back.
- The report is believed only if its GitHub OIDC token verifies for the linked repository (name,
  owner id and repository id pinned, default branch only, audience is this server's origin) and
  the body agrees with the token's repository, run, attempt, sha and ref, and with the last
  request's stage and action. Everything before the token is verified answers the same 401, so the
  route cannot be used to learn which repositories are linked. Run ids only grow: an older report
  is refused as a replay. Our own clock, not the repository's, starts the time limit. Two stacks
  cannot share a repository, and a repository cannot be swapped while a preview exists.
- A run is bound to the preview by branch as well as by time. If it cannot be found, the preview
  stays "starting" and then "unconfirmed" after five minutes; Remove stays available.
- Expiry was first enforced by the control plane alone, on the belief that GitHub does not record a
  stage's age. That was too strong: the run history does, once run names carry the stage, and the
  later section below moves the main enforcement into the user's repository. The server's own
  sweep remains as a second line. The 24 hours count from the deploy request, so a deploy whose report never arrived,
  or that failed half way, is removed too; a failed remove is retried after 30 minutes. The server
  checks every ten minutes, so this only works while the server is running.
- The preview is per person (`preview-<your GitHub login>`), keeps its own state file so it never
  overwrites the local `dev` stage's state, and shows results only while the phase is "deployed".
- Mutation-tested: each of skipping the token/body check, the replay guard, the action match, the
  branch match, stale-run handling, trusting the repository's timestamp, a per-owner stage, and
  an expiry that ignores unconfirmed or failed runs makes a test fail. A second review of the
  fixes found six more, also fixed and mutation-tested: a remove workflow started every 30 minutes
  for ever when no report arrives (a remove run GitHub says succeeded now counts as removed, and the
  sweep gives up after five tries), a run bound to another workflow or another person's dispatch
  (now matched by workflow file, branch and actor), a re-run's report refused as a replay (now
  compared by run id and attempt), a run missed at dispatch time never bound later (now looked for
  again), two simultaneous requests both dispatching, and a report overwritten while a dispatch was
  in flight (one request at a time per stack, in this process). An independent security
  review found ten problems in the first version (a preview stuck "deploying" and never
  cleaned up, weak run binding, a per-organisation stage, failed runs never swept, re-linking,
  a lookup oracle, state saved before it was checked, a trusted timestamp, stale results, an
  unvalidated id); all are fixed and tested.
- **Not verified against real GitHub or AWS.** Tests use a fake GitHub client and a locally signed
  token; nothing has dispatched a real workflow, received a real OIDC token, or deployed.
- Known gaps: the per-stack lock lives in one server process (several instances would need a shared
  lock); whether a repository id is linked can in principle be told apart by response time, though
  not by response; the public report route has no rate limit, and does a 1 MB JSON read and a scan of
  stack records before a token is verified. There is no GitHub sign-in yet (local mode takes a fine-grained token pasted into the panel, kept in `~/.ezzo-low/github-token` with mode 600, or `EZZO_LOW_GITHUB_TOKEN`; the SaaS needs
  the GitHub App flow), no step that creates the repository, sets the OIDC role and commits the
  workflow (the integration phase), no per-user isolation, and the report endpoint only exists
  when `EZZO_LOW_PUBLIC_URL` is set to an address GitHub can reach.

**Scoped deploy role instead of AdministratorAccess (2026-11-18).** The first real run showed the
role was admin, and the owner rejected that. SST's own IAM guide (sst.dev/docs/iam-credentials) gives
scoped statements for what SST bootstraps (the `sst-state-*` and `sst-asset-*` buckets, the
`sst-asset` ECR repository, SSM parameters) and leaves "Deployments" as a placeholder (`Action: *`,
`Resource: *`) to fill in for the app. It gives no per-component list; for tightening it suggests
sandbox accounts with admin, or IAM Access Analyzer over CloudTrail activity. We fill the placeholder
from the stack. Two independent security reviews shaped it; the second also read SST's source.
- **The generator** (`packages/trust/src/scoped-policy.ts`, a pure function) maps every AWS catalog kind
  to the services it needs. A test fails if a kind is missing or stale; an unknown kind refuses scoped
  mode instead of silently allowing it. Certificates and DNS only when a component has a custom domain.
- **Names are matched by the stage, not the app.** SST names a resource `<app>-<stage>-<name>`, but it
  shortens the app part, or drops it, when a name is too long (`platform/src/components/naming.ts`).
  For the first real stack a Lambda is `url-shorten-preview-kboudich-CreateLinkFunctionFunction-…`; a
  policy keyed to the whole app name would have refused it. Resources are matched by `*-<stage>-*` and
  `<stage>-*`. The cost: another app in the same account using the same stage name is in reach, and a
  stage that is a hyphen-prefix of another (`preview-karim` and `preview-karim-dev`) overlaps. Regional
  services are also limited to the stack's region.
- **SST does not always keep the stage (found by the three-seat review of the first version).** It
  shortens a name to the service's limit (64 for a Lambda or an IAM role, 63 for an S3 bucket, 80 for a
  queue or state machine): `room = limit - 9`; when `len(name) + len(stage) + 2 >= room` the app is
  dropped, and once `len(name) + len(stage) + 1 > room` the stage is cut; at `len(name) + 1 >= room`
  both are gone. `name` is the child's Pulumi name, the component's name plus a suffix SST adds
  (`CreateLinkFunction` + `Function`). A name that lost its stage is refused by the policy, and a cut
  stage can match a shorter stage's patterns. So `packages/trust/src/sst-naming.ts` models the rule
  (tested against a copy of SST's own function for every stage length, name length and limit) and
  the generator refuses a stack with a component whose names would lose the stage, saying which and
  the longest name that works (for stage `preview-kboudich`: a Function at most 30 characters). The
  panel shows the same and disables the scoped option; full access is never blocked by names.
  Limits: the child suffixes are a table for the common kinds (Function, Dynamo, Bucket, Queue,
  SnsTopic, the API Gateways, Cron, StepFunctions, StaticSite and the site components, checked against
  SST 4.17.2's real names and SST 3.17's source); other kinds use a generous estimate and say so;
  resources made by nested components (a table's subscribers, a bus's subscribers) are not modelled.
  Another stack's roles made without this check (full access) can still carry cut stage names.
- **Stage isolation for secrets:** SSM access is limited to `/sst/passphrase/<app>/<stage>` and
  `/sst/<app>/<stage>/*`, so a preview role cannot read production's secrets. The shared bootstrap record
  is read-only after SST has bootstrapped.
- **IAM is where escalation happens.** Roles only for this stage; creating a role or changing its
  permissions only with `iam:PermissionsBoundary` equal to a boundary policy made in the same stack;
  PassRole only to services the stack uses (and the statement is left out when there are none); no
  `iam:UpdateAssumeRolePolicy`, which would let a role be handed to an outside account; explicit Denies
  on changing or deleting the boundary, removing it from a role, or putting any other boundary on one.
  Putting OUR boundary on a role is allowed (that is how roles made earlier are brought under it), and
  detaching or deleting a role's policies is not tied to it, since taking permissions away cannot
  escalate. The deploy role's own name (`ezzo-low-<app>`) must not match the names it may manage.
- **The boundary must be narrow by itself.** The first version allowed `<service>:*` on every resource.
  Review showed why that fails: the workflow writes whatever policy it likes into a role it creates, so
  the effective permissions are the boundary, and `lambda:*` on `*` would let a bounded role overwrite the
  code of any other function in the account and take over that function's role. The boundary now lists
  runtime data access only (read and write this stage's tables, buckets, queues, topics, streams, state
  machines and secrets; invoke its functions; write its logs). A service with no entry gives the app's
  roles nothing, so a function that needs it is refused and the panel names the action. Tests evaluate
  the boundary against another app's function, table, bucket and secrets, and another stage's secrets.
- **Bootstrap permissions are first-deploy only.** Once SST has bootstrapped the region (its
  `/sst/bootstrap` parameter exists) the role no longer gets: creating the shared buckets and their policies
  (a bucket policy could grant outsiders access to every app's state), creating the ECR repository,
  writing the bootstrap record, or AppSync on every API. The check treats only "parameter not found" as
  not bootstrapped; any other error stops the setup rather than guessing. ECR is limited to push and
  pull, not `ecr:*`.
- **Refused outright:** `ecs:ExecuteCommand`, `ssm:StartSession`/`SendCommand`, sharing EC2 or RDS
  snapshots and images, and Cognito admin password and auth actions. A deploy never needs them, and on
  services AWS does not let us name they would let a workflow act as another workload.
- Full access still exists, behind an explicit confirmation; roles made before this change show as full.
  The generated `sst.config.ts` puts the boundary on every `aws.iam.Role` with `$transform`, reading it from
  `EZZO_PERMISSIONS_BOUNDARY`, which the workflow fills from the `AWS_PERMISSIONS_BOUNDARY_ARN` variable
  (unset locally, so `sst dev` is unaffected). A failed run's log is read for "is not authorized to
  perform: x:y" and the panel lists the refused actions.
- **Honest limits.** Much narrower than AdministratorAccess, not minimal. For services AWS does not let us
  name (API Gateway, CloudFront, Cognito, SES, EC2, ECS, RDS, ElastiCache) the role can act on any
  resource of that service in the region or account, minus the refused actions above, so other apps' API
  integrations, CloudFront origins or Lambda event-source mappings can be changed. The state bucket is
  shared by every SST app in the account. PassRole cannot be tied to the boundary, so a role left
  unbounded by an earlier full-access deploy could be handed to a new function until it is brought under
  it. The boundary allows `ses:Send*` on every identity and a VPC function's network-interface actions
  in any VPC. The boundary and the `$transform` live in the repository, so anyone who can push can
  remove the transform; only IAM is a real control, and it is the boundary condition that stops a role
  without one being created. Some SST components use names or paths nobody has checked (SST's CLI, which
  writes the passphrase and secrets, is not in the source we read). **None of it has deployed on real AWS
  yet:** the first run may be refused an action nobody predicted, and the diagnosis above is how it is
  found. After a few real runs the right move is SST's own advice: let IAM Access Analyzer generate the
  policy from CloudTrail.

**Repository and AWS role created from the panel (2026-11-18).** Until now the user had to create
the repository, commit the generated workflow files and make the AWS role by hand, and the panel
did not say so. The owner chose to have ezzo-low do it.
- **Repository.** `POST /api/stacks/:id/repo` creates a private repository on the signed-in account,
  links it, and commits the stack's project and the five generated deploy files to its default branch
  through the Git Data API. The repository is linked before the commit, so a failed commit leaves
  something to retry with **Push latest changes**. Pushing is allowed only to a repository ezzo-low
  created (`createdByUs`), so a repository the user linked is never overwritten.
- **AWS role.** `POST /api/stacks/:id/aws-role` is gated like a dev-stage deploy: a profile, and the
  account id typed by the person, compared with what AWS says the profile is. It then runs one
  CloudFormation stack with the user's own profile: the role trusts only this repository, by id (the
  immutable subject format, which repositories created after 2026-07-15 use), on its default branch,
  with AdministratorAccess because SST creates IAM roles. It reuses GitHub's identity provider when the
  account has one, reads the role's ARN back, refuses one outside the confirmed account, and sets the
  `AWS_ROLE_ARN` repository variable. It runs in the background with a status. Offered only for
  repositories ezzo-low created.
- **Token.** Creating a repository needs a broader token than running workflows: Administration,
  Contents, Workflows and Variables as well as Actions, with access to all repositories. The prefilled
  link asks for them; only `actions`, `administration` and `contents` are confirmed parameter names in
  GitHub's documentation, so `workflows` and `actions_variables` are best effort and the panel tells
  the user to tick them if GitHub did not. Each refusal names the missing permission. The user is told
  they can narrow the token to the one repository afterwards.
- An independent review found no way for an outsider to assume the role or use the token, and six
  defects, all fixed and mutation-tested. The serious one: running the role setup a second time found
  the provider the first run had created, deployed with "do not create it", and CloudFormation would
  have deleted GitHub's identity provider for the whole account. The provider is now retained on delete
  and replace, and a stack that owns it keeps creating it. Also fixed: the background job re-checks that
  the repository is still the one that was checked and still ours (a direct request could swap it
  mid-job); the AWS account is asked again just before the deploy; a saved role is not shown as done for
  a different repository; the token file is written privately under a temporary name and moved into
  place, so a link left at the path is replaced rather than followed; pushes are limited to 300 files and
  8 MB; deleting a stack that has a deploy role asks first and says how to remove it; and the UI names
  the real branch instead of "main".
- **Not verified:** all of it against real GitHub and AWS. Open questions: whether a fine-grained token
  with "All repositories" can create a repository on a personal account (the permission is documented,
  the scoping to a not-yet-existing repository is not), and whether the Git Data API accepts files
  under `.github/workflows` with the Workflows permission.

**Results without a public address, and expiry without ezzo-low (2026-11-18).** The first version
needed GitHub's servers to reach ezzo-low, which a laptop cannot offer, and the 24-hour removal
needed ezzo-low to be running. Both now live in the user's repository and on GitHub:
- The generated workflow always writes the report to `ezzo-report.json` and uploads it as the
  artifact `ezzo-report-<attempt>` (per attempt, because a re-run cannot reuse a name). The report
  script writes the file before it asks for a token or pushes anything, so a failed push cannot lose
  it. Pushing to `PLATFORM_REPORT_URL` stays as an option.
- When a run finishes, the server lists the run's artifacts with its own token, downloads that one
  (the redirect to GitHub's storage is followed by hand so the token never reaches the other host,
  with a size cap), reads one named file from the ZIP, and applies the report through the same checks
  as a pushed one. The evidence is what GitHub's API says about the run (repository, run, attempt,
  commit, branch) instead of an OIDC token, and the time limit counts from GitHub's finish time.
- The generated `preview-expiry.yml` runs hourly in the user's repository with only
  `actions: write` and `contents: read`. Run names are now "<action> <stage>", so it can see the
  history; it asks for a `remove` of any `preview-*` stage whose latest deploy is over 24 hours old
  (a failed deploy included), retries a failed remove after 30 minutes and stops after five in a row,
  and never matches production, dev or pull-request stages. The server sees such a removal in the run
  history and shows the preview as removed, and its own sweep no longer asks twice.
- An independent review of this part found no way to forge or misroute a report (an artifact can
  only be put on a run by that run's own jobs, and the evidence is bound to the run we dispatched),
  and eight things to fix, all fixed and mutation-tested: the upload step could turn a green deploy
  red (now `continue-on-error`); a ZIP with thousands of entries could stall the server (now at most
  four entries, first match only); the panel's refreshes could burn the user's GitHub rate limit and a
  stalled request could hold a stack's lock (finished runs are looked at once per 30 seconds, every
  GitHub call has a timeout); a re-run was dated by its first creation (now by `run_started_at`); a
  requested deploy or remove with no AWS role ended green, which fooled the expiry workflow (now it
  fails); the run-history reconcile trusted a run name alone (now also the workflow file, branch and
  that nothing deployed afterwards); the pull path skipped the branch and event checks the push path
  makes; and the report artifact sat in the repository for seven days.
- The artifact holds the state export (resource inventory, ARNs, account id, and any plaintext
  environment variables or outputs), readable by anyone who can read the repository. It now lives one
  day at most and ezzo-low deletes it as soon as it has read it; repositories are private by default.
  Encrypting it to a key ezzo-low holds would remove the exposure and belongs with the integration
  phase, where that key can be managed.
- Known: `bun audit` reports zod 3.25.76 (memory exhaustion on oversized collections, fixed in 4.x)
  for the whole workspace. Upgrading is a major change across every package, so it is left for its
  own piece of work; reports are size-limited before they reach zod (1 MB pushed, 2 MB from an
  artifact).
- Mutation-tested like the rest. Gaps: the generated files only exist in a repository once the
  integration phase commits them; GitHub pauses scheduled workflows in a public repository after 60
  days without activity; both the repository's workflow and the server may ask for a remove, which the
  per-stage concurrency group makes harmless; a report artifact is repository-authored content, so it
  is trusted to the same degree as the repository, no more.

Not in the monorepo yet: project storage on a server, API, auth, the platform's own
`sst.config.ts`, deploy. Each assistant request is independent: it sees the current canvas or
files, not earlier messages. The editor is a plain text area (no syntax highlighting, no diff view).

Licence: MIT (owner's decision, 2026-11-16).

### Spike results

The spike code lived in a `spikes/` folder that has since been deleted; what was worth keeping
is in `packages/`. Paths below are historical.

**(a) Round trip: passed, 2026-11-16.** Code in `spikes/roundtrip` (throwaway).

- Six components (`Function`, `ApiGatewayV2`, `Bucket`, `Dynamo`, `Queue`, `Cron`) and four edge
  kinds (`link`, `route`, `subscribe`, `schedule`).
- 11 tests pass: graph to code to graph is lossless; hand-edited props and hand-written components
  are picked up; non-literal code becomes a locked node; canvas edits patch the file while
  hand-written code survives byte-for-byte.
- The generated project typechecks against the real SST 4.17.2 platform types.
- Known gaps: canvas positions are not in code (they live in the graph JSON); if a hand edit makes
  a managed statement reference something declared later in the file, the patcher does not reorder;
  a managed node may only link to variables declared in the same file.

**(b) Deploy into a connected account: redesigned 2026-11-17 (A10).** Now two halves. First half, no AWS: GitHub client and app authentication, repo creation and commit, the deploy workflow, webhook and OIDC token verification, run monitoring, and a live check of the OIDC token format in a throwaway repo. Second half, needs the owner present: the AWS role stack and a real `sst deploy` from Actions. Nothing has been deployed to AWS.

**(c) Catalog from SST's own types: passed with a caveat, 2026-11-16.** Code in `spikes/catalog`.

- Reads `.sst/platform/src/components/{aws,cloudflare}` from an installed SST 4.17.2 project and
  produces `out/catalog.json`: 58 constructible components (44 AWS, 14 Cloudflare), 47 linkable,
  with each prop's type, description, default and deprecation, plus public methods
  (`route`, `subscribe`, `notify`, ...) as candidates for connection types.
- Caveat: of 324 non-deprecated props, only 121 (37%) map to a simple form control (text, number,
  switch, select, duration, size). 152 are nested objects, arrays or mixed unions and 51 are
  `transform` hooks. The property panel needs recursive forms for nested objects, and a JSON
  fallback, before it covers most real configuration.
- Six components appear twice because SST keeps a v1 class with the same name; the catalog must
  key on the exported name (`Postgres` vs `PostgresV1`).
- Connection types still need hand-written rules per component: types alone do not say that
  `queue.subscribe(fn)` is an edge to a function.

**(d) Designer canvas: passed, 2026-11-16.** Code in `spikes/designer` (`bun run dev`, port 5199).

- React Flow 13 canvas, searchable palette of all 52 catalog components, property panel generated
  from the catalog, editable code panel.
- Verified in Chrome: changing a prop in the panel rewrites the code; typing a new component and
  route into the code adds the node and connections on the canvas; removing a link in code removes
  the edge; non-literal code appears as a locked node and is left untouched; dragging between two
  nodes creates the right connection type and invalid pairs are refused.
- ts-morph runs in the browser, so sync needs no server round trip. Cost: the production bundle is 7.7 MB, so it
  should be loaded lazily or moved to a web worker.
- React Flow is now v13, not v12: change handlers receive a changeset object, not an array.
- Not built: undo/redo, auto-layout, groups, multi-file projects, nested property forms, renaming a
  component without breaking hand-written references to its variable.

**(e) AI to canvas operations: passed, 2026-11-16.** Code in `spikes/ai-ops` (`bun run eval`).

- Five operations (`addNode`, `connect`, `setProp`, `removeNode`, `disconnect`) that refer to
  components by name. Each is validated against the catalog and the connection rules; a bad one
  is skipped with a message specific enough to feed back to the model
  ("aws.Bucket cannot connect to aws.Function. Did you mean Cleanup -> Receipts?").
- The system prompt is generated from the catalog and is about 3,000 characters for six components.
- Eval through OpenRouter: 5 requests (three new systems from an empty canvas, one multi-part edit,
  one removal) x 4 models, temperature 0, one retry with the validation errors fed back.

| Model                        | Valid on first try | Valid after retry | Does what was asked | Code typechecks | Avg time | Avg tokens |
| ---------------------------- | ------------------ | ----------------- | ------------------- | --------------- | -------- | ---------- |
| anthropic/claude-sonnet-5.5  | 5/5                | 5/5               | 5/5                 | 5/5             | 4.3 s    | 2,565      |
| anthropic/claude-haiku-5.5   | 4/5                | 5/5               | 5/5                 | 5/5             | 1.9 s    | 3,144      |
| openai/gpt-6-luna            | 5/5                | 5/5               | 5/5                 | 5/5             | 3.1 s    | 1,329      |
| deepseek/deepseek-v4.1-flash | 5/5                | 5/5               | 5/5                 | 5/5             | 1.8 s    | 1,944      |

- Limits of this result: 20 runs is a small sample; the palette was six components, not 58; the
  "does what was asked" checks are structural (right components and connections), not a review of
  design quality; no local or very small models were tried.
- Provider quirk found: Claude Sonnet 5.5 rejects a forced tool call (`tool_choice` naming the
  tool). The client now falls back to `tool_choice: "auto"`. Expect more per-provider differences
  like this; BYOK means handling them.
- The retry loop earned its place: Haiku needed it on the same case in both runs.

**(f) Frontend preview in the browser: passed for both runtimes, 2026-11-16.** Code in `spikes/preview`
(`bun run dev`, port 5198).

Same starter (React 18, Vite, Tailwind 3, typed API client with mock data) and the same "AI edit"
(a hand-written orders screen standing in for model output), measured in Chrome on this machine:

|               | WebContainer                                        | esbuild in the browser + CDN                                |
| ------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| First preview | 37 s (26 s of it `npm install`)                     | 0.6 s                                                       |
| Apply an edit | under 1.5 s (Vite hot reload)                       | 0.13 s                                                      |
| Runs          | the real project: npm, Vite dev server              | bundles the project's source; npm packages load from esm.sh |
| Tailwind      | real PostCSS build                                  | Tailwind's CDN script                                       |
| Can run       | anything Node can, including a dev server or SSR    | client-side React apps only                                 |
| Licence       | proprietary runtime (the npm client package is MIT) | esbuild is MIT                                              |
| Needs         | cross-origin isolated page, network to StackBlitz   | network to esm.sh and the Tailwind CDN                      |

- Both sit behind one small `PreviewRuntime` interface (`start`, `update`), so the choice is reversible.
- **Recommendation: make the esbuild runtime the default.** It is open source, about 60 times
  faster to first preview, and enough for what we generate (a static React site). Offer
  WebContainer as an opt-in for projects that need a real Node dev server.
- Caveat on the esbuild route: preview and production build differ (CDN packages and CDN Tailwind
  versus a real Vite build), so something can work in preview and fail in the deploy build. The
  deploy step must surface build errors clearly.
- The two "open alternatives" are not plain open source: Nodepod is MIT with the Commons Clause
  (source-available), and Wasmer's JS SDK uses a "Modified MIT" licence. Neither was tested.
- Model-generated frontends (`bun run generate`): each of the same four models was asked once for
  an orders screen (table, add form, total count) through a `write_files` tool that refuses writes
  outside `src/` and to locked files. All four: stayed inside the rules, added no packages,
  bundled, passed a strict TypeScript check, rendered in the esbuild preview with the mock data,
  and adding an order through the form worked. Time to generate: 8 to 21 s, about 3,300 to 3,900 tokens.
- Limits: one request per model, one small screen, mock API only. Multi-screen apps, routing,
  follow-up edits to existing code and real API calls are untested.

### Open-source specifics

- Licence: MIT for the platform; generated projects belong to the user with no licence attached.
- Self-host: the control plane is itself one SST app, so `sst deploy` into your own account gives a private instance. In that mode the trusted principal in the connect template is the self-hoster's account.
- Cost: builds run in the user's account, so the public instance only pays for the API, database and designer hosting.
- Trust: the connect template, runner buildspec and build image are all in the public repo. `sst deploy` creates IAM roles, so the connected role needs near-admin rights; offer a permissions boundary and recommend a dedicated AWS account for first use.
- No stored credentials: short-lived STS sessions only, `ExternalId` unique per workspace.

## 9. Risks

| Risk                                   | Mitigation                                                                                                                                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SST is community-maintained            | Keep the graph model SST-agnostic; the emitter is the only SST-specific part and could target plain Pulumi. Pin SST and provider versions per project.                                                              |
| Round trip drifts on real code         | Rule 3 (locked nodes) and rule 4 (state reconciliation).                                                                                                                                                            |
| Broad IAM permissions needed by `sst deploy` | Role trusts only the user's repo (and branch or environment) through OIDC, short-lived credentials, no standing access on our side, permissions boundary offered, dedicated AWS account recommended. |
| GitHub dependency and GitHub App limits | Personal-account repo creation is new and reported flaky (section 7): test first, fall back to a user token flow or a template. Designing and previewing stay GitHub-free. |
| Actions availability and limits | Private repos have a minutes allowance (check current limits); public repos are free. The workflow is plain YAML the user can move to another CI. |
| Report-back token verification is security critical | Verify signature against GitHub's published keys, issuer, audience, expiry and the repo claim; test against real tokens from a throwaway repo before trusting it. |
| Dynamic Workers still beta             | Previews are phase 6+, optional; Workers for Platforms is the fallback.                                                                                                                                             |
| Scope is now much larger               | Phase 5 is the first shippable point; data layer stays last. No page builder (A8).                                                                                                                                  |
| AI produces invalid or sprawling infra | A9: typed operations validated against the catalog, always a proposal.                                                                                                                                              |
| Preview runtime is proprietary         | Runtime interface from day one; evaluate open alternatives in spike (f).                                                                                                                                            |
| Model keys leak                        | Browser-only storage, direct calls where possible, relay stores and logs nothing, never sent to the control plane. A cross-site scripting bug would still expose them, so a strict content security policy matters. |
| Weak or local models give poor results | BYOK means quality varies. Publish which models were tested; keep operations small and typed so weaker models can still do them.                                                                                    |

## 10. Not verified

- Whether a GitHub App can push to a repository it created in a personal account (section 7).
- That an Actions OIDC token posted to our API can be verified as designed, and the exact `sub` format on real tokens.
- That SST v4 deploys cleanly from a GitHub Actions runner into AWS with OIDC credentials.
- Whether the SST Console's runner and state format work unchanged with v4 state (the local Console checkout pins `sst` 3.12.5).
- The Console repository's licence.
- Whether Brainboard or Plasmic do true code-to-canvas round trips.
- Current tldraw licence terms after its SDK 4.0 change.
- Whether WebContainers' free open-source terms cover a hosted public instance of this project.
- AI behaviour beyond the small evals in spikes (e) and (f): the full 58-component palette, larger apps, follow-up edits, local models.
- Which providers currently allow direct browser calls; this decides how much traffic needs the relay.
- bolt.diy's internals: I read its README, not its source.

## Sources

- [SST providers](https://sst.dev/docs/providers), [config](https://sst.dev/docs/reference/config), [state](https://sst.dev/docs/state), [components](https://sst.dev/docs/components), [Console](https://sst.dev/docs/console)
- [Is SST still actively maintained? (issue 6215)](https://github.com/anomalyco/sst/issues/6215), [anomalyco/sst](https://github.com/anomalyco/sst)
- [Northflank on SST in 2026](https://northflank.com/blog/sst-alternatives-serverless-stack), [Encore on SST alternatives](https://encore.dev/articles/sst-alternatives)
- [AWS Application Composer launch post](https://aws.amazon.com/blogs/compute/visualize-and-create-your-serverless-workloads-with-aws-application-composer/), [features](https://aws.amazon.com/application-composer/features)
- [Brainboard design to code](https://www.brainboard.co/marketplace/features/ai-diagram-and-code)
- [Appsmith git implementation](https://dev.to/appsmith/git-in-appsmith-the-details-behind-our-implementation-3mg0), [Builder.io Fusion projects](https://www.builder.io/c/docs/fusion-projects-overview)
- [React Flow attribution and licence](https://reactflow.dev/attribution), [tldraw SDK licence](https://tldraw.dev/legal/tldraw-license)
- [Workers for Platforms](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms), [Dynamic Workflows](https://developers.cloudflare.com/dynamic-workers/usage/dynamic-workflows), [InfoQ on Dynamic Workflows](https://www.infoq.com/news/2026/05/cloudflare-dynamic-workflows)
- [bolt.diy](https://github.com/stackblitz-labs/bolt.diy), [alternatives to WebContainers (bolt.diy issue 2008)](https://github.com/stackblitz-labs/bolt.diy/issues/2008)
- [WebContainers commercial usage](https://webcontainers.io/enterprise), [WebContainer API announcement](https://blog.stackblitz.com/posts/webcontainer-api-is-here)
- [GitHub: OIDC in AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws), [choosing GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app), [repository_creation:write announcement](https://github.com/orgs/community/discussions/210226), [creating repos on a personal account with an app](https://github.com/orgs/community/discussions/171040)
- [Pulumi multi-account guidance](https://www.pulumi.com/blog/organizing-aws-accounts-with-pulumi/)
- Local: `~/repos/console` (`infra/connect.ts`, `infra/autodeploy.ts`, `packages/core/src/run/codebuild-runner.ts`, `packages/core/src/state/index.ts`), `~/repos/ezzo` (`sst.config.ts`, `infra/`)
