# Monorepo Architecture & Development Guide

`ezzo-low` is a Bun workspace monorepo with a strict open-core boundary between `packages/*` (MIT) and `ee/*` (ELv2 source-available).

## Package Map

```text
packages/                  # 100% MIT Open Source (zero imports from ee/*)
├── ai/                    # Multi-provider AI registry (18 providers), HttpOnly BYOK vault, typed canvas & site agent
├── catalog/               # AWS & Cloudflare catalog extracted from SST v4 + static security rules & fixes
├── collab/                # Yjs CRDT & Durable Object collaboration primitives
├── deploy/                # GitHub Actions & GitLab CI workflow generators (OIDC, security lock, diff gates)
├── finops/                # Regional cost modeling, traffic propagation, scaling curves & optimization findings
├── github/                # GitHub REST client for repo creation, PRs, and workflow runs
├── graph/                 # Shared graph model: components, connections, Zod schemas, built-in samples
├── preview/               # In-browser frontend live preview workbench runtime
├── server/                # Local loopback API server (127.0.0.1:5190: stacks on disk, AWS/SST runner, BYOK proxy)
├── state/                 # SST/Pulumi state export parser and deployed-drift mapper
├── sync/                  # Two-way AST compiler between visual graph and SST v4 TypeScript (infra/app.ts)
├── templates/             # Frontend starters (Astro, React+Vite, React Router, Next.js, TanStack Start) + API Bridge
├── trust/                 # Webhook signature checks, GitHub OIDC verification, AWS OIDC role template
└── web/                   # Visual designer UI (Canvas, AI Assistant, FinOps, Security, Vibe Workbench)

ee/                        # Ezzo Cloud & Enterprise (ELv2 source-available)
├── control-plane/         # Better Auth (GitHub/GitLab OAuth), org RBAC, governance, billing, GitHub/GitLab mirrors, Cloudflare Containers SSR previews
├── collab-web/            # Team sidebar, presence cursors, proposal diff overlay, RemoteSandboxRuntime, cloud workspace backend
├── cloud-app/             # Hosted SaaS entrypoint (low.ezzo.app) and workspace settings
└── cli/                   # Cloud CLI bridge
```

## Development & Verification Scripts

```bash
bun run dev                                         # Local server (127.0.0.1:5190) + web UI (localhost:5199)
bun run dev:fake-ai                                 # Local simulated offline AI endpoint (127.0.0.1:5197)
bun run dev:server                                  # Run local API server independently
bun run dev:web                                     # Run Vite web UI independently

bun run check                                       # Biome lint + TypeScript typecheck + MIT core tests
bun run test:ee                                     # Enterprise / cloud package tests
bun run check:oss                                   # Verify MIT vs ee/* boundary, licenses, and path hygiene
bun run ai:eval                                     # Score models on canvas operations (needs OPENROUTER_API_KEY)
bun run catalog:extract                             # Rebuild component catalog from pinned SST version
bun run --filter=@ezzo-low/sync check:sst           # Typecheck generated code against real SST types
bun run --filter=@ezzo-low/templates check:build    # Build every frontend starter template
```

## Upgrading SST

The component catalog tracks the exact SST version pinned in [`packages/catalog/sst-project/package.json`](../packages/catalog/sst-project/package.json). To upgrade:

1. Bump the `sst` version in `packages/catalog/sst-project/package.json`.
2. Run `bun run catalog:extract`.
3. Run `bun run check` and `bun run --filter=@ezzo-low/sync check:sst`.

## Local Environment Variables

- `EZZO_LOW_HOME` — directory for local stacks and run logs (default: `~/.ezzo-low`)
- `EZZO_LOW_PORT` — local API server port (default: `5190`, bound strictly to `127.0.0.1`)
- `EZZO_LOW_WEB_PORT` — local Vite dev server port (default: `5199`)
- Provider API keys — see [`.env.example`](../.env.example) or configure them directly in the UI via the encrypted `HttpOnly` cookie vault.
