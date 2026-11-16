# Real-time Collaboration Spike Notes (`@ezzo-low/collab`)

## Question & Outcome

Can two browser tabs edit the same project (the `@ezzo-low/graph` canvas plus project files) and converge, with state surviving the Durable Object being evicted?

**Yes.** Tested locally against Cloudflare's `workerd` runtime via Miniflare:
- Two concurrent clients editing the same room (one moving node `n1`, one changing a prop on node `n2`, and both editing `packages/functions/src/create-order.ts`) converge to the identical `Graph` and `Files`.
- A late joiner connecting after those edits receives the full converged state on initial handshake.
- Disposing the local `workerd` runtime and starting a fresh instance against the same Durable Object persistence directory restores the room from `ctx.storage` inside `ctx.blockConcurrencyWhile(...)` with zero data loss.

## Runtime & Package Versions Used

- **Bun**: `1.4.4` (`darwin x64`)
- **Cloudflare Workers Runtime (`workerd`)**: `1.20260730.1` (`@cloudflare/workerd-darwin-64@1.20260730.1`)
- **Miniflare**: `4.20260730.0` (`compatibilityDate: "2025-01-01"`)
- **Yjs**: `13.6.33`
- **esbuild**: `0.28.2` (bundles `src/worker.ts` + `yjs` into a single `239,135`-byte ESM worker script for `workerd`)
- **TypeScript**: `7.0.2`
- **Biome**: `2.6.8`

## Measurements

### 1. Persisted Document Size (`Y.encodeStateAsUpdate(doc)`)

Measured against `@ezzo-low/graph/sample` (`orders` service: 8 nodes, 8 edges) and `@ezzo-low/sync`'s `projectFiles(sample)`:

| Payload | Files | Raw UTF-8 Size | Yjs Encoded / DO Stored Size (`yjs:doc`) |
| --- | --- | --- | --- |
| `sample` graph only (`loadGraph`) | — | `3,088 B` (pretty JSON) | `2,586 B` (`2.53 KiB`) |
| `sample` graph + `projectFiles(sample)` | 9 files | `3,088 B` + `6,141 B` = `9,229 B` | `8,915 B` (`8.71 KiB`) |
| `sample` + `aws.StaticSite` React + Vite starter | 18 files | — | `13,300 B` (`12.99 KiB`) |

Because `Y.Doc` has `gc: true` enabled by default, deleted items are garbage-collected in memory and `Y.encodeStateAsUpdate(this.doc)` writes a compacted binary snapshot on each update.

### 2. Local Round-Trip Sync Latency

Measured across 50 sequential updates from Client 1 -> Worker -> `ProjectRoom` Durable Object (`Y.applyUpdate` + `await ctx.storage.put` to disk + `peer.send`) -> Client 2 (`doc.on("update")`) over local loopback WebSockets:

| Operation | Min | Median (p50) | Mean | p95 | Max |
| --- | --- | --- | --- | --- | --- |
| Canvas node move (`moveNode`) | `0.76 ms` | `1.58 ms` | `2.20 ms` | `6.31 ms` | `10.44 ms` |
| File text insert (`Y.Text.insert`) | `0.60 ms` | `0.91 ms` | `1.10 ms` | `1.94 ms` | `3.53 ms` |

## Limits Hit During the Spike

1. **`workerd` entry-module export restriction**: `workerd` treats every named export on the Worker entry module as a Worker entrypoint or Durable Object class. Exporting a string constant (`export const DOC_STORAGE_KEY = "yjs:doc"`) from `src/worker.ts` caused `workerd` startup to fail with `Uncaught TypeError: Incorrect type for map entry 'DOC_STORAGE_KEY': the provided value is not of type 'function or ExportedHandler'`. Keeping `src/worker.ts` exports strictly to `ProjectRoom` and `default` resolved this.
2. **Direct import of `cloudflare:workers` in Bun tests**: `cloudflare:workers` is a `workerd` virtual module and is not resolvable when importing `src/worker.ts` directly inside the Bun test runner. Implementing `ProjectRoom` against the standard `DurableObjectState` constructor contract (`constructor(ctx, env)` with `ctx.acceptWebSocket`, `webSocketMessage`, `webSocketClose`, `webSocketError`) works in `workerd` without requiring a runtime `cloudflare:workers` import.
3. **128 KiB per-key limit in Durable Object KV storage**: Standard Durable Object KV storage (`ctx.storage.put(key, value)`) caps each value at `128 KiB` (`131,072 B`). The sample project (`8.71 KiB`) and the React + Vite starter project (`12.99 KiB`) are well below this limit, but larger projects with many source files or uncompacted binary assets would exceed a single key and require either multi-key chunking (`yjs:doc:0`, `yjs:doc:1`, ...) or SQLite-backed Durable Objects (`new_sqlite_classes`).

## What Would Behave Differently on Real Cloudflare

1. **WebSocket Hibernation eviction timing**: On Cloudflare's production edge, an idle Durable Object using `ctx.acceptWebSocket` is evicted from memory after ~10–30 seconds of inactivity while Cloudflare's edge servers keep the client TCP/WebSocket connections open; when the next frame arrives, Cloudflare instantiates `ProjectRoom` and runs `ctx.blockConcurrencyWhile` before invoking `webSocketMessage`. Locally in Miniflare, eviction does not happen on an idle timer automatically and is tested by disposing and restarting the Miniflare/`workerd` instance against the same `durableObjectsPersist` directory.
2. **Network latency vs. local loopback**: Local round-trip sync is ~1–2 ms; on real Cloudflare, clients connect to the nearest PoP and route to the single global `ProjectRoom` instance for that `projectId`, adding WAN RTT (~20–150 ms depending on client distance from the DO's region) plus DO storage write latency.
3. **Storage billing and write amplification**: Persisting the full compacted `Y.encodeStateAsUpdate(this.doc)` on every keystroke (`webSocketMessage`) is simple and safe for a spike, but on production Cloudflare Durable Objects each `storage.put` is billed per write unit. Production should append small incremental updates (`yjs:log:<seq>`) or coalesce writes with a short alarm/debounce and compact periodically.
4. **Authentication & authorization**: The spike Worker routes any `/projects/:projectId` request directly to `env.PROJECT_ROOMS.idFromName(projectId)`. In production, the Worker must verify workspace/project access (OpenAuth session or signed room token) before upgrading the WebSocket.
