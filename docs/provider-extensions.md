# Any provider resource on the canvas, linked to the stack

Date: 2026-11-25. Status: debate and recommendation, nothing built from it yet. Inputs: SST's docs (Tavily), SST's own
`linkable.ts`/`link.ts` sources, three read-only seats run through `omc team` (Claude, Codex `gpt-6.2-sol`, Agy
`Gemini 4 Neon (XHigh)`), and checks on disk.

## The point

SST is open: `sst add <provider>` installs any of 150+ Pulumi/Terraform providers, you use the provider's resources
in the infra file, and `sst.Linkable` links them to the stack. A curated list (the first attempt linked S3, Dynamo and
SQS with hand-written permissions) is the wrong shape. The designer should take **any** provider resource and link it.

## Checked ourselves

- `sst add` pins `providers: { name: "<version>" }`, installs the package and adds the provider's namespace to the
  typed globals; no import. Versions never auto-update; `sst install` after a change.
- After `sst install` the provider packages are on disk with full types: aws has **1,626 resource classes**.
  **No `schema.json` ships in them**, and `.d.ts` cannot tell a secret from a public output
  (`RandomPassword.result` is a plain `Output<string>`). There is no `pulumi` CLI here to fetch a schema.
- Stack creation never runs `sst install`, so a SaaS cannot browse providers from an installed tree per user.
- `Linkable.wrap` sets `cls.prototype.getSSTLink`, so it changes every instance of the class and joins SST's app-wide
  unique-name check (`link.ts`: `sst:` components and wrapped classes). A plain `new sst.Linkable(name, {properties,
  include?})` does neither.

## Where the three seats agreed

1. **Discovery is generated, not curated:** a versioned index per `provider@version`, search-first, class detail
   loaded on demand. SST's own 47+17 components stay the primary palette.
2. **Keep `pulumi:<ctor>`**, tagged-only editing, typed controls for required and primitive/enum fields, JSON fallback,
   hand-written Pulumi stays locked.
3. **Provider onboarding** is a registry manifest (pinned version, auth kind, credential names) driving
   `sst.config`, the deploy workflow and the setup checklist; credential-free providers (`random`, `tls`) just work.
4. **Safety:** registry-listed providers with exact pins in the UI, the AI cannot add providers, credentials or
   Pulumi nodes, `sst install` and typecheck stay in the secret-free job, `sst diff` before production.
   Residual risk nobody can remove: one `sst deploy` process holds every credential it was given.

## Where they differed, and the call

| Question | Claude | Codex | Agy | Call |
| --- | --- | --- | --- | --- |
| Discovery source | schema JSON, `.d.ts` fallback | TypeScript checker over installed globals + schema | shared index from schema; no per-stack install | **Shared index built by a maintainer script (like `extract.ts`) from `.d.ts`, enriched with schema where obtainable**; the SaaS ships it, never installs. Without schema, no output is public until the person ticks it |
| Linking default | class-level `wrap`, adapter registry, id-only fallback | per-instance `sst.Linkable`, explicit public outputs; class wrap opt-in | per-instance `sst.Linkable` as a first-class node added by the drag detour | **Per-instance `sst.Linkable`** (two seats, and it needs no prototype change, fits Stripe/Vercel natively). A class `wrap` stays available as hand-written locked code. The shelved wrap draft (`git stash@{0}`) is superseded |
| First release | 9 steps | 4 steps | 4 steps, cut IAM registry, nested forms, AI ops, unlisted providers, references | **The 4-step slice below** |
| References (`bucket: files.name`) | canvas edges now | edges after round-trip tests | later, keep in locked code | **Later**; `patch.ts` places new statements by text match and cannot reorder |

## Recommended solution

- **Index:** `packages/catalog/scripts/extract-provider.ts` writes `providers/<name>@<version>.json` (class, module,
  args with type/required/doc, outputs) from the installed `.d.ts`; a name index goes to the browser, detail per class
  on demand. First providers: aws, cloudflare, random, tls (already installed), then one Terraform-bridged SaaS.
- **Link:** dragging `Function -> <provider resource>` adds a `sst.Linkable` the way `connectThroughFunction` adds a
  Function. The person ticks which non-secret outputs to expose; the designer writes
  `new sst.Linkable("Orders", { properties: { bucket: orders.bucket } })` (only this generated `x.output` form is parsed
  back, from tagged statements) and `link: [ordersLink]` on the function. For AWS and Cloudflare it also writes an
  `include` stub (never `"*"`), badged "properties only: check permissions" until edited. Sub-ARNs (`${r.arn}/*`) are the
  usual cause of AccessDenied and go in the stub's comment.
- **Provider:** registry manifest -> `providers` in `emitConfig`, generalising `CLOUDFLARE_SECRETS` in the workflow and
  `CloudPreview`.

## Build order

1. Provider index and search picker replacing the `PulumiAdd` field; required/primitive/enum controls with the JSON
   fallback; AWS, Cloudflare, `random`, one bridged provider.
2. Registry-backed "Add provider": pin in `sst.config`, credentials driven from the manifest, workflow and checklist.
3. The `sst.Linkable` node, drag detour, non-secret output picker, "check permissions" badge.
4. Reviewable AI diff for `include`, and the `sst diff` gate when providers or `include` change.
Later: reference edges, multi-resource recipes (BucketV2 + its access block; Stripe Product + Price), `Linkable.env()` for
external compute.

## Built so far

Step 1 (2026-11-25): `bun run extract:providers` (packages/catalog) reads the installed provider type files and writes
`src/providers/`: aws 7.20.0 (1,626 resources, 221 modules), cloudflare 6.15.0 (266), random 4.16.6 (8), tls 5.0.1 (4), in
about 4 s; a small index per provider (aws 197 KB) and one file per module loaded on demand (3.9 MB in all). Each argument
carries its type, whether it is required or deprecated, a one-line description and a control (text, number, true/false,
choice, list, map, or JSON for structures). The palette's search box now also finds provider resources (a **pulumi** group,
case-insensitive, any word order: "dynamodb table", `aws.s3.bucketV2`, "dns record"), click or drag to add, and a valid
class that is not in the index can still be added. The inspector shows the required arguments as typed fields, the rest
under "Optional", and all of them as one JSON box. Checked in a browser: search, add, typing into several fields in a row
(which exposed a bug where committing a field rebuilt the form; fixed), a choice, a map, and the code panel editing a value
from outside. **Secrets:** whatever is typed into a field is written into `infra/app.ts` as plain text and so into git, and the type files
cannot say which arguments are secret. So a text field whose name looks secret (`password`, `token`, `secretKey`, ...;
not `passwordLength`, not a switch or a key's `...Id`) shows a warning under it, and the form says it once at the top.
For RDS that is exactly `password` and `passwordWo`. It is a name guess used only to warn; it does not stop anyone, and
the JSON box and the code panel have no per-field warning. Wiring `sst.Secret` in so a secret never touches the file is
not built. **Not done in step 1:** a secret flag on outputs (the type files cannot carry it), SST components found by the
same search (SST's `Dynamo` does not match "dynamodb"), required arguments are only those the types mark required.

Step 2 (2026-11-25): **a registry of providers** (`packages/catalog/src/provider-registry.ts`): aws, cloudflare, random, tls and
vercel, each with its pinned version, whether SST ships it, how it signs in (a role, secrets, or nothing), the secrets it
reads by environment variable name, the setup steps and a docs link. Vercel is the first credentialed provider beyond
Cloudflare (`VERCEL_API_TOKEN`, named in the package itself). What it drives:
- **The allowlist** for `pulumi:` resources comes from it. This fixes a flaw in step 1: a `random` or `tls` resource picked
  from the search was written to the code but re-read as locked custom code, and its provider was not in `providers`.
- **`sst.config`.** Found by running real `sst install` (4.17.2) on probe projects: `aws` and `cloudflare` may be written
  `{}`, but any other provider is refused without a version (`Provider random is missing a version`), so they are emitted
  pinned (`random: "4.16.6"`, `tls: "5.0.1"`, `vercel: "4.6.0"`). The index also stored tls as `v5.0.1`, which is now stripped.
- **The deploy workflow** takes a list of secret names instead of knowing about Cloudflare; they go to the check step and the
  SST step only, in the protected environment, and the check was run for real (names what is missing, never prints a value).
  A stack that only names Cloudflare still gets its two. A provider with no secrets (random, tls) adds nothing.
- **The setup checklist** is built from the registry (`ProviderAccess`, tested by rendering it).
- **A resource with nothing set is now written with its argument object**: found by running the generated files through real
  `sst install` and `tsc`, which rejected `new random.RandomPassword("Pw")` (its arguments are required), so the generated
  workflow's Typecheck step would have failed. The inspector now says which required arguments are still needed.
**Checked with real SST, by hand (it needs the network, so it is not in the test suite):** the generated `sst.config.ts` and
infra file for an S3 bucket, random, tls, vercel and cloudflare resources pass `sst install` and `tsc` with no errors in them.
**Not done:** an explicit "Add provider" screen (adding a resource already adds its provider to `providers`, so there was
nothing for it to do); a provider outside the registry (needs a maintainer to install it and run the extractor, then list it);
any deploy (Vercel's plugin is fetched from GitHub at deploy time, not tried); the `sst diff` gate (step 4).

Step 3 (2026-11-25, Ralph story S1): **a function links a Pulumi resource through a per-instance `sst.Linkable`.** The
shelved class-level `Linkable.wrap` draft is superseded and not used. Dragging a Function onto an `aws.*` Pulumi
resource makes a normal `link` edge (one change); the designer writes, right after the resource,
`new sst.Linkable("<Name>", { properties: { id: res.id, ... }, include: ... })` and the function's `link:` names it. The
chosen outputs and the `include` live on the resource node (`node.link`), so no new connection syntax was needed.
- Outputs offered in the inspector are the provider index's, minus secret-looking names; `id` is always there.
- `include` is the person's code, kept as typed. Until there is one the statement carries a comment saying where to add
  it (an example that is not a wildcard), the node shows "linked · check permissions", and the inspector says a linked
  function gets no permission until `include` is written. A wildcard in `include` is warned about (never written by the designer).
- Only the exact generated shape is read back (`properties` of `<resource>.<output>` under the output's own name, plus
  `include`); anything else, or an untagged hand-written Linkable, stays locked code and the designer then writes no second
  one (SST refuses two with a name) and links the locked one.
- Only AWS Pulumi resources, from AWS components, can be linked; Cloudflare, random, tls and vercel ones cannot (nothing to
  link them with; Cloudflare bindings were not verified). The assistant cannot connect to, or remove, a Pulumi resource.
- **Found by running real generated code through `tsc`:** `patch` placed an existing statement above a declaration it
  had started to use (a function linking a bucket added after it), for plain SST components as well. That is a
  use-before-declaration error at deploy. `patch` now moves a declaration above its first user (strings and comments do not
  count as uses; a loop of mutual mentions terminates).
- **Checked with real SST by hand:** files generated by the UI for a bucket linked from a function (with an `include`), and a
  broader set (two linked resources, random, vercel) pass `sst install` and `tsc` with no errors in them.
- **Not verified:** a deploy; that a Linkable and the resource it wraps may share a logical name in Pulumi (read in
  `link.ts`: SST's uniqueness set only holds `sst:` components and wrapped classes, and Pulumi names are per type); that
  the permissions written by a person actually work (their `include` is theirs).

Step 4 (2026-11-25, Ralph story S2): **a reviewable `include` and an `sst diff` gate.**
- The assistant may propose an `include` for a linked resource (`setInclude`). It is checked, not trusted: one strict
  grammar (`sst.aws.permission({ actions: [...], resources: [...] })` over the resource's own variable), rebuilt from what
  was read, and refused if it holds a wildcard, another variable, a comment or an extra statement. The change shows in
  the usual review step with a line saying the permission changes; the person accepts or undoes it.
- **The deploy workflow gets a `diff` job** when any resource is linked or a provider needs credentials: it runs
  `sst diff`, writes the result to the run's step summary and never deploys. `deploy` needs `check` and `diff`.
- **Found while building it:** the AWS role is one shared role per account and owner that trusts only the default branch.
  A job inside a GitHub `environment:` presents a different subject and cannot assume it, so with AWS in the stack the
  deploy job is no longer put in an environment (secrets are repository secrets; the checklist says production is then not
  held for approval). Widening the trust is left to the owner.
- **Limits:** for providers other than AWS the diff job uses the preview environment's credentials; the AWS role trust is
  unchanged; the assistant was exercised against a local stub model, not a real one; the diff was run in tests as
  generated YAML, not on GitHub.

## Not verified

Whether Pulumi's package schema can be fetched for SST's Terraform-bridged providers without installing plugins; that a
`sst.Linkable` may share a name with an unwrapped Pulumi resource (read in `link.ts`, not run); a real deploy of a
bridged provider; the size of a generated index.

## About the run

First launch started the Claude and Codex seats but the Agy seat missed its startup window
(`antigravity_startup_ev…`, `panes=2`); it was retried alone with both answers in its brief and answered. Models were
set explicitly: Codex `gpt-6.2-sol` (the strongest listed on this account; effort is the account's configured `medium`,
OMC has no switch for it; the config file's own model is `gpt-5.6-sol` and this run overrode it), Agy
`Gemini 4 Neon (XHigh)`. The earlier note that `omc ask` ran on a model other than the configured one came from a
stale setting (`gpt-6-luna`); the config now says `gpt-5.6-sol`.
