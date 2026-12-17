# ezzo-low Social Launch Kit

Attach [`ezzo-low-launch.mp4`](./ezzo-low-launch.mp4) (poster [`ezzo-low-launch.jpg`](./ezzo-low-launch.jpg) is baked into frame 0 so thumbnails render crisply on X, LinkedIn, Slack, and Discord).

## X / Twitter (Single Post)

Prompt an architecture. Ship real SST v4.

We open-sourced **ezzo-low** — an AI-native builder for AWS & Cloudflare where an AI assistant drives the whole loop:

- **System design** → typed AWS + Cloudflare graph + two-way `infra/app.ts`
- **Frontend dev** → React/Astro/Next.js live in-browser workbench
- **FinOps & Security** → live monthly cost & pre-deploy guardrails
- **MIT core, BYO AI key, zero lock-in**

`bun run dev` → https://github.com/KBoudich/ezzo-low

## LinkedIn

Most AI coding tools generate unverified infrastructure files. Most architecture diagram tools go stale the day after they're drawn.

Today we're open-sourcing **ezzo-low** — an **AI-native, local-first builder for SST v4 on AWS and Cloudflare** where an AI assistant drives the full stack end to end:

- **AI System Design:** Describe your architecture (or drop a diagram screenshot) and watch typed AWS & Cloudflare resources wire up on the canvas in two-way sync with real `infra/app.ts` TypeScript.
- **AI Frontend Workbench:** Prompt and iterate on real React + Vite, Astro, React Router, Next.js, or TanStack Start screens with an in-browser live preview wired directly to your APIs.
- **Live FinOps & Security Guardrails:** Catch unauthenticated routes, leaked secrets, and monthly cost deltas before anything touches your cloud account.
- **BYO AI Key & Zero Lock-In:** Works with any OpenAI-compatible model. Every stack is a standard SST v4 repo on disk under the **MIT license**.

Try it locally in 30 seconds:
`git clone https://github.com/KBoudich/ezzo-low && cd ezzo-low && bun install && bun run dev`

Repo: https://github.com/KBoudich/ezzo-low

## Show HN (Hacker News)

**Title:** Show HN: ezzo-low – Open-source AI-native builder for AWS/Cloudflare (System Design → Frontend → FinOps on SST v4)

**Body:**
Hi HN,

I built ezzo-low because AI coding tools still treat cloud architecture, frontend code, security, and cloud cost as disconnected silos — and visual infra tools usually trap you in proprietary YAML.

ezzo-low runs locally (`bun run dev`), lets you bring any OpenAI-compatible model key, and puts an AI assistant in charge of the full loop on top of a real SST v4 TypeScript repository:

- **AI System Design (`@ezzo-low/ai` + `@ezzo-low/catalog`):** Prompt a system (or drop a diagram image) and the model proposes typed graph operations validated against a catalog extracted directly from SST v4's AWS & Cloudflare sources.
- **Two-Way TypeScript (`@ezzo-low/sync`):** Every canvas or AI edit updates `infra/app.ts` cleanly; editing the code in your IDE updates the canvas while preserving hand-written code.
- **AI Frontend Workbench (`@ezzo-low/templates` + `@ezzo-low/preview`):** Generate and edit React + Vite, Astro, React Router, Next.js, or TanStack Start UIs with a live in-browser preview wired to your backend routes.
- **Live FinOps & Security:** Estimates monthly cost across idle/startup/growth tiers and flags unauthenticated API routes or secret patterns with one-click fixes before deploy.

The solo local designer in `packages/*` is 100% MIT with zero login or paywalls. `ee/` (ELv2) adds collaborative team workspaces, Change Proposals with Architect quorum, auto-ADRs, and OIDC account-pinned deploys.

Would love feedback on the typed AI graph ops and what AWS/Cloudflare patterns you'd want next.
