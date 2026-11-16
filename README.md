# ezzo-low

An open-source, AI-driven low-code builder for [SST](https://sst.dev) apps on AWS and Cloudflare.

Three ways to work on the same project:

- **Canvas**: drop components, wire them together.
- **Chat**: describe a system or a screen; a model you supply the key for drafts it.
- **Code**: a real SST v4 project you can read, edit and take away.

Status: early. The designer and the engines behind it work locally. There is no hosted
service, no sign-in and no deploy yet. See [PLAN.md](./PLAN.md) for the roadmap and what has been
tested.

## Run it

Needs [Bun](https://bun.sh) 1.4 or newer.

```bash
bun install
bun run dev      # designer at http://localhost:5199
```

## Packages

| Package | What it does |
|---|---|
| `@ezzo-low/graph` | The graph model every other part shares: components, connections, schema. |
| `@ezzo-low/catalog` | The component catalog, extracted from SST's own sources, plus connection rules. |
| `@ezzo-low/sync` | Graph to SST code and back. Rewrites only what it manages; hand-written code is left alone. |
| `@ezzo-low/ai` | What a model may do: typed canvas operations and checked file writes, with an OpenAI-compatible client. |
| `@ezzo-low/templates` | Starter projects per frontend framework (React + Vite, Astro) and what the AI may do in each. |
| `@ezzo-low/preview` | Runs a generated frontend in the browser. |
| `@ezzo-low/state` | Reads `sst state export` and Pulumi event logs; maps canvas components to deployed resources and reports drift. Browser-safe. |
| `@ezzo-low/collab` | Real-time collaboration on a Cloudflare Durable Object (Yjs). Spike; runs locally on `workerd`. |
| `@ezzo-low/github` | GitHub REST client for the deploy flow: App auth, repo creation, one-commit project writes, workflow runs and logs. |
| `@ezzo-low/trust` | Security checks: webhook signatures, GitHub OIDC token verification, the AWS OIDC role template. |
| `@ezzo-low/web` | The designer app: canvas, assistant, and a workbench for frontend code with live preview. |

## Checks

```bash
bun run check            # lint, typecheck, tests
bun run catalog:extract  # rebuild the catalog from the pinned SST version (downloads SST's platform sources)
bun run --filter=@ezzo-low/sync check:sst   # typecheck generated code against SST's real types
bun run --filter=@ezzo-low/sync check:fresh # install, `sst install` and typecheck a freshly generated project (needs network)
bun run ai:eval          # score models on canvas operations; needs a key, see below
bun run --filter=@ezzo-low/templates check:build   # install and build each starter for real
```

## Model keys

You bring your own. In the designer, open the Assistant tab and enter a key; it is stored in your
browser only. To try the assistant without a key, run `bun packages/ai/scripts/fake-endpoint.ts`
and point the Endpoint setting at `http://localhost:5197`.

For the command-line evals: Copy `.env.example` to `.env.local` (gitignored) and set `OPENROUTER_API_KEY`
to run the evals. Any OpenAI-compatible endpoint works with the client in `@ezzo-low/ai`.

## Upgrading SST

The catalog describes one SST version: the one pinned in
`packages/catalog/sst-project/package.json`. Change it there, run `bun run catalog:extract`,
then run the checks.

## Licence

[MIT](./LICENSE)
