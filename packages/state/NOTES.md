# SST v4 state spike

## What the local run wrote

The throwaway app is `packages/state/fixtures-app/`; it uses SST 4.17.2, `home: "local"`, Pulumi Random 4.16.7, and Pulumi Command 1.0.1. It creates two random resources, a local command, and an `sst.Linkable`. Its final deployed state was exported before `sst remove`.

Observed app-local files:

- `fixtures-app/.sst/outputs.json` is a JSON object of stack output names and resolved values.
- `fixtures-app/.sst/log/pulumi.log` is the human-readable Pulumi update/event output. The captured deploy and refresh logs are in `test/fixtures/*-pulumi.log`.
- `fixtures-app/.sst/log/sst.log` is structured SST CLI diagnostics. During an operation it logged reads and writes for the local home, including a transient Pulumi snapshot path shaped like `.sst/pulumi/<operation-id>/.pulumi/stacks/<app>/<stage>.json`. The transient directory was empty after each command completed.
- `bunx --package sst@4.17.2 sst state export --stage fixture` printed a Pulumi snapshot envelope: `stack`, `latest.manifest`, `latest.secrets_providers`, `latest.resources`, and `latest.metadata`. Each resource has a URN and type, with optional parent, dependencies, inputs, outputs, provider, and property dependency metadata. SST component resources appeared as `sst:sst:Linkable`; the local resources appeared as `random:index/...` and `command:local:Command`.

`test/fixtures/state-snapshot.json` is that real export with `sourcePosition` and `stackTrace` removed because they contained worktree paths. `outputs.json`, `refresh-pulumi.log`, `changed-deploy-pulumi.log`, and `second-deploy-pulumi.log` are captured local outputs. `updates.json` records operations for which the SST diagnostic log supplied an exact ID and start/end times. The second deploy's event output was captured, but its matching SST diagnostic log was overwritten before its operation ID was saved; the reader deliberately leaves unassociated event logs out of `updates` rather than inventing an ID.

The persistent local-home backend path was not inspected because the task forbids looking outside this worktree. The transient project path and CLI interfaces above are observed; they do not establish the location or on-disk schema of SST's persistent local store. In particular, this spike does not prove that the captured text logs are the same serialization as the event-log object consumed by SST Console tooling.

## Secrets and AWS home

This fixture uses `Linkable`, not `Secret`, and contains no secret values. Its export does include a passphrase secrets-provider descriptor and salt. SST documents state secrets as encrypted using the app passphrase; `sst state export --decrypt` is the documented way to print decrypted state. No ciphertext sample was generated here.

For `home: "aws"`, SST documents the state as locally generated and backed up to an S3 bucket typically named `sst-state-<hash>`, with the passphrase stored in SSM at `/sst/passphrase/<app>/<stage>`. SST documents snapshots, update records and event logs as retained state history. AWS behavior, bucket contents, object layout, encryption material, and Console compatibility were not verified: no AWS command or deployment was used.

References: [SST state](https://sst.dev/docs/state/), [SST config](https://sst.dev/docs/reference/config/), [SST CLI state export](https://sst.dev/docs/reference/cli/#state-export), [SST Console updates](https://sst.dev/docs/console/).

## Reader behavior and measurement

On this fixture, 20 sequential `readState()` calls took a median 0.79 ms each (range 0.29–5.97 ms) on this machine with a warm filesystem cache. It returns resources with URN, type, name, parent, dependencies, and outputs; the Pulumi stack's outputs; and update records with parsed resource/action summaries.

The parser deliberately ignores resource inputs, provider IDs, provider references, timestamps attached to individual resources, property dependency details, stack traces, source positions, raw events without a matching update record, and Pulumi internal resources when comparing canvas drift. Drift compares graph nodes with SST component resources by Pulumi component type plus component name; it excludes `sst:sst:LinkRef`, which SST generates internally.

## Commands run

From the worktree root:

```sh
bun install
bun run catalog:extract
```

From `packages/state/fixtures-app/`:

```sh
bunx --package sst@4.17.2 sst add random
bunx --package sst@4.17.2 sst add command
bunx --package sst@4.17.2 sst install
bunx --package sst@4.17.2 sst deploy --stage fixture
bunx --package sst@4.17.2 sst refresh --stage fixture
bunx --package sst@4.17.2 sst deploy --stage fixture
bunx --package sst@4.17.2 sst state export --stage fixture
bunx --package sst@4.17.2 sst refresh --stage fixture
bunx --package sst@4.17.2 sst deploy --stage fixture
bunx --package sst@4.17.2 sst state export --stage fixture
bunx --package sst@4.17.2 sst remove --stage fixture
```

The first deploy attempt failed because a local variable shadowed the `command` provider namespace; after renaming the variable, the deploy, refresh, later deploys, state exports, and final remove completed successfully. The fixture app's changed deploys set the random string length to 9 and then 10.

From the worktree root, final validation:

```sh
bunx biome check --write .
bun run check
bun test packages/state
bun -e 'import { readState } from "./packages/state/src/index.ts"; const samples = []; for (let i = 0; i < 20; i++) { const start = performance.now(); await readState(); samples.push(performance.now() - start); } samples.sort((a, b) => a - b); console.log(JSON.stringify({ medianMs: samples[10], minMs: samples[0], maxMs: samples[19] }));'
```
