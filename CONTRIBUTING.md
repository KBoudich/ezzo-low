# Contributing to ezzo-low

Thank you for your interest in contributing to `ezzo-low`!

## Repository & Licensing Structure

`ezzo-low` uses an **open-core** layout:

- **`packages/*`** — 100% open-source under the [MIT License](./LICENSE). This is the complete local-first solo designer, compiler, AI assistant, FinOps estimator, security analyzer, and Yjs collaboration primitives.
  - **Strict rule:** No file in `packages/*` may import from `ee/*` or `@ezzo-low/ee-*`.
- **`ee/*`** — Source-available under [ee/LICENSE.md](./ee/LICENSE.md) (`LicenseRef-ELv2`). Contains multi-tenant control plane, organization RBAC, Change Proposals, Quorum Voting, Design Polls, billing, and remote preview sandboxes.

By submitting a pull request to `packages/*`, you agree to license your contribution under the MIT License. Contributions to `ee/*` are licensed under `ee/LICENSE.md`.

## Local Setup

Requires [Bun](https://bun.sh) 1.4+.

```bash
bun install
bun run dev      # solo MIT designer on http://localhost:5199
```

## Checks Before Opening a PR

```bash
bun run check        # Biome lint, TypeScript typecheck, and MIT tests
bun run test:ee      # Enterprise/cloud package tests
bun run check:oss    # Open-core boundary and license metadata verification
```

## Guidelines

- Keep `packages/*` 100% functional offline/locally with zero login or paywalls.
- Add unit tests for new behavior and bug fixes.
- Do not commit secrets, `.env` files, or machine-specific absolute paths.
