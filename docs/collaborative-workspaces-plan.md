# Collaborative Workspaces Plan (`feat/collab-workspaces`)

Date: 2026-12-13  
Branch: `feat/collab-workspaces`

## 1. Locked-In Architectural Decisions

| # | Decision | Selected Option | Rationale & Constraints |
| --- | --- | --- | --- |
| 1 | **Licensing & Repo Boundary** | **Open-Core** (`packages/*` MIT + `ee/*` Commercial / ELv2) | Solo local-first designer, `@ezzo-low/graph`, `@ezzo-low/sync`, BYOK AI, FinOps, Security, and `lowcode/app.graph.json` remain 100% MIT with zero lock-in. Multi-user governance, rooms, RBAC, and billing live behind a clean `WorkspaceBackend` extension seam in `ee/*`. |
| 2 | **Control-Plane Cloud Home** | **All-in on Cloudflare** | Cloudflare Workers (Hono RPC) + SQLite Durable Objects (`ProjectRoom`) + R2 (immutable snapshots) + Queues + Neon Postgres via Hyperdrive + `@cloudflare/sandbox` for SSR previews. Direct Worker-to-DO bindings avoid cross-cloud hops; Hono + Drizzle remains portable. |
| 3 | **Auth Stack** | **`better-auth` (Self-Hosted MIT)** on Drizzle + Hono | Core `better-auth`, `organization`, `apiKey`, `@better-auth/sso` (SAML 2.0/OIDC), and `@better-auth/scim` are **MIT-licensed and $0/user** when self-hosted on our own Postgres. **Constraint:** Do not use Better Auth's optional paid managed cloud/dashboard/self-service portal; build audit logs and workspace settings in our own Drizzle/Postgres control plane. |
| 4 | **GitHub Sync Mode** | **Cloud-native `draft` → 1:1 GitHub PR mirror on `open`** (opt-in) | Live co-editing in `draft` stays in Ezzo Cloud Yjs rooms (no noisy Git commits). Marking a Proposal `open` on a GitHub-connected stack mirrors 1:1 to a GitHub PR (`ezzo/proposal-<id>`) with FinOps + Security Impact Cards and a GitHub Check Run enforcing Ezzo Challenges & Quorum Votes. |

## 2. Two-Plane Security Invariant

- **Multiplayer Editing Plane (Yjs CRDT + Cloudflare SQLite Durable Objects)**: `Graph` (`app`, `nodes`, `edges`, `diagram`, `finops`, `security`), project `Files` (`Y.Text`), ephemeral `Awareness` (cursors, selections, viewport follow).
- **Governance & Identity Plane (Hono RPC + PostgreSQL/Drizzle)**: Orgs, workspaces, RBAC, Stripe entitlements, anchored comment threads, Challenges, Change Proposals, Votes (`evaluated_head_hash`), SecurityWaiver sign-offs, and audit log. Mutations broadcast server-signed `0x02` JSON events via DO WebSockets—never stored inside Yjs `Y.Doc`.

## 3. Phased Implementation Plan

### Phase 1: Open-Core Seam & Productionizing `@ezzo-low/collab`
1. **Collision-free IDs in `@ezzo-low/graph`**: Add `collabNodeId()` (`n_<8-char-base36>`) alongside `nextNodeId()` so concurrent collaborators never collide on sequential `n1..nN` IDs.
2. **Full `@ezzo-low/graph` CRDT parity in `@ezzo-low/collab`**:
   - Sync `app.home`, `app.clouds`, `node.link` (`outputs`, `include`), `graph.diagram` (`shapes`, `members`, `title`, `steps`), `graph.finops` (`preset`, `custom`, `includeFreeTier`, `monthlyBudgetUsd`, `overrides`), and `graph.security`.
   - Add scoped `createGraphUndoManager(doc, origin)` so `Cmd+Z` only undoes local edits.
   - Replace destructive full-text file replacement in `loadFiles()` with minimal prefix/suffix diff splicing on `Y.Text` so remote cursors stay intact.
3. **Production `ProjectRoom` Durable Object & Wire Protocol**:
   - Upgrade `ProjectRoom` to multiplexed binary framing (`0x00` Yjs Sync, `0x01` Awareness, `0x02` Server Governance Event, `0x03` Room Control/Eviction).
   - Add SQLite-backed WAL storage (`yjs_wal` + `yjs_snapshot`) with automatic fallback to chunked KV when running in non-SQLite test environments, plus alarm-based compaction (removing the 128 KiB single-key ceiling and per-keystroke full-snapshot write amplification).
   - Add WebCrypto Ed25519 Room JWT verification (`role: "editor" | "viewer"`, `exp`, `roomId`) + `/broadcast` and `/evict` internal control-plane endpoints.
   - Upgrade `connectProject()` client with state-vector sync handshake, awareness presence, governance event subscription, and token auth.
4. **Open-Core Seam in `packages/web`**:
   - Extract `WorkspaceBackend` interface + `LocalLoopbackBackend` (default MIT implementation wrapping `api.ts`) + React context (`WorkspaceBackendProvider` / `useWorkspaceBackend`) so `packages/web` remains 100% MIT and zero-config locally while `ee/*` can mount `CloudWorkspaceBackend` cleanly.

### Phase 2: Orgs, Billing (`better-auth` + Stripe) & Anchored Discussions
- Stand up Cloudflare Workers Control Plane (`Hono RPC` + `Drizzle` + `Neon Postgres` + self-hosted MIT `better-auth` with `organization` & `apiKey` plugins + Stripe per-seat billing).
- Ship semantic `Anchor` comment threads (`node`, `node_prop`, `edge`, `canvas`, `code_range` via `Y.RelativePosition`, `finding`) multiplexed over `0x02` room events.

### Phase 3: Change Proposals (Stack RFCs), Visual Graph Diff & GitHub PR Mirroring
- Protected stacks (`protected_main`), Proposal Branch Yjs rooms (`proposal:<id>`), semantic `GraphDiff` + canvas overlay diff, automated FinOps + Security Impact Cards, three-way merge with conflict resolver, and opt-in 1:1 GitHub PR mirroring on `open`.

### Phase 4: Challenges, Counter-Proposals, Voting & Auto-ADRs
- Blocking/advisory Challenges with one-click Counter-Proposals and side-by-side FinOps/Security comparisons.
- Server-enforced Approval Voting & Quorum Policies (`evaluated_head_hash` stale-vote detection), Design Polls, auto-generated `lowcode/decisions/<adr>.md`, `@cloudflare/sandbox` SSR previews, and `ezzo connect` CLI bridge.
