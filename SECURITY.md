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
- **Cloud collaboration (`packages/collab`, `ee/control-plane`)** separates editing state (Yjs CRDT) from governance/RBAC/deploy locks (PostgreSQL + server-signed `0x02` frames). Client-sent governance frames are dropped at the Durable Object edge.
- **Cloud credentials:** Ezzo Cloud never stores customer AWS or Cloudflare secret keys; production deploys run via short-lived GitHub OIDC roles pinned to verified cloud account IDs.
