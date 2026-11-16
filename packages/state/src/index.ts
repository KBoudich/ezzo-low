import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Graph } from "@ezzo-low/graph";
import { z } from "zod";

const PulumiResourceSchema = z.object({
  urn: z.string(),
  type: z.string(),
  parent: z.string().optional(),
  dependencies: z.array(z.string()).optional(),
  outputs: z.record(z.unknown()).optional(),
});

const PulumiSnapshotSchema = z.object({
  latest: z.object({
    resources: z.array(PulumiResourceSchema),
  }),
});

const UpdateRecordSchema = z.object({
  id: z.string(),
  kind: z.enum(["deploy", "refresh", "remove", "import"]),
  startedAt: z.string(),
  endedAt: z.string(),
  result: z.enum(["succeeded", "failed"]),
  eventLog: z.string().optional(),
});

const UpdateRecordsSchema = z.array(UpdateRecordSchema);

const ChangeSchema = z.object({
  resource: z.string(),
  action: z.string(),
});

export const StateSchema = z.object({
  resources: z.array(
    z.object({
      urn: z.string(),
      type: z.string(),
      name: z.string(),
      parent: z.string().optional(),
      dependsOn: z.array(z.string()),
      outputs: z.record(z.unknown()),
    }),
  ),
  outputs: z.record(z.unknown()),
  updates: z.array(
    z.object({
      id: z.string(),
      kind: UpdateRecordSchema.shape.kind,
      startedAt: z.string(),
      endedAt: z.string(),
      result: UpdateRecordSchema.shape.result,
      changes: z.array(ChangeSchema),
    }),
  ),
});

export type State = z.infer<typeof StateSchema>;
export type StateResource = State["resources"][number];
export type StateChange = z.infer<typeof ChangeSchema>;

const defaultFixtures = fileURLToPath(new URL("../test/fixtures/", import.meta.url));

function resourceName(urn: string): string {
  return urn.slice(urn.lastIndexOf("::") + 2);
}

function parseChanges(eventLog: string): StateChange[] {
  const changes = new Map<string, StateChange>();
  const eventPattern =
    /^\s*(?:\+\+|\+-|--|\+|-|~)\s+([^\s]+)\s+(.+?)\s+(creating|created|updating|updated|deleting|deleted|replacing|replaced|refreshing|refreshed)(?:\s|$)/;

  for (const line of eventLog.split(/\r?\n/)) {
    const match = eventPattern.exec(line);
    if (!match) continue;
    const action = match[3];
    if (!action) continue;
    const resource = `${match[1]} ${match[2]}`;
    changes.set(`${resource}:${action}`, { resource, action });
  }

  return [...changes.values()];
}

/** Reads an SST Pulumi state export plus the captured Pulumi event logs. */
export async function readState(fixturesDirectory = defaultFixtures): Promise<State> {
  const [snapshotText, updatesText] = await Promise.all([
    readFile(path.join(fixturesDirectory, "state-snapshot.json"), "utf8"),
    readFile(path.join(fixturesDirectory, "updates.json"), "utf8"),
  ]);
  const snapshot = PulumiSnapshotSchema.parse(JSON.parse(snapshotText));
  const records = UpdateRecordsSchema.parse(JSON.parse(updatesText));
  const updates = await Promise.all(
    records.map(async (record) => {
      const log = record.eventLog
        ? await readFile(path.join(fixturesDirectory, record.eventLog), "utf8")
        : "";
      return {
        id: record.id,
        kind: record.kind,
        startedAt: record.startedAt,
        endedAt: record.endedAt,
        result: record.result,
        changes: parseChanges(log),
      };
    }),
  );
  const resources = snapshot.latest.resources.map((resource) => ({
    urn: resource.urn,
    type: resource.type,
    name: resourceName(resource.urn),
    ...(resource.parent ? { parent: resource.parent } : {}),
    dependsOn: resource.dependencies ?? [],
    outputs: resource.outputs ?? {},
  }));
  const stack = resources.find((resource) => resource.type === "pulumi:pulumi:Stack");

  return StateSchema.parse({
    resources,
    outputs: stack?.outputs ?? {},
    updates,
  });
}

export const DriftSchema = z.object({
  missingFromState: z.array(z.object({ name: z.string(), type: z.string() })),
  unexpectedInState: z.array(z.object({ name: z.string(), type: z.string() })),
});

export type Drift = z.infer<typeof DriftSchema>;

function pulumiComponentType(kind: string): string {
  if (kind.startsWith("sst:")) return kind;
  return `sst:${kind.replace(".", ":")}`;
}

/** Compares canvas components with SST component resources in a Pulumi snapshot. */
export function driftAgainst(graph: Graph, state: State): Drift {
  const expected = new Map(
    graph.nodes.map((node) => [`${pulumiComponentType(node.kind)}::${node.name}`, node]),
  );
  const components = state.resources.filter(
    (resource) => resource.type.startsWith("sst:") && !resource.type.endsWith(":LinkRef"),
  );
  const actual = new Map(
    components.map((resource) => [`${resource.type}::${resource.name}`, resource]),
  );

  return DriftSchema.parse({
    missingFromState: [...expected.entries()]
      .filter(([key]) => !actual.has(key))
      .map(([, node]) => ({ name: node.name, type: pulumiComponentType(node.kind) })),
    unexpectedInState: [...actual.entries()]
      .filter(([key]) => !expected.has(key))
      .map(([, resource]) => ({ name: resource.name, type: resource.type })),
  });
}
