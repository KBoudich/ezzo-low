<div align="center">

<img src="./docs/media/logo.svg" alt="ezzo-low" width="240" />

<br />

**Design cloud architecture. Ship real SST v4 code.**

An open-source, two-way visual cloud builder for **AWS** and **Cloudflare** — with built-in AI drafting, pre-deploy security & FinOps checks, and zero lock-in.

[![License: MIT](https://img.shields.io/badge/Core-MIT-green.svg)](./LICENSE)
[![SST v4](https://img.shields.io/badge/SST-v4-orange.svg)](https://sst.dev)
[![Bun](https://img.shields.io/badge/Runtime-Bun%201.4+-f472b6.svg)](https://bun.sh)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-blue.svg)](./CONTRIBUTING.md)

<br />

<a href="./docs/media/ezzo-low-launch.mp4">
  <img src="./docs/media/ezzo-low-preview.gif" alt="ezzo-low — Live visual cloud canvas syncing two-way with SST v4 TypeScript" width="100%" />
</a>

*[Watch full 1080p HD launch video with music & SFX (`ezzo-low-launch.mp4`)](./docs/media/ezzo-low-launch.mp4)*

</div>

---

## Why ezzo-low?

**Diagrams drift. Infrastructure rots.**

Architecture diagrams live in whiteboards that stop matching production the day after they are drawn. Closed low-code platforms lock your stack inside proprietary runtimes.

`ezzo-low` gives you **three synchronized views of one real SST v4 TypeScript repository**:

- **Visual Canvas** — Drag AWS and Cloudflare components (`ApiGatewayV2`, `Function`, `Dynamo`, `Bucket`, `Queue`, `Worker`, and more) and wire them together with typed `link` and route edges.
- **Two-Way TypeScript (`infra/app.ts`)** — Every canvas edit updates clean, idiomatic SST v4 code. Edit the code in your IDE and the canvas follows. Hand-written code is left untouched.
- **AI Assistant (BYO Key)** — Describe a system or frontend screen; any OpenAI-compatible model proposes typed graph diffs you can inspect before applying.
- **Pre-Deploy Guardrails** — Catches unauthenticated API routes, hardcoded secret patterns, and live monthly FinOps cost estimates before anything touches your cloud account.
- **Zero Lock-In** — Every stack is a plain SST v4 folder on disk (`~/.ezzo-low/stacks/<id>/project`). Commit it, open it in VS Code, or run `sst deploy` directly at any time.

---

## Quickstart (30 seconds)

Requires [Bun](https://bun.sh) `1.4+`. Designing, code sync, security checks, and local frontend preview work completely offline with zero accounts or cloud credentials.

```bash
git clone https://github.com/KBoudich/ezzo-low.git
cd ezzo-low
bun install
bun run dev
```

Open **`http://localhost:5199`** in your browser.

To deploy to your own AWS account later, install the [AWS CLI](https://aws.amazon.com/cli/) and sign in with your profile (`aws sso login` or access keys).

---

## Core Capabilities

| Capability | How it works |
|---|---|
| **Stacks on disk** | Each stack is a real SST v4 project in `~/.ezzo-low/stacks/<id>/project` (override with `EZZO_LOW_HOME`). |
| **Dev stage deploys** | Click **Dev stage** to run `Install`, `Diff`, `Deploy`, `Read state`, or `Remove` against your own AWS account with live streaming logs and drift detection. |
| **Ephemeral cloud previews** | Click **Test in cloud** to create a private GitHub repo, configure an AWS OIDC role (zero static AWS keys), and deploy short-lived `preview-<you>` stages with automatic 24-hour teardown. |
| **BYO-Key AI Assistant** | Enter any OpenAI-compatible API key in the **Assistant** tab (stored in your browser only), or run `bun packages/ai/scripts/fake-endpoint.ts` (`http://localhost:5197`) to test without a key. |
| **Local-only safety** | The local server binds to `127.0.0.1` only, enforces Origin/Host checks, and requires explicit AWS account ID confirmation before mutating cloud resources. |

---

## Team Collaboration (`ee/`)

For engineering teams designing cloud infrastructure together, `ee/` adds **Ezzo Cloud** on top of the MIT core:

- **Shared Workspaces** — Real-time co-editing powered by Yjs CRDTs on Cloudflare Durable Objects.
- **Governance & Review** — Node-anchored comments, blocking Challenges, Design Decision Polls, Change Proposals with Architect quorum sign-off, and automatic ADR commits to GitHub or GitLab.
- **Account-Pinned Safe Deploys** — Stage deploy leases prevent concurrent runs; OIDC account pinning ensures deploys never hit the wrong AWS or Cloudflare account while storing zero customer cloud keys.

---

## Monorepo Architecture

```text
packages/                  # 100% MIT Open Source
├── graph/                 # Shared graph model: components, connections, schema
├── catalog/               # AWS & Cloudflare component catalog extracted from SST v4 + security/cost rules
├── sync/                  # Two-way AST compiler between graph and SST v4 TypeScript
├── ai/                    # Typed canvas operations, checked file writes, OpenAI-compatible client
├── templates/             # Starter apps (React+Vite, Astro, React Router, Next.js, TanStack Start)
├── preview/               # In-browser frontend preview runtime
├── state/                 # SST/Pulumi state export parser and drift mapper
├── collab/                # Yjs CRDT & Durable Object collaboration primitives
├── github/                # GitHub REST client for repo creation and workflow runs
├── trust/                 # Webhook signature checks, GitHub OIDC verification, AWS OIDC role template
├── server/                # Local loopback API server (stacks on disk, AWS CLI / SST runner)
└── web/                   # Visual designer UI (React Flow canvas, Inspector, AI chat, code workbench)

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

- **`packages/*` — [MIT License](./LICENSE):** The complete local-first designer, two-way SST v4 compiler, AI assistant, FinOps estimator, security analyzer, and Yjs collaboration primitives are 100% open-source with zero login or paywalls.
- **`ee/*` — [Ezzo Cloud & Enterprise License (ELv2)](./ee/LICENSE.md):** Multi-user team workspaces, organization RBAC, Change Proposals, Challenges, Quorum Voting, Design Polls, billing, and remote preview sandboxes are source-available for evaluation and commercially licensed for production / hosted use.

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md) for contribution guidelines and vulnerability disclosure.
