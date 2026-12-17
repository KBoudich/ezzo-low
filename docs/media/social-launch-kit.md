# ezzo-low Social Launch Kit

Attach [`ezzo-low-launch.mp4`](./ezzo-low-launch.mp4) (poster [`ezzo-low-launch.jpg`](./ezzo-low-launch.jpg) is already baked into frame 0 so thumbnails render crisply on X, LinkedIn, Slack, and Discord).

## X / Twitter (Single Post)

Diagrams drift. Infrastructure rots.

We open-sourced **ezzo-low** — a visual cloud architecture builder for AWS & Cloudflare that syncs two-way with real SST v4 TypeScript.

- Drag resources, get clean `infra/app.ts`
- Catch missing authorizers & FinOps cost deltas before deploy
- MIT open-source core, zero lock-in

`bun run dev` → https://github.com/KBoudich/ezzo-low

## LinkedIn

Every engineering team has the same split brain: architecture diagrams live in stale whiteboards while production infrastructure lives in hand-written IaC.

Today we're open-sourcing **ezzo-low** — a local-first, two-way visual builder for **SST v4** on **AWS and Cloudflare**.

What makes it different from diagram tools or closed low-code platforms:
- **Real TypeScript, two-way sync**: Drag an AWS ApiGatewayV2, Lambda Function, DynamoDB table, or Cloudflare Worker onto the canvas and watch `infra/app.ts` update live. Edit the code in your IDE and the canvas follows — hand-written code stays untouched.
- **Built-in guardrails before deploy**: Catches unauthenticated API routes, hardcoded secrets, and monthly FinOps cost deltas directly in the inspector.
- **Zero lock-in**: Every stack is a standard SST v4 project folder on your machine under the **MIT license**. Walk away anytime with `git push` and `sst deploy`.

Try it locally in 30 seconds:
`git clone https://github.com/KBoudich/ezzo-low && cd ezzo-low && bun install && bun run dev`

Repo: https://github.com/KBoudich/ezzo-low

## Show HN (Hacker News)

**Title:** Show HN: ezzo-low – Open-source visual AWS/Cloudflare builder with two-way SST v4 sync

**Body:**
Hi HN,

I built ezzo-low because architecture diagrams always go stale the week after they're drawn, and most visual infra builders trap you in proprietary YAML or opaque hosted runtimes.

ezzo-low runs locally (`bun run dev`), gives you a drag-and-drop canvas for AWS and Cloudflare components, and keeps it in two-way sync with a real SST v4 TypeScript project (`infra/app.ts`). It only rewrites the declarations it manages and leaves your hand-written code alone.

What's in the MIT-licensed local core:
- Visual canvas + component catalog extracted directly from SST v4's own platform sources
- Two-way AST sync (`@ezzo-low/sync`) between the graph and TypeScript
- Static security checks (e.g., public API routes without authorizers, leaked key patterns) and live monthly cost estimation
- BYO-key AI assistant (any OpenAI-compatible endpoint) that proposes typed graph diffs instead of blind file overwrites
- Direct `dev` stage deploy and ephemeral `preview-<you>` deploys via GitHub Actions + AWS OIDC (zero stored cloud keys)

There's also an `ee/` directory (ELv2) for teams that want real-time collaborative workspaces, Change Proposals with Architect quorum, auto-ADRs, and OIDC account pinning. The solo local designer in `packages/*` is 100% MIT with zero login or paywalls.

Would love feedback on the two-way sync engine and what AWS/Cloudflare patterns you'd want supported next.
