<div align="center">

<img src="./docs/media/logo.svg" alt="ezzo-low" width="240" />

<br />

**Stop stitching AI prototypes. Ship real cloud systems.**

Most AI builders stop at a fragile frontend demo. **`ezzo-low`** is an open-source, **AI-native** engineering workspace for **AWS** and **Cloudflare** — where your AI assistant drives cloud system design, vibe-coded frontends, live SSR previews, FinOps, and security on top of clean, zero-lock-in TypeScript.

[![Try Ezzo Cloud](https://img.shields.io/badge/Try%20Ezzo%20Cloud-low.ezzo.app-ea580c.svg)](https://low.ezzo.app)
[![License: MIT](https://img.shields.io/badge/Core-MIT-green.svg)](./LICENSE)
[![18 AI Providers](https://img.shields.io/badge/AI%20Providers-18%20BYOK-6366f1.svg)](#bring-your-own-key--18-ai-providers)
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

`ezzo-low` puts a **multi-provider AI assistant** (18 LLM providers, zero plaintext keys in `localStorage`) at the center of a **typed, two-way SST v4 workspace**:

1. **AI System Design & Diagram-to-Stack** — Describe a system in plain English or drop an architecture diagram screenshot (`.png`, `.jpg`, `.webp`, or `.drawio`). The assistant proposes typed graph operations (`@ezzo-low/ai`) against a catalog extracted directly from **SST v4**'s own AWS & Cloudflare sources — wiring `ApiGatewayV2`, `Function`, `Dynamo`, `Bucket`, `Queue`, `Worker`, and more with validated connections you review before applying.
2. **Vibe Studio Frontend Workbench** — Build and iterate on **Astro, React + Vite, React Router, Next.js, or TanStack Start** apps (`@ezzo-low/templates`) in a preview-first workspace with Auto-apply Vibe Mode, 1-click Undo checkpoints, multimodal screenshot paste, `✨ Enhance` prompt expansion, Desktop/Tablet/Mobile viewports, and Tailwind CSS v4.
3. **Full-Stack Live Preview Bridge** — Every generated frontend ships with a typed API client (`api.*`) that runs against a **persistent in-browser Mock API** before deploy and toggles live to a **deployed Dev stage or custom API URL** in 1 click — complete with a real-time **API Calls Inspector** showing `GET`/`POST`/`PUT`/`DELETE` status, latency, and JSON payloads.
4. **AI-Aware FinOps & Security Guardrails** — Every edit computes live monthly cost estimates across idle/startup/growth tiers and flags security issues before deploy (unauthenticated API routes, hardcoded secret patterns, overly broad IAM) with one-click fixes like **Add sign-in**.
5. **Two-Way Real TypeScript (`infra/app.ts`)** — The canvas, AI assistant, and code editor all operate on one real **SST v4** project folder on disk (`~/.ezzo-low/stacks/<id>/project`). Hand-written code is preserved untouched. Walk away anytime with `git push` and `sst deploy` — **zero lock-in**.

---

## Bring Your Own Key — 18 AI Providers

Connect one or multiple providers simultaneously and switch in 1 click from the searchable **Provider + Model** picker (with `Recommended`, `Vision`, and `Reasoning` badges and instant key verification):

- **1-Click OAuth:** **OpenRouter** (OAuth 2.0 PKCE)
- **Frontier & Enterprise Clouds:** **Anthropic** *(native Messages API)*, **OpenAI**, **Google Gemini**, **AWS Bedrock** *(regional OpenAI-compatible runtime + Bedrock API keys)*, **Azure OpenAI** *(v1 API)*
- **Fast Open-Weight & Search Clouds:** **DeepSeek**, **Groq**, **xAI (Grok)**, **Mistral**, **Together AI**, **Fireworks**, **Cerebras**, **Perplexity**, **GitHub Models**
- **Local & Self-Hosted (OSS CLI):** **Ollama**, **LM Studio**, and **Custom OpenAI-Compatible** endpoints

> **Zero plaintext keys in `localStorage` or database:** All provider API keys are encrypted together with **AES-256-GCM** inside an **`HttpOnly`** cookie and injected server-side by the streaming AI proxy (`packages/ai/src/byok.ts`).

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

- **Connect an AI provider:** Open **Assistant → Key & endpoint** for 1-click OpenRouter OAuth, paste any cloud API key (encrypted into an `HttpOnly` cookie), select local **Ollama / LM Studio**, or copy `.env.example` to `.env.local`.
- **Try without an API key:** Run `bun packages/ai/scripts/fake-endpoint.ts` and point **Custom OpenAI-Compatible** to `http://localhost:5197`.
- **Deploy to AWS/Cloudflare:** Install the [AWS CLI](https://aws.amazon.com/cli/) (`aws sso login` or profile) and use **Dev stage** or **Test in cloud** (ephemeral GitHub Actions previews via AWS OIDC with automatic 24-hour teardown).

---

## Core Capabilities

| Capability | How it works |
|---|---|
| **Multi-Provider AI (`@ezzo-low/ai`)** | 18 providers (native Anthropic + OpenAI-compatible + AWS Bedrock + Azure OpenAI + Ollama/LM Studio), AES-256-GCM `HttpOnly` key vault, live key verification, typed canvas ops, and vision diagram import. |
| **Vibe Studio Workbench (`@ezzo-low/preview`)** | Preview-first split layout with Auto-apply Vibe Mode, 1-click Undo checkpoints, multimodal screenshot input, Prompt Enhancer, Code/Diff tabs, Light/Dark themes, and Desktop/Tablet/Mobile viewports. |
| **Full-Stack Preview Bridge (`@ezzo-low/templates`)** | Persistent `localStorage` Mock API with query filtering, 1-click switch to a deployed Dev stage / Live API URL, and real-time `API Calls` Inspector inside the Console drawer. |
| **FinOps & Security (`@ezzo-low/catalog`)** | Real-time monthly cost estimation, cost deltas on proposals, and static security checks (unauthenticated routes, leaked secrets, risky defaults) before deploy. |
| **Two-Way SST v4 Sync (`@ezzo-low/sync`)** | AST-level compiler between the visual graph and `infra/app.ts`. Only rewrites declarations it manages; hand-written TypeScript is left alone. |
| **Safe Local & Preview Deploys** | Loopback-only local server (`127.0.0.1`), explicit AWS account ID confirmation, live `sst` streaming logs, drift detection (`@ezzo-low/state`), and OIDC ephemeral previews. |

---

## Reference Architecture Examples (`examples/architectures/`)

Browse **16 production-scale system design diagrams** (**8 AWS-only** + **8 Hybrid Cloudflare Edge + AWS Core**, each with `.png` + editable `.drawio` source) covering YouTube/Netflix, Twitter/X, WhatsApp, Tinder, Ticketmaster, Shopify, URL Shortener, and Amazon/Flipkart — ready to import directly into `ezzo-low` via **Import…** or the **AI Assistant**.

See [`examples/architectures/README.md`](./examples/architectures/README.md) for the full classified index.

---

## Team Collaboration & Cloud (`ee/`)

For engineering teams designing and shipping cloud infrastructure together, `ee/` adds **Ezzo Cloud** on top of the MIT core:

- **Shared Workspaces & Persistence** — Real-time co-editing powered by Yjs CRDTs on Cloudflare Durable Objects, with stack files and AI conversations persisted in Cloudflare R2.
- **Cloudflare Containers SSR Previews** — Ephemeral, auth-gated Node/Bun preview containers (with pre-warmed dependency cache, warm session resume, 20-minute hard TTL, and 3-minute idle auto-sleep) for instant SSR Astro/Next.js previews in the browser.
- **Governance & FinOps Review** — Node-anchored comments, blocking Challenges, Design Decision Polls, Change Proposals with exact FinOps cost deltas and Architect quorum sign-off, plus 1:1 PR/MR mirroring and automatic ADR commits to **GitHub** or **GitLab**.
- **Account-Pinned Safe Deploys** — Stage deploy leases prevent concurrent runs; OIDC account pinning ensures deploys never hit the wrong AWS or Cloudflare account while storing zero customer cloud keys.

---

## Monorepo Architecture

```text
packages/                  # 100% MIT Open Source
├── ai/                    # Multi-provider AI registry (18 providers), HttpOnly BYOK vault, typed canvas & site agent
├── catalog/               # AWS & Cloudflare catalog extracted from SST v4 + FinOps & security rules
├── sync/                  # Two-way AST compiler between graph and SST v4 TypeScript
├── templates/             # Frontend starters (Astro, React+Vite, React Router, Next.js, TanStack Start) + API Bridge
├── preview/               # In-browser frontend live preview workbench runtime
├── graph/                 # Shared graph model: components, connections, schema
├── state/                 # SST/Pulumi state export parser and deployed-drift mapper
├── collab/                # Yjs CRDT & Durable Object collaboration primitives
├── github/                # GitHub REST client for repo creation and workflow runs
├── trust/                 # Webhook signature checks, GitHub OIDC verification, AWS OIDC role template
├── server/                # Local loopback API server (stacks on disk, AWS CLI / SST runner, local BYOK proxy)
└── web/                   # Visual designer UI (AI Assistant, Canvas, FinOps/Security Inspector, Vibe Workbench)

ee/                        # Ezzo Cloud & Enterprise (ELv2)
├── control-plane/         # Better Auth (GitHub/GitLab OAuth), org RBAC, governance, billing, GitHub/GitLab mirrors, Cloudflare Containers SSR previews
├── collab-web/            # Team sidebar, presence cursors, proposal diff overlay, RemoteSandboxRuntime, cloud workspace backend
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

- **`packages/*` — [MIT License](./LICENSE):** The complete local-first AI designer, 18-provider BYOK engine, two-way SST v4 compiler, Vibe Studio Workbench, Full-Stack Preview Bridge, FinOps estimator, security analyzer, and Yjs collaboration primitives are 100% open-source with zero login or paywalls.
- **`ee/*` — [Ezzo Cloud & Enterprise License (ELv2)](./ee/LICENSE.md):** Multi-user team workspaces, organization RBAC, Change Proposals, Challenges, Quorum Voting, Design Polls, billing, GitHub/GitLab mirrors, and Cloudflare Containers SSR preview sandboxes are source-available for evaluation and commercially licensed for production / hosted use.

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md) for contribution guidelines and vulnerability disclosure.
