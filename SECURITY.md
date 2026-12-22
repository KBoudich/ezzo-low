# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in `ezzo-low` (either in the MIT-licensed `packages/*` core or in `ee/*`), please **do not** open a public GitHub issue.

Instead, report it privately via **GitHub Security Advisories** ("Security" tab → "Report a vulnerability") on this repository.

Please include:
- A clear description of the issue and potential impact.
- Minimal reproduction steps or a proof of concept.
- Affected package(s) and version/commit hash.

## Response Expectations

- We aim to acknowledge private reports within **3 business days**.
- Once confirmed, we will coordinate a fix and disclosure timeline with you.

## Security Architecture Notes

- **Local solo server (`@ezzo-low/server`)** binds strictly to `127.0.0.1` and enforces `Host`/`Origin` guards.
- **BYOK AI key vault (`packages/ai/src/byok.ts`):** User API keys are never persisted in `localStorage` or any database. Keys are encrypted with **AES-256-GCM** inside an **`HttpOnly`** cookie (`Secure; SameSite=None` in Cloud, `SameSite=Lax` locally) and injected server-side by the streaming AI proxy with strict SSRF protection blocking private/loopback endpoints in Cloud mode.
- **Ephemeral SSR Preview Sandboxes (`ee/control-plane`):** Preview containers run isolated per user session behind an auth-gated proxy, with a 20-minute hard TTL, 3-minute idle auto-sleep, and per-user concurrency caps.
- **Cloud collaboration (`packages/collab`, `ee/control-plane`)** separates editing state (Yjs CRDT) from governance/RBAC/deploy locks (PostgreSQL + server-signed `0x02` frames). Client-sent governance frames are dropped at the Durable Object edge.
- **Cloud credentials:** Ezzo Cloud never stores customer AWS or Cloudflare secret keys; production deploys run via short-lived GitHub OIDC roles pinned to verified cloud account IDs.
