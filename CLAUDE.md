# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

ezzo-low is a visual designer for SST v4 apps (AWS and Cloudflare): a canvas, an AI chat that uses the person's own model key (BYOK), and a real SST project on disk. It runs locally (`bun run dev`, designer on http://localhost:5199). `README.md` covers running and deploying; `PLAN.md` is the long architecture and roadmap; `docs/product-plan.md` is the current plan and backlog (the vibecoding section P6 is the active one).

## Commands

Bun monorepo (workspaces in `packages/*`), Bun 1.4+, TypeScript compiled with `tsc` (typecheck only), Biome for lint and format.

```bash
bun install
bun run dev                 # server + designer
bun run check               # lint + typecheck (every package) + all tests; run before committing
bun run format              # biome check --write
bun test packages/ai/test/draft.test.ts          # one test file
bun test packages/ai -t "edits chain"            # tests matching a name
cd packages/ai && bunx tsc --noEmit -p .         # typecheck one package
```

Biome ignores `*.md`, `*.css`, `catalog.json` and `docs/spikes`, so it will not reformat docs.

Slower or paid checks (not part of `check`):

- `bun run catalog:extract` rebuilds `packages/catalog/src/catalog.json` from the SST version pinned in `packages/catalog/sst-project/package.json`. Run it before `bun run --filter=@ezzo-low/sync check:auth` or `check:sst`. `check:sst` currently fails on the Cloudflare sample (known).
- `bun run ai:eval` (canvas operations) and `bun run frontend-eval` (site assistant) call a real model and cost money. They read `OPENROUTER_API_KEY` from `.env.local` (gitignored; template in `.env.example`). `DRY=1 bun run frontend-eval` needs no key. `frontend-eval` has options `MODELS`, `RUNS`, `CASES`, `MAX_OUT`, `TEMPLATE` (`react-vite` by default, or any template id: `react-router`, `astro`, `nextjs`, `tanstack-start`, and `astro-cloudflare`, `react-router-cloudflare`, `tanstack-start-cloudflare`) and `RUNTIME=0`, and its browser check (React + Vite only) needs Chrome (`CHROME=` overrides the path). The Astro, Next.js and TanStack Start templates run the real build (`astro build`, `next build`, `vite build`) and need the starter installed once (`bun run --filter=@ezzo-low/templates check:build <id>`, or `ASTRO_MODULES` / `NEXT_MODULES` / `START_MODULES`); only Next's type-checks. `check:build` gives a Cloudflare starter the wrangler config SST would write (`wranglerConfigFor` in `templates/src/cloudflare.ts`; the eval's real build uses it too). A 401, 402 or 403 from the provider is reported as a provider error, not a model failure.
- `bun run test:isolation` checks the preview sandbox.

## Architecture

The one idea to hold: the **graph** (`@ezzo-low/graph`) is the contract everything shares. The canvas draws it, `sync` emits it as SST code and parses code back into it, the AI edits it through typed operations, and the deploy and security checks read it.

- **Code sync (`packages/sync`, `catalog`).** `emit.ts` writes one statement per node into `infra/*.ts`, tagged `// @low:node <id>`; `parse.ts` reads it back. Only tagged statements are rewritten. Anything not statically readable becomes a locked "custom code" node, never rewritten. The catalog is extracted from SST's own sources, not hand-written. A stack on disk lives under `~/.ezzo-low/stacks/<id>/project` (`EZZO_LOW_HOME` moves it) and carries `lowcode/app.graph.json`.
- **AI (`packages/ai`).** `agent.ts` is one `streamText` loop with two focuses. The canvas focus proposes validated graph operations (`ops.ts`). The site focus reads and proposes frontend files (`frontend.ts`: `checkWrites`, `applyEdits`, locked files and writable folders per template). `design.ts` + `playbook.ts` are the diagram-import designer and the SST knowledge it is given. `draft.ts` reads a half-written tool call so the editor can show a live draft. Anything read from project files or the preview is wrapped as untrusted data.
- **Templates (`packages/templates`).** Starter projects (React + Vite, Astro, React Router, Next.js, TanStack Start; the Cloudflare ones in `cloudflare.ts` are their AWS base with Cloudflare's adapter, built for Workers) with what the AI may write in each. React and Astro only, by design (`instead` in `catalog/src/frontends.ts` says why a framework has none) (`ai.writable`, `ai.locked`: the generated API client, contract and auth files). The generated `src/contract.ts` lists the calls the backend offers; site code may call only those.
- **Preview (`packages/preview`).** `BundlerRuntime` (esbuild-wasm in a sandboxed iframe, packages from a CDN) for client-side templates; `WebContainerRuntime` is a separate entry so apps that do not opt in never load it (local use only, licence).
- **Server and deploy (`packages/server`, `deploy`, `github`, `trust`).** A loopback-only API: stacks on disk, AWS profile checks, `sst` runs with live logs. "Test in cloud" deploys through the user's own GitHub repository with OIDC; `trust` holds the role template and token checks. `server/src/app.ts` has the gate (`requireSecure`) that refuses a deploy with findings.
- **Security model (`packages/catalog/src/security.ts`, `server/src/security-ci.ts`).** Zero trust by default: `securityFindings(graph, files)` flags anything that answers the internet without sign-in. A finding is cleared by a fix or a fingerprinted waiver in the graph (`file:<path>` targets cover `infra/**` files). The generated `.github/scripts/ezzo-security-check.mjs` re-runs the check in CI against `.ezzo-low/security.json` (sha256 of `sst.config.ts`, the graph and every `infra/` file).
- **Web (`packages/web`).** The designer. `Workbench.tsx` is the frontend editor, preview and assistant for one site; `App.tsx` is the canvas and the stack screens.

## Rules that are easy to break

- A proposal from the assistant is saved only on Accept; a live draft never touches project files, the server or the saved state. Accept keeps a snapshot for undo.
- The agent has no shell and never deploys or pushes. It adds packages only through `package.json`, and locked files are refused whatever the case of the path.
- No hardcoded prices anywhere (playbook, UI, docs); cost advice is by structure, not figures.
- Do not push unless the owner says "push". Agy (Antigravity) review rounds are done by pasting a prompt to it and pasting its findings back; fix findings in severity order.
- Weaker models matter: BYOK users bring cheap models, so check changes to prompts or tool schemas with `frontend-eval` before trusting them.
- A tool schema must mark as required whatever carries the change (`anyOf` shapes where it depends): some OpenRouter providers fill in only required properties, and a model then sends `{path}` with no contents. To reproduce a provider, pin it with `provider: { order: [name], allow_fallbacks: false }` in the request.

## Other agents' config

A `.gemini/` folder exists, untracked and unread. To bring Gemini CLI settings into Claude Code, reply `/import` (or run `claude import` in a terminal).
