# SST v4.17.2 state capture

## `home: "local"` evidence and update history

The fixture app is `fixtures-app/` (`name: "ezzo-state-fixture"`, stage `fixture`). A fresh `sst.log` recorded SST 4.17.2 loading the local home, fetching data for that app and stage, and pulling the current Pulumi state into this transient worktree path:

```
packages/state/fixtures-app/.sst/pulumi/<update-id>/.pulumi/stacks/ezzo-state-fixture/fixture.json
```

During deploy, the same diagnostic log recorded `putting update`, `pushing partial state`, `pushing eventlog`, and `pushing snapshot`. It gave the transient local operation directory but no filesystem path for the durable local-home data store or update records. I did not inspect other paths outside the worktree: the brief permitted opening only paths that this app's `sst.log` explicitly named, and it named no durable local-home files. Therefore the exact persistent local-home file layout and serialization remain unverified.

The Pulumi command's event log is machine-readable newline-delimited JSON: `sst.log` showed Pulumi launched with `--event-log` at `.sst/pulumi/<update-id>/eventlog.json`. The update directory was transient, so `scripts/capture.ts` reads the exact logged event path while the command is running and preserves it as `test/fixtures/<operation>--<update-id>.ndjson`. The records have sequence numbers, epoch timestamps (one-second precision), and event objects such as `resourcePreEvent`, `resOutputsEvent`, `resOpFailedEvent`, and `summaryEvent`. These files provide real update identity (from the logged SST update ID), timing, explicit failure evidence, and resource operations. A summary event without a failure event is treated as succeeded. No separate durable update record path was exposed by `sst.log`.

`sst state export --stage fixture` is a separate, machine-readable JSON snapshot. The captured exports have `stack`, `latest.manifest`, `latest.secrets_providers`, `latest.resources`, and `latest.metadata`; `latest.metadata` was `{}` and contained no update records. After removal SST still printed the stack envelope, but `latest.resources` was absent. The Node fixture reader combines the real event-log files with the export. The browser API can parse an event log with `parseEventLog(text, id, kind)` when the runner sends that file separately; a snapshot by itself has no update history.

SST also prints a human-readable Pulumi operation log. It is useful fallback evidence but is not used to invent update IDs or timestamps. `parsePulumiLog` makes a best-effort extraction of resource/action lines and safely returns an empty list for an unrecognised format. The product runner must stream or retain Pulumi's machine-readable event log if it needs the same update detail as these fixtures.

## Fixtures, secrets, and AWS home

- `test/fixtures/state-snapshot.json`: successful real `sst state export`, with `sourcePosition` and `stackTrace` removed because they contained local source paths.
- `test/fixtures/outputs.json`: the stack resource's resolved outputs from that export.
- `test/fixtures/deploy-pulumi.log`, `refresh-pulumi.log`, and `changed-deploy-pulumi.log`: human-readable SST output from the successful deploy, refresh, and changed deploy.
- `test/fixtures/*--<update-id>.ndjson`: actual machine-readable Pulumi event streams copied while SST was running, with the update ID preserved from the `.sst/log/sst.log` event-log path.
- `test/fixtures/failed-deploy-pulumi.log`, `failed-deploy--<update-id>.ndjson`, and `failed-state-snapshot.json`: evidence from a real failed update. `FixtureFailingCommand` exited 23; the event stream contains `resOpFailedEvent` for its create, and the export preserves the previous successful resources without adding the failed resource.
- `test/fixtures/removed-state-export.txt`: actual output of `sst state export` after removal; it has an empty/omitted resource list and no resources.

The successful state contains no secrets. Its `latest.secrets_providers` identifies a passphrase provider and includes a salt. SST's state docs describe encrypted values and `sst state export --decrypt`; no encrypted secret value was created in this fixture. For `home: "aws"`, SST documents state backup in an S3 bucket named `sst-state-*` and passphrase storage in SSM. AWS bucket objects, event/update history layout, encryption behavior, and Console compatibility were not verified.

## Product API and mapping limits

The package root exports browser-safe `parseSnapshot(text)`, `parseOutputs(text)`, and `parseEventLog(text, id, kind)`. The parsers validate with Zod and give distinct errors for invalid JSON, unexpected shape, and (for snapshots) empty or removed stacks. It imports no `node:` modules. Node fixture access is isolated at `@ezzo-low/state/node` (`readState` and best-effort `parsePulumiLog`).

`scripts/generate-pulumi-types.ts` reads each catalog kind's SST source declaration under `packages/catalog/sst-project/.sst/platform/src/components/**` and writes `src/pulumi-types.json`. All 64 catalog kinds mapped; the internal fixture kind `sst.Linkable` is additionally extracted from the `super("sst:sst:Linkable", ...)` declaration. No catalog kind was unresolved. Drift compares only a catalog node's resolved Pulumi type and component name. The state snapshot's `inputs` are not a reliable one-to-one representation of canvas `props`, so property drift is not implemented or claimed.

## Commands and reproducibility

The disposable app uses SST 4.17.2, Pulumi Random 4.16.7, and Pulumi Command 1.0.1. The full lifecycle and fixture capture are reproducible from the monorepo root with:

```sh
bun packages/state/scripts/capture.ts --yes
```

The script refuses to run without `--yes`, asserts the fixture app name and `home: "local"`, runs deploy, refresh, changed deploy, a deliberate failed deploy, state exports, remove, and export-after-remove, and sanitizes local source paths from captured files. It restores the config afterward. It does not accept a stage or app override.

The initial state and update-history inspection also used:

```sh
cd packages/state/fixtures-app
bunx --package sst@4.17.2 sst deploy --stage fixture
cat .sst/log/sst.log
bunx --package sst@4.17.2 sst state export --stage fixture
```

Type mappings are refreshed with `bun packages/state/scripts/generate-pulumi-types.ts`. Validation commands run for this change:

```sh
bunx biome check --write packages/state
bun test packages/state
bun run check
```
