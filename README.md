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
  (AWS and Cloudflare give every app a default URL). Needs a GitHub token and an AWS
  profile; the panel sets both up (see below). Results come back by ezzo-low reading the report the workflow uploads
  to the run, so nothing has to reach your machine from the internet. The 24-hour removal is a
  scheduled workflow in your repository, so it works even when ezzo-low is off. Optionally set
  `EZZO_LOW_PUBLIC_URL` and the `PLATFORM_REPORT_URL` repository variable to have results pushed
  instead of fetched. Not yet exercised against real GitHub and AWS; see PLAN.md.

### Test in cloud: setup in three steps

Open a stack and click **Test in cloud**. The panel walks you through it, and nothing needs a terminal.

1. **Connect GitHub.** Click the link: GitHub opens with a token already filled in. Choose *All
   repositories* (a new repository cannot be picked before it exists), check that Actions,
   Administration, Contents, Workflows and Variables all say *Read and write*, click **Generate
   token**, copy it, paste it into the box and click **Connect**. The token is saved on your
   computer in `~/.ezzo-low/github-token`, readable only by you, and sent only to GitHub.
   **Disconnect** deletes it. Because it can change your repositories, you can narrow it on GitHub
   afterwards (Settings, Developer settings, your token, Repository access) to just the repository
   it created.
2. **Create the repository.** One button creates a private repository on your account and puts the
   stack and the deploy workflows in it. **Push latest changes** sends later edits. (Already have a
   repository? Use *I already have a repository*, then add the workflow files and the
   `AWS_ROLE_ARN` repository variable yourself; ezzo-low never pushes to a repository it did not
   create.)
3. **Give GitHub access to AWS.** Choose an AWS profile, check which account it is, type the account
   id to confirm, and click **Set up the role**. ezzo-low runs a CloudFormation stack in that account
   with your own AWS profile, then stores the role's address in the repository. It is one role for the
   account and your GitHub account, the way SST's own GitHub Actions guide does it: SST's documented
   permissions (its bootstrap and CLI statements, and its "Deployments" template left as SST ships it,
   so the role can deploy any app), shared by every stack. The next stack finds the role and reuses it, and
   adding components never needs a change to it. Workflows of your GitHub repositories on their default
   branch can assume it, never pull requests.

   Be aware of what this means: the role can do anything in the AWS account, as SST's template does.
   Use an AWS account meant for this, and keep unrelated repositories out of the GitHub account that
   uses it. When a deploy is refused, the panel shows which AWS actions were denied, read from the run's
   log (usually an organisation policy). To remove the role, delete the CloudFormation stack
   `ezzo-low-deploy-<your GitHub login>` (GitHub's identity provider in your account is kept, because
   other roles may use it).

After that, **Deploy preview** starts the run. Nothing else deploys: the generated workflow only runs when
you start it, so pushing the stack's files, or opening a pull request, deploys nothing. (A team that wants CI
deploys can generate the workflow with `automatic: true`: a push to the default branch then deploys
`production` and each pull request deploys `pr-<number>`.) (Advanced: setting `EZZO_LOW_GITHUB_TOKEN` when the
server starts replaces step 1 and takes priority.)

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
| `@ezzo-low/templates` | Starter projects per frontend framework (React + Vite, Astro, React Router, Next.js, TanStack Start; Astro, React Router and TanStack Start also on Cloudflare) and what the AI may do in each. React and Astro only, by design: Remix points to React Router, and SvelteKit, Nuxt, SolidStart and Analog sites are deployed but written elsewhere. |
| `@ezzo-low/preview` | Runs a generated frontend in the browser. |
| `@ezzo-low/state` | Reads `sst state export` and Pulumi event logs; maps canvas components to deployed resources and reports drift. Browser-safe. |
| `@ezzo-low/collab` | Real-time collaboration primitives on a Cloudflare Durable Object (Yjs CRDT, multiplexed binary protocol, Ed25519 Room JWT verification). |
| `@ezzo-low/github` | GitHub REST client for the deploy flow: App auth, repo creation, one-commit project writes, workflow runs and logs. |
| `@ezzo-low/trust` | Security checks: webhook signatures, GitHub OIDC token verification, the AWS OIDC role template. |
| `@ezzo-low/server` | The local API server: stacks on disk, AWS profile checks, `sst` runs with live logs, deployed-state view. Loopback only. |
| `@ezzo-low/web` | The designer app: canvas, assistant, and a workbench for frontend code with live preview. |

## Checks

```bash
bun run check            # lint, typecheck, tests
bun run test:ee          # enterprise/cloud package tests
bun run check:oss        # verify MIT vs ee/* open-core boundary and license metadata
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

## License

`ezzo-low` uses an **open-core** model:

- **`packages/*` — [MIT License](./LICENSE):** The complete local-first solo designer, compiler, AI assistant, FinOps estimator, security analyzer, and Yjs collaboration primitives are 100% open-source with zero login or paywalls.
- **`ee/*` — [Ezzo Cloud & Enterprise License (ELv2)](./ee/LICENSE.md):** Multi-user team workspaces, organization RBAC, anchored discussions, Change Proposals, Challenges, Quorum Voting, Design Polls, billing, and remote preview sandboxes are source-available for evaluation and commercially licensed for production / hosted use.

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md) for contribution and vulnerability disclosure guidelines.
