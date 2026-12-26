<div align="center">

<img src="./docs/media/logo.svg" alt="ezzo-low" width="220" />

<br />

**Visual cloud architecture synced two-way with real SST v4 TypeScript.**

Design **AWS** and **Cloudflare** systems visually, edit `infra/app.ts` directly, estimate monthly cloud costs, catch exposed routes before deploy, and build full-stack frontends — locally, with zero lock-in.

[![Quickstart](https://img.shields.io/badge/Quickstart-30s%20Local-ea580c.svg)](#quickstart-30-seconds)
[![License: MIT](https://img.shields.io/badge/Core-MIT-green.svg)](./LICENSE)
[![Runtime: Bun 1.4+](https://img.shields.io/badge/Runtime-Bun%201.4+-f472b6.svg)](https://bun.sh)
[![18 AI Providers](https://img.shields.io/badge/AI-18%20BYOK%20Providers-6366f1.svg)](./docs/providers.md)
[![Try Ezzo Cloud](https://img.shields.io/badge/Cloud-low.ezzo.app-18181b.svg)](https://low.ezzo.app)

<br />

<img src="./docs/media/workspace-live.png" alt="ezzo-low local workspace showing the Orders API graph on AWS, live two-way SST v4 TypeScript in infra/app.ts, FinOps estimate, and pre-deploy security check" width="100%" />

<sub>Real local workspace running the built-in Orders API sample (`infra/app.ts` two-way sync, pre-deploy security check, and live FinOps estimate). <a href="./docs/media/ezzo-low-launch.mp4">Watch the launch overview video</a>.</sub>

</div>

---

## Why `ezzo-low`?

Diagram tools drift from production the day after they are drawn. AI app builders stop at fragile frontend demos or lock you into a proprietary runtime.

`ezzo-low` keeps **one real SST v4 TypeScript project on disk** (`~/.ezzo-low/stacks/<id>/project`) as the single source of truth:

- **Two-way visual graph ↔ `infra/app.ts` (`@ezzo-low/sync`):** Edit on the canvas or in TypeScript — the AST compiler only updates declarations it manages and leaves hand-written code untouched. Walk away anytime with `git push` and `sst deploy`.
- **Pre-deploy FinOps estimates (`@ezzo-low/finops`):** Real-time monthly cost modeling across `Idle`, `MVP`, `Startup`, `10x`, `100x`, and custom traffic profiles, plus cost deltas on AI proposals.
- **Static security guardrails (`@ezzo-low/catalog`):** Catches unauthenticated API routes, open Lambda Function URLs, public S3 buckets, plaintext secret patterns, and wildcard IAM links before deploy — with 1-click fixes like **Add sign-in** (`aws.Auth` + JWT authorizer) or explicit, fingerprinted waivers.
- **Full-stack frontend workbench (`@ezzo-low/preview`, `@ezzo-low/templates`):** Build **Astro, React + Vite, React Router, Next.js, or TanStack Start** apps with a typed API client (`api.*`) that runs against an in-browser Mock API and switches to a live API URL in 1 click.
- **Optional BYOK AI across 18 providers (`@ezzo-low/ai`):** Describe architectures or import `.drawio` / diagram screenshots into typed SST v4 proposals. Keys are encrypted with AES-256-GCM in an `HttpOnly` cookie — never stored in `localStorage` or a database.

---

## Quickstart (30 seconds)

Requires [Bun](https://bun.sh) `1.4+`. Runs **100% locally with no sign-in, no AWS/Cloudflare keys, and no AI API key**.

```bash
git clone https://github.com/KBoudich/ezzo-low.git
cd ezzo-low
bun install
bun run dev
```

Open **`http://localhost:5199`** and click **Orders API (AWS)** (or **Links App (Cloudflare)** / **Hybrid**) under *Try a sample stack in 1 click*.

### 60-Second Walkthrough

1. **See two-way TypeScript sync:** Open **Code** (bottom right) and drag a component onto the canvas — watch `infra/app.ts` update live, or edit `infra/app.ts` directly.
2. **Fix a real security finding:** In the **Security** panel, click **Add sign-in** on the unauthenticated `POST /orders` route to wire `aws.Auth` + a JWT authorizer.
3. **Compare cloud costs across scale:** Open the **Cost** tab and switch between `Idle`, `Startup`, `10x`, and `100x`, or drop in a `Postgres` / `Redis` node to see fixed vs. usage spend.
4. **Optional — try the AI Assistant offline:** Run `bun run dev:fake-ai` in a second terminal, select **Custom OpenAI-Compatible** (`http://localhost:5197`) in **Assistant → Key & endpoint**, and test the full proposal + diff flow with clearly labeled simulated responses — or connect any [BYOK provider or local Ollama](./docs/providers.md).

See the full step-by-step guide in [`docs/quickstart-walkthrough.md`](./docs/quickstart-walkthrough.md).

<details>
<summary>Screenshot: After 1-click "Add sign-in" + FinOps scaling curve</summary>
<br />
<img src="./docs/media/finops-live.png" alt="ezzo-low after clicking Add sign-in showing aws.Auth JWT authorizer and the FinOps scaling curve" width="100%" />
</details>

---

## What It Does — and What It Doesn't

| Area | What `ezzo-low` provides | Important boundary |
|---|---|---|
| **FinOps (`@ezzo-low/finops`)** | Modeled monthly cost estimates & scaling curves using regional rate tables (live AWS Pricing API when online, bundled snapshot offline). | **Estimates, not cloud bills.** Actual AWS/Cloudflare spend depends on real traffic, data transfer, and account discounts. |
| **Security (`@ezzo-low/catalog`)** | Static pre-deploy checks on the graph and `infra/*` files (unauthenticated routes, public buckets, open URLs, plaintext secret patterns, wildcard IAM links). | **Static checks, not a security guarantee.** They do not replace application-level authz, penetration testing, or cloud account audits. |
| **AI Assistant (`@ezzo-low/ai`)** | Optional BYOK agent across 18 cloud/local providers, plus `bun run dev:fake-ai` for offline walkthroughs. | Core visual editing, SST sync, FinOps, and security checks work **without any AI key**. Simulated responses are explicitly labeled. |
| **Local Core vs. Cloud** | `packages/*` (MIT) runs locally on `127.0.0.1` with zero login or paywalls. | Team co-editing (Yjs/Durable Objects), RBAC, Change Proposals, GitHub/GitLab PR mirrors, and Cloudflare Containers SSR previews live in `ee/` (ELv2). |

---

## Reference Architecture Templates (16 Built-In Starters)

Launch **16 production-inspired system design templates** (**8 AWS-only** + **8 Hybrid Cloudflare Edge + AWS Core**) in 1 click directly from the **Stacks** screen — complete with compilable `infra/app.ts` SST v4 TypeScript, Zero-Trust route auth, live FinOps cost comparisons, and matching `.png` + editable `.drawio` diagrams:

- **Media & Streaming:** YouTube / Netflix HLS Pipeline (AWS vs. $0-egress Cloudflare R2)
- **Social & Real-Time:** Twitter / X Fan-Out Feed, WhatsApp / Telegram WebSockets (API Gateway WSS vs. Durable Objects), Tinder Geo-Match & Chat
- **Commerce & SaaS:** Amazon / Flipkart Flash-Sale Marketplace, Shopify Multi-Tenant SaaS, Ticketmaster / Fandango Waiting Room & 5-Min Seat Locks
- **High-Throughput Core:** URL Shortener — Base62 Counter Ranges & `<10ms` Global KV Redirects

See [`examples/architectures/README.md`](./examples/architectures/README.md).

---

## Documentation

- [**60-Second Offline Walkthrough**](./docs/quickstart-walkthrough.md) — hands-on tour of sync, FinOps, security, and simulated AI
- [**AI Providers & BYOK Security**](./docs/providers.md) — all 18 providers, OpenRouter OAuth PKCE, Ollama/LM Studio, and AES-256-GCM cookie vault
- [**Monorepo Architecture & Dev Guide**](./docs/architecture.md) — package map (`packages/*` vs `ee/*`), verification scripts, and SST upgrades
- [**Contributing Guide**](./CONTRIBUTING.md) & [**Security Policy**](./SECURITY.md)

---

## Open-Core Licensing

- **`packages/*` — [MIT License](./LICENSE):** The local-first visual designer, two-way SST v4 compiler, 18-provider BYOK AI engine, Vibe Studio Workbench, Full-Stack Preview Bridge, FinOps estimator, static security analyzer, and Yjs primitives are 100% open source with zero login or paywalls.
- **`ee/*` — [Ezzo Cloud & Enterprise License (ELv2)](./ee/LICENSE.md):** Multi-user team workspaces, org RBAC, Change Proposals, Challenges, Quorum Voting, Design Polls, billing, GitHub/GitLab PR mirrors, and Cloudflare Containers SSR previews are source-available for evaluation and commercially licensed for production/hosted use.

## Contributing

Contributions to `packages/*` (MIT) and `examples/architectures/` are especially welcome. Run the verification suite before opening a PR:

```bash
bun run check        # Biome lint + TypeScript typecheck + MIT core tests
bun run test:ee      # Enterprise / cloud package tests
bun run check:oss    # Open-core boundary & license hygiene check
```

See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for guidelines.
