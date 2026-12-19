<div align="center">

<img src="./docs/media/logo.svg" alt="ezzo-low" width="240" />

<br />

**Prompt an architecture. Ship real SST v4.**

An open-source, **AI-native** cloud & full-stack builder for **AWS** and **Cloudflare** — where an AI assistant drives system design, frontend development, security, and FinOps on top of real two-way TypeScript.

[![License: MIT](https://img.shields.io/badge/Core-MIT-green.svg)](./LICENSE)
[![SST v4](https://img.shields.io/badge/SST-v4-orange.svg)](https://sst.dev)
[![Bun](https://img.shields.io/badge/Runtime-Bun%201.4+-f472b6.svg)](https://bun.sh)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-blue.svg)](./CONTRIBUTING.md)

<br />

<a href="./docs/media/ezzo-low-launch.mp4">
  <img src="./docs/media/ezzo-low-preview.gif" alt="ezzo-low — AI-native cloud architecture, frontend workbench, and FinOps on SST v4" width="100%" />
</a>

</div>

---

## AI-Native from System Design to Frontend & FinOps

Most AI code generators spit out unverified infrastructure files; most diagram tools drift from production the day after they're drawn.

`ezzo-low` puts an **AI assistant** (bring any OpenAI-compatible model key) at the center of a **typed, two-way SST v4 workspace**:

1. **AI System Design** — Describe a system in plain English (or drop an architecture diagram screenshot). The assistant proposes typed graph operations (`@ezzo-low/ai`) against a catalog extracted directly from **SST v4**'s own AWS & Cloudflare sources — wiring `ApiGatewayV2`, `Function`, `Dynamo`, `Bucket`, `Queue`, `Worker`, and more with validated connections you review before applying.
2. **AI Frontend Development** — Ask the assistant to build or edit UI screens in **React + Vite, Astro, React Router, Next.js, or TanStack Start** (`@ezzo-low/templates`). Changes render immediately in the built-in **in-browser live preview workbench** (`@ezzo-low/preview`), wired straight to your stack's APIs.
3. **AI-Aware FinOps & Security Guardrails** — Every edit computes live monthly cost estimates across idle/startup/growth tiers and flags security issues before deploy (unauthenticated API routes, hardcoded secret patterns, overly broad IAM) with one-click fixes like **Add sign-in**.
4. **Two-Way Real TypeScript (`infra/app.ts`)** — The canvas, AI assistant, and code editor all operate on one real **SST v4** project folder on disk (`~/.ezzo-low/stacks/<id>/project`). Hand-written code is preserved untouched. Walk away anytime with `git push` and `sst deploy` — **zero lock-in**.

---

## Quickstart (30 seconds)

Requires [Bun](https://bun.sh) `1.4+`. AI drafting, two-way code sync, FinOps/security checks, and the live frontend workbench run locally with zero sign-in or cloud keys.

```bash
git clone https://github.com/KBoudich/ezzo-low.git
cd ezzo-low
bun install
bun run dev
```

Open **`http://localhost:5199`** in your browser.

- **Bring Your Own AI Key:** Open the **Assistant** tab and enter any OpenAI-compatible API key (OpenRouter, OpenAI, Anthropic-compatible proxy, local Ollama/LM Studio — stored in your browser only).
- **Try without an API key:** Run `bun packages/ai/scripts/fake-endpoint.ts` and point the Assistant endpoint to `http://localhost:5197`.
- **Deploy to AWS/Cloudflare:** Install the [AWS CLI](https://aws.amazon.com/cli/) (`aws sso login` or profile) and use **Dev stage** or **Test in cloud** (ephemeral GitHub Actions previews via AWS OIDC with automatic 24-hour teardown).

---

## Core Capabilities

| Capability | How it works |
|---|---|
| **AI Assistant (`@ezzo-low/ai`)** | Typed canvas operations + checked frontend file writes. Proposes reviewable diffs instead of blind overwrites; supports screenshot-to-architecture and any OpenAI-compatible model. |
| **Frontend Workbench (`@ezzo-low/preview`)** | Edit and preview generated React, Astro, React Router, Next.js, and TanStack Start frontends live inside the browser alongside your cloud stack. |
| **FinOps & Security (`@ezzo-low/catalog`)** | Real-time monthly cost estimation, cost deltas on proposals, and static security checks (unauthenticated routes, leaked secrets, risky defaults) before deploy. |
| **Two-Way SST v4 Sync (`@ezzo-low/sync`)** | AST-level compiler between the visual graph and `infra/app.ts`. Only rewrites declarations it manages; hand-written TypeScript is left alone. |
| **Safe Local & Preview Deploys** | Loopback-only local server (`127.0.0.1`), explicit AWS account ID confirmation, live `sst` streaming logs, drift detection (`@ezzo-low/state`), and OIDC ephemeral previews. |

---

## Reference Architecture Examples (`examples/architectures/`)

Browse **16 production-scale system design diagrams** (**8 AWS-only** + **8 Hybrid Cloudflare Edge + AWS Core**, each with `.png` + editable `.drawio` source) covering YouTube/Netflix, Twitter/X, WhatsApp, Tinder, Ticketmaster, Shopify, URL Shortener, and Amazon/Flipkart — ready to import directly into `ezzo-low` via **Import…** or the **AI Assistant**.

See [`examples/architectures/README.md`](./examples/architectures/README.md) for the full classified index.

---

## Team Collaboration (`ee/`)

For engineering teams designing and shipping cloud infrastructure together, `ee/` adds **Ezzo Cloud** on top of the MIT core:

- **Shared Workspaces** — Real-time co-editing powered by Yjs CRDTs on Cloudflare Durable Objects.
- **Governance & FinOps Review** — Node-anchored comments, blocking Challenges, Design Decision Polls, Change Proposals with exact FinOps cost deltas and Architect quorum sign-off, plus automatic ADR commits to GitHub or GitLab.
- **Account-Pinned Safe Deploys** — Stage deploy leases prevent concurrent runs; OIDC account pinning ensures deploys never hit the wrong AWS or Cloudflare account while storing zero customer cloud keys.

---

## Monorepo Architecture

```text
packages/                  # 100% MIT Open Source
├── ai/                    # AI assistant: typed canvas ops, checked file writes, OpenAI-compatible client
├── catalog/               # AWS & Cloudflare catalog extracted from SST v4 + FinOps & security rules
├── sync/                  # Two-way AST compiler between graph and SST v4 TypeScript
├── templates/             # Frontend starters (React+Vite, Astro, React Router, Next.js, TanStack Start)
├── preview/               # In-browser frontend live preview workbench runtime
├── graph/                 # Shared graph model: components, connections, schema
├── state/                 # SST/Pulumi state export parser and deployed-drift mapper
├── collab/                # Yjs CRDT & Durable Object collaboration primitives
├── github/                # GitHub REST client for repo creation and workflow runs
├── trust/                 # Webhook signature checks, GitHub OIDC verification, AWS OIDC role template
├── server/                # Local loopback API server (stacks on disk, AWS CLI / SST runner)
└── web/                   # Visual designer UI (AI Assistant, Canvas, FinOps/Security Inspector, Workbench)

ee/                        # Ezzo Cloud & Enterprise (ELv2)
├── control-plane/         # Auth (GitHub/GitLab OAuth), org RBAC, governance, billing, GitHub/GitLab mirrors
├── collab-web/            # Team sidebar, presence cursors, proposal diff overlay, cloud workspace backend
├── cloud-app/             # Hosted SaaS entrypoint and workspace settings
└── cli/                   # Cloud CLI bridge
```

---

## Development & Verification

```bash
bun run check                                       # Biome lint + TypeScript typecheck + core tests
bun run test:ee                                     # Enterprise / cloud package tests
bun run check:oss                                   # Verify MIT vs ee/* open-core boundary & license hygiene
bun run ai:eval                                     # Score models on canvas operations (needs OPENROUTER_API_KEY)
bun run catalog:extract                             # Rebuild component catalog from pinned SST version
bun run --filter=@ezzo-low/sync check:sst           # Typecheck generated code against real SST types
bun run --filter=@ezzo-low/templates check:build    # Build every frontend starter template
```

Run server and web independently with `bun run dev:server` and `bun run dev:web`.

### Upgrading SST

The component catalog tracks the exact SST version pinned in [`packages/catalog/sst-project/package.json`](./packages/catalog/sst-project/package.json). Bump it there, run `bun run catalog:extract`, and run `bun run check`.

---

## Open-Core Licensing

`ezzo-low` uses a transparent **open-core** model:

- **`packages/*` — [MIT License](./LICENSE):** The complete local-first AI designer, two-way SST v4 compiler, frontend workbench, FinOps estimator, security analyzer, and Yjs collaboration primitives are 100% open-source with zero login or paywalls.
- **`ee/*` — [Ezzo Cloud & Enterprise License (ELv2)](./ee/LICENSE.md):** Multi-user team workspaces, organization RBAC, Change Proposals, Challenges, Quorum Voting, Design Polls, billing, and remote preview sandboxes are source-available for evaluation and commercially licensed for production / hosted use.

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md) for contribution guidelines and vulnerability disclosure.
