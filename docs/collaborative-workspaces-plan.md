# Collaborative Workspaces Plan (`ezzo-low`)

Updated: 2026-12-14  
Status: Phases 1–4 implemented, verified end-to-end in Chrome, and merged into `main`. Phase 5 (Production Deploy Locking, Cloud Account Pinning, Billing Checkout & Live Deploy) planned below.

## 1. Locked-In Architectural Decisions

| # | Decision | Selected Option | Rationale & Constraints |
| --- | --- | --- | --- |
| 1 | **Licensing & Repo Boundary** | **Open-Core** (`packages/*` MIT + `ee/*` Commercial / ELv2) | Solo local-first designer, `@ezzo-low/graph`, `@ezzo-low/sync`, BYOK AI, FinOps, Security, and `lowcode/app.graph.json` remain 100% MIT with zero lock-in. Multi-user governance, rooms, RBAC, and billing live behind a clean `WorkspaceBackend` extension seam in `ee/*`. |
| 2 | **Control-Plane & Real-Time Home** | **All-in on Cloudflare** (Workers + SQLite Durable Objects + R2 + Neon Postgres via Hyperdrive) | Cloudflare SQLite Durable Objects provide a single-threaded stateful actor per room (`Y.Doc` in RAM + local SQLite WAL + `$0` idle WebSocket Hibernation + `<10 ms` cursor fanout), avoiding the DynamoDB contention and stateless Lambda overhead of AWS API Gateway WebSocket. Hono + Drizzle stays portable. |
| 3 | **Auth Stack** | **`better-auth` (Self-Hosted MIT)** on Drizzle + Hono | Core `better-auth`, `organization`, `apiKey`, `@better-auth/sso` (SAML 2.0/OIDC), and `@better-auth/scim` are **MIT-licensed and $0/user** when self-hosted on our own Postgres. **Constraint:** Do not use Better Auth's optional paid managed cloud/dashboard/self-service portal; audit logs and workspace settings live in our own Drizzle/Postgres control plane. |
| 4 | **GitHub Sync Mode** | **Cloud-native `draft` → 1:1 GitHub PR mirror on `open`** (opt-in) | Live co-editing in `draft` stays in Ezzo Cloud Yjs rooms (no noisy Git commits). Marking a Proposal `open` on a GitHub-connected stack mirrors 1:1 to a GitHub PR (`ezzo/proposal-<id>`) with FinOps + Security Impact Cards and a GitHub Check Run enforcing Ezzo Challenges & Quorum Votes. |
| 5 | **Concurrent Deploy Locking** | **3-Layer Defense** (Postgres Stage Lease + GitHub Actions `concurrency` + SST/Pulumi State Lock) | Prevents simultaneous deploys to the same `(stack_id, stage)` from colliding on Pulumi state locks or silently reverting newer changes. Never cancel an in-flight Pulumi apply (`cancel-in-progress: false`). |
| 6 | **Team Cloud Credentials (AWS & CF)** | **Zero Shared Personal Profiles — Workspace-Pinned Account IDs + GitHub OIDC / Scoped Tokens** | Ezzo Cloud never stores customer AWS access keys or Cloudflare API tokens. Shared deploys use GitHub Actions OIDC (AWS) and GitHub Environment Secrets (scoped Cloudflare API tokens); local laptop deploys verify `sts:GetCallerIdentity().account === workspaceEnv.awsAccountId` (and `cloudflareAccountId`) and are isolated to personal stages (`--stage <user>`). |

---

## 2. Two-Plane Security Invariant

- **Plane 1 — Multiplayer Editing Plane (Yjs CRDT + Cloudflare SQLite Durable Objects)**:
  - Holds `Graph` (`app`, `nodes`, `edges`, `diagram`, `finops`, `security`), project `Files` (`Y.Text`), and ephemeral `Awareness` (`0x01` cursors, selections, viewport follow; replayed to late joiners, never written to disk).
  - Persists incremental updates to an append-only WAL (`yjs_wal`) compacted via `alarm()` to `yjs_snapshot` + R2 checkpoints (eliminating the 128 KiB KV ceiling and per-keystroke full-snapshot writes).
  - Enforces 5-minute Ed25519 Room JWTs (`role: "editor" | "viewer"`, `roomId`, `exp`). `viewer` sockets cannot mutate the `Y.Doc`.
- **Plane 2 — Governance & Identity Plane (Hono RPC + Neon PostgreSQL/Drizzle + Self-Hosted `better-auth`)**:
  - Holds Orgs, Workspaces, RBAC (`owner | admin | architect | builder | reviewer`), Stripe Entitlements, Anchored Comment Threads, Change Proposals, Challenges, Votes (`evaluatedHeadHash`), `SecurityWaiver` sign-offs, Deploy Locks, and Audit Logs.
  - Mutations go over authenticated HTTPS Hono RPC, are validated/persisted in PostgreSQL, and push server-authoritative **`0x02` Governance Events** down the existing `ProjectRoom` WebSocket (`<50 ms` live UI updates). Client-sent `0x02` and `0x03` frames are strictly dropped to prevent forgery.

---

## 3. Concurrent Deploy Conflict Prevention (3-Layer Defense)

Two teammates clicking **Deploy** on the same stack and stage (`staging` / `prod`) must never race on SST/Pulumi state or silently overwrite each other:

1. **Layer 1 — Control Plane Stage Lease (`deploy_locks` in PostgreSQL + Live `0x02` Broadcast)**
   - Atomic lease keyed by `(stack_id, stage)` storing `{ holderUserId, runId, graphHash, startedAt, expiresAt }`.
   - Concurrent deploy requests to an already-locked `(stack_id, stage)` immediately fail with **`409 Conflict`** (*"Alice is deploying `staging` — started 32s ago"*).
   - Broadcasts `0x02` `deploy.started` and `deploy.finished` events to `ProjectRoom` so every collaborator's Deploy button disables live with an active progress pill.
2. **Layer 2 — GitHub Actions `concurrency` Group (CI Serialization)**
   - Generated `.github/workflows/deploy.yml` enforces per-stage queuing:
     ```yaml
     concurrency:
       group: sst-deploy-${{ inputs.stage }}
       cancel-in-progress: false
     ```
   - `cancel-in-progress: false` ensures an in-flight Pulumi/SST apply is **never killed mid-flight** (which would leave stuck state locks or half-provisioned resources).
   - Open Change Proposals deploy to isolated ephemeral stages (`pr-<id>`), so reviewers never collide with `staging` or each other.
3. **Layer 3 — SST v4 / Pulumi Native State Lock**
   - Final atomic backstop if a developer invokes `sst deploy` directly outside Ezzo Cloud.

---

## 4. Team AWS & Cloudflare Access, Account Pinning & RBAC

Personal AWS profiles (`~/.aws/credentials`) and personal Cloudflare tokens are for **solo local mode only** and must never be shared or uploaded to Ezzo Cloud.

### 4.1 Workspace Environment Account Pinning (Bootstrap Ownership)
- When an `Owner` or `Admin` bootstraps a workspace's cloud account the first time (e.g., via `createAwsRole`), `ee/control-plane` pins **`awsAccountId`** (e.g., `123456789012`), **`oidcRoleArn`**, and **`cloudflareAccountId`** onto the **Workspace Environment** (`dev`, `staging`, `prod`) in PostgreSQL — **never** on the individual user's profile.
- Only `Owner` / `Admin` roles may bind or change a Workspace Environment's cloud account IDs or OIDC role ARN.

### 4.2 Two Authorization Paths
1. **Shared Team Deploys (`pr-*`, `staging`, `prod` via GitHub Actions)**
   - **AWS**: GitHub Actions authenticates via **GitHub OIDC → `sts:AssumeRoleWithWebIdentity`** into an org-owned IAM role scoped to the repo + branch/environment (`ezzo-deploy-dev` for sandbox/PRs; `ezzo-deploy-prod` trusting *only* `refs/heads/main`). Teammates never need personal AWS profiles; authorization is governed by **Ezzo Workspace RBAC + GitHub Environment Protection Rules**.
   - **Cloudflare**: Scoped least-privilege Cloudflare API Tokens (restricted to the specific `cloudflareAccountId` and required Workers/DO/R2/D1/KV permissions — never Global API Keys) stored as **GitHub Environment Secrets** (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`). Ezzo Cloud stores **zero** customer AWS or Cloudflare secrets.
2. **Local Laptop Deploys (`sst dev` / `ezzo connect` with local CLI profile)**
   - **AWS Account Pin Verification**: Before running `sst dev` / `sst deploy` locally on a shared workspace stack, `ezzo-low` calls `sts:GetCallerIdentity` (`api.identity(profile)`) and verifies:
     ```ts
     callerIdentity.account === workspaceEnv.awsAccountId
     ```
     If it matches, AWS IAM/SSO itself has confirmed the developer has access to that account; local runs are forced into an isolated personal stage (`--stage <user>`), never `staging`/`prod`. If it mismatches, the deploy is blocked with an actionable error.
   - **Cloudflare Account Pin Verification**: Verifies the local Cloudflare auth session includes `workspaceEnv.cloudflareAccountId` before allowing a local deploy.

### 4.3 Environment RBAC Matrix
- **`Reviewer`**: View stacks, FinOps/Security reports, comment, raise Challenges, advisory votes — cannot trigger deploys.
- **`Builder`**: Edit draft/proposal rooms; can trigger deploys to personal `dev` and ephemeral `pr-*` stages only.
- **`Architect` / `Admin` / `Owner`**: Can trigger deploys to `staging` and `prod` (`prod` requires a merged, quorum-approved commit on `main`).
- **`Admin` / `Owner`**: Bind/rotate Workspace Environment `awsAccountId`, `oidcRoleArn`, `cloudflareAccountId`, and billing/SSO policies.

---

## 5. Implementation Status & Remaining Roadmap

### Completed (Merged to `main`)
- **Phase 1 — Open-Core Seam & Production `@ezzo-low/collab`**:
  - Collision-free `collabNodeId()` (`packages/graph`), full `Graph` CRDT parity (`app.home`, `app.clouds`, `node.link`, `diagram`, `finops`, `security`), scoped `createGraphUndoManager`, minimal `patchYText` splicing.
  - Multiplexed `ProjectRoom` (`0x00`–`0x03`), SQLite WAL + chunked-KV fallback + `alarm()` compaction, Ed25519 Room JWT auth, viewer read-only enforcement, anti-forgery drops, `/broadcast`, `/evict`, `/compact`.
  - CodeMirror 6 + `y-codemirror.next` in `Workbench.tsx`; `WorkspaceBackend` open-core seam & `LiveGraphSyncBridge` in `packages/web`.
- **Phase 2 — Control Plane, Self-Hosted `better-auth`, Billing & Real-Time Discussions**:
  - `ee/control-plane` (Hono RPC, 18-table Drizzle Postgres schema + `0000` & `0001` migrations for Neon/Hyperdrive, self-hosted MIT `better-auth` RBAC, Stripe HMAC webhook, anchored threads + `0x02` live broadcasts).
- **Phase 3 — Change Proposals (Stack RFCs), Semantic Diff, Impact Cards & PR Mirroring**:
  - `diffGraphs`, `threeWayMergeGraph` with conflict detection, `graphHash`, automated FinOps + Security Impact Cards, Proposal RPCs, opt-in 1:1 GitHub PR mirror hook on `open`, `ProposalDiffOverlay`.
- **Phase 4 — Challenges, Counter-Proposals, Quorum Voting, Auto-ADRs & Cloud Shell**:
  - Blocking/advisory Challenges, Counter-Proposals with FinOps/Security comparisons, server-enforced Quorum (`evaluatedHeadHash` stale-vote dismissal, budget threshold Admin gate, second-person SecurityWaiver rule), auto-generated `lowcode/decisions/NNNN-<slug>.md`.
  - Real-time `TeamSidebar` (`ee/collab-web`), `RemoteSandboxRuntime`, runnable `ee/cloud-app` shell, and one-command local multiplayer `bun run dev:cloud` verified in two-tab Chrome E2E.

### Phase 5 — Production Launch & Deploy Safety (Remaining)
1. **Stage Deploy Leases & Cloud Account Pinning (`ee/control-plane` + `packages/server`)**:
   - Add `workspace_environments` (`awsAccountId`, `oidcRoleArn`, `cloudflareAccountId`, `minDeployRole`) and `deploy_locks` (`stackId`, `stage`, `holderUserId`, `runId`, `graphHash`, `expiresAt`) tables + migration `0002`.
   - Add `/rpc/stacks/:stackId/deploys` lease acquire/release endpoints with `409 Conflict` + `0x02` `deploy.started`/`deploy.finished` broadcasts + Environment RBAC + local `sts:GetCallerIdentity` account pin check.
2. **Live Canvas Cursors & Collaborative CodeMirror Binding**:
   - Wire `onPointerMove` → `backend.liveSync.setCursor(...)`, `onFollowPeer` → `flow.setViewport(...)`, and `fileText(doc, open)` → `<CodeEditor yText={...} />`.
3. **Self-Serve Stripe Checkout & Org/Invite UI**:
   - Add `POST /rpc/billing/checkout` & `/rpc/billing/portal` plus Org/Workspace Switcher & Invite modal in `ee/cloud-app`.
4. **Production GitHub App PR Mirror & Check Run**:
   - Wire `@ezzo-low/github` installation tokens + GitHub REST API into `GitHubMirrorAdapter` + `Ezzo Governance` Check Run + workflow `concurrency` block.
5. **Production Deployment & Post-MVP**:
   - Apply Drizzle migrations to Neon Postgres, create R2 bucket, set Wrangler secrets, `wrangler deploy` `ee/control-plane`, host `ee/cloud-app`.
   - Post-MVP: `/rpc/sandboxes/*` backend Worker using `@cloudflare/sandbox` and `ezzo connect` CLI bridge.
