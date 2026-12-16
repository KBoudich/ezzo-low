# Ezzo Cloud & Enterprise Edition (`ee/*`) License

Copyright (c) 2026 ezzo-low authors and contributors.

## Open-Core Boundary

- **`packages/*` (MIT License):** All core packages under `packages/*` are 100% open-source under the [MIT License](../LICENSE). You can build, modify, self-host, and redistribute the solo `ezzo-low` designer freely with zero login or paywalls.
- **`ee/*` (Source-Available / Commercial — `LicenseRef-ELv2`):** All code under `ee/*` (`@ezzo-low/ee-control-plane`, `@ezzo-low/ee-collab-web`, `@ezzo-low/ee-cloud-app`, and `@ezzo-low/ee-cli`) is source-available under the **Elastic License 2.0 (ELv2)** terms (canonical text: https://www.elastic.co/licensing/elastic-license) and the Ezzo Commercial License.

## Summary of Permitted & Restricted Uses (`ee/*`)

1. **Non-Production & Evaluation:** You may view, clone, build, and run `ee/*` locally for evaluation, learning, testing, and submitting pull requests.
2. **Production & Managed Service Restrictions:**
   - You may **not** provide `ee/*` to third parties as a hosted or managed service (SaaS).
   - You may **not** circumvent license, entitlement, seat-limit, or feature-gating checks.
   - Running `ee/*` in production for a team or organization requires an active **Ezzo Cloud** subscription or a commercial **Ezzo Enterprise** self-hosted license (`EZZO_ENTERPRISE_LICENSE`).
3. **No Lock-In:** Your infrastructure graphs (`lowcode/app.graph.json`), Architecture Decision Records (`lowcode/decisions/*.md`), and generated SST v4 TypeScript code are always 100% yours and open directly in the MIT-licensed solo `ezzo-low` app.

For commercial or enterprise licensing inquiries, please open a discussion or contact the maintainers via the repository.
