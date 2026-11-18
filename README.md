# ezzo-low

An open-source, AI-driven low-code builder for [SST](https://sst.dev) apps on AWS and Cloudflare.

Three ways to work on the same project:

- **Canvas**: drop components, wire them together.
- **Chat**: describe a system or a screen; a model you supply the key for drafts it.
- **Code**: a real SST v4 project you can read, edit and take away.

Status: early. The designer and the engines behind it work locally. There is no hosted
service, no sign-in and no deploy yet. See [PLAN.md](./PLAN.md) for the roadmap and what has been
tested.

## Run it locally

Needs [Bun](https://bun.sh) 1.4 or newer. To deploy a stack to AWS you also need the
[AWS CLI](https://aws.amazon.com/cli/) with a profile you can sign in with (`aws sso login` or
access keys); designing and previewing work without it.

```bash
bun install
bun run dev      # starts the local server and the designer; open http://localhost:5199
```

Press Ctrl-C to stop both. What you get:

- **Stacks.** The home screen lists your stacks and creates new ones. A stack is a real SST project
  folder under `~/.ezzo-low/stacks/<id>/project` (set `EZZO_LOW_HOME` to move it). You can open it in
  an editor, commit it, or run `sst` in it yourself; every edit in the designer is saved there.
- **Dev stage.** The **Dev stage** button runs the stack in your own AWS account, in a stage called `dev`:
  choose an AWS profile, check which account it is, type the account id to confirm, then **Install**,
  **Diff** (preview, changes nothing), **Deploy**, **Read state** or **Remove**. Logs stream live, and the
  panel shows the resources and URLs that are actually deployed and how they differ from the canvas.

- **Test in cloud.** Deploys a short-lived `preview-<you>` stage to your own AWS account through your
  own repository's GitHub Actions, so you can try a stack before production, with no domain needed
  (AWS and Cloudflare give every app a default URL). Needs a GitHub token, which you
  connect from the panel (see below). Results come back by ezzo-low reading the report the workflow uploads
  to the run, so nothing has to reach your machine from the internet. The 24-hour removal is a
  scheduled workflow in your repository, so it works even when ezzo-low is off. Optionally set
  `EZZO_LOW_PUBLIC_URL` and the `PLATFORM_REPORT_URL` repository variable to have results pushed
  instead of fetched. Not yet exercised against real GitHub and AWS; see PLAN.md.

### Connect GitHub (for Test in cloud)

Open a stack, click **Test in cloud**, and use the **Connect GitHub** box:

1. Click the link. GitHub opens with a token already filled in. Under **Repository access** choose
   *Only select repositories*, pick the repository for this stack, and click **Generate token**.
2. Copy the token GitHub shows you, paste it into the box, and click **Connect**.

That is all. The token is saved on your computer in `~/.ezzo-low/github-token`, readable only by you,
and sent only to GitHub. **Disconnect** deletes it. You can also revoke it any time in GitHub under
Settings, Developer settings, Fine-grained tokens. It has one permission, **Actions: Read and write**,
on that one repository.

(Advanced: setting `EZZO_LOW_GITHUB_TOKEN` when the server starts does the same and takes priority.)

Safety, enforced by the server and not only by the screen: the stage is always `dev`; anything that
touches AWS needs a profile and an account id that matches what AWS says that profile is; the server
listens on 127.0.0.1 only and rejects requests whose Host or Origin is not the designer's. Deploy
creates real resources (and, the first time, SST's own state bucket) in that account; Remove deletes
what Deploy created. Deleting a stack in the app removes its local folder only.

Run the pieces separately with `bun run dev:server` and `bun run dev:web`.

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
| `@ezzo-low/server` | The local API server: stacks on disk, AWS profile checks, `sst` runs with live logs, deployed-state view. Loopback only. |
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
