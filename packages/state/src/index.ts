import type { Graph } from "@ezzo-low/graph";
import { z } from "zod";
import pulumiTypes from "./pulumi-types.json" with { type: "json" };

const ResourceSchema = z.object({
  urn: z.string(),
  type: z.string(),
  parent: z.string().optional(),
  dependencies: z.array(z.string()).optional(),
  outputs: z.record(z.unknown()).optional(),
});
const SnapshotSchema = z.object({
  stack: z.string().min(1),
  latest: z.object({
    resources: z.array(ResourceSchema).optional(),
    metadata: z.unknown().optional(),
  }),
});
const ChangeSchema = z.object({ resource: z.string(), action: z.string() });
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
  updates: z
    .array(
      z.object({
        id: z.string(),
        kind: z.enum(["deploy", "refresh", "remove", "import"]),
        startedAt: z.string(),
        endedAt: z.string(),
        result: z.enum(["succeeded", "failed"]),
        changes: z.array(ChangeSchema),
      }),
    )
    .optional()
    .default([]),
});
export type State = z.infer<typeof StateSchema>;
export type StateResource = State["resources"][number];
export type StateChange = z.infer<typeof ChangeSchema>;

export function parseSnapshot(text: string): State {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Invalid SST state JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = SnapshotSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Unexpected SST state shape: ${parsed.error.message}`);
  const snapshotResources = parsed.data.latest.resources ?? [];
  if (snapshotResources.length === 0) throw new Error("SST stack is empty or has been removed");
  const resources = snapshotResources.map((resource) => ({
    urn: resource.urn,
    type: resource.type,
    name: resource.urn.slice(resource.urn.lastIndexOf("::") + 2),
    ...(resource.parent ? { parent: resource.parent } : {}),
    dependsOn: resource.dependencies ?? [],
    outputs: resource.outputs ?? {},
  }));
  const stack = resources.find((resource) => resource.type === "pulumi:pulumi:Stack");
  return StateSchema.parse({ resources, outputs: stack?.outputs ?? {}, updates: [] });
}

export function parseOutputs(text: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Invalid SST outputs JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = z.record(z.unknown()).safeParse(raw);
  if (!parsed.success) throw new Error(`Unexpected SST outputs shape: ${parsed.error.message}`);
  return parsed.data;
}

const EventSchema = z
  .object({
    timestamp: z.number(),
    resourcePreEvent: z
      .object({ metadata: z.object({ op: z.string(), urn: z.string() }).passthrough() })
      .optional(),
    resOutputsEvent: z
      .object({ metadata: z.object({ op: z.string(), urn: z.string() }).passthrough() })
      .optional(),
    resOpFailedEvent: z
      .object({ metadata: z.object({ op: z.string(), urn: z.string() }).passthrough() })
      .optional(),
    diagnosticEvent: z
      .object({ prefix: z.string(), severity: z.string(), message: z.string() })
      .optional(),
    summaryEvent: z
      .object({ durationSeconds: z.number(), maybeCorrupt: z.boolean() })
      .passthrough()
      .optional(),
  })
  .passthrough();

/** Parses one real Pulumi NDJSON event stream; malformed or unknown formats return undefined. */
export function parseEventLog(
  text: string,
  id: string,
  kind: "deploy" | "refresh" | "remove" | "import",
) {
  const events = text
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const event = EventSchema.safeParse(JSON.parse(line));
        return event.success ? [event.data] : [];
      } catch {
        return [];
      }
    });
  if (!events.length) return undefined;
  const changes = new Map<string, { resource: string; action: string }>();
  for (const event of events) {
    const resourceEvent = event.resourcePreEvent ?? event.resOutputsEvent ?? event.resOpFailedEvent;
    const action = resourceEvent?.metadata.op;
    const urn = resourceEvent?.metadata.urn;
    if (!action || !urn || action === "same" || action === "read") continue;
    changes.set(`${urn}:${action}`, { resource: urn.slice(urn.lastIndexOf("::") + 2), action });
  }
  const timestamps = events.map((event) => event.timestamp).filter(Number.isFinite);
  if (!timestamps.length) return undefined;
  const failed = events.some(
    (event) => event.resOpFailedEvent || event.diagnosticEvent?.severity === "error",
  );
  if (!failed && !events.some((event) => event.summaryEvent)) return undefined;
  return {
    id,
    kind,
    startedAt: new Date(Math.min(...timestamps) * 1000).toISOString(),
    endedAt: new Date(Math.max(...timestamps) * 1000).toISOString(),
    result: failed ? ("failed" as const) : ("succeeded" as const),
    changes: [...changes.values()],
  };
}

export const DriftSchema = z.object({
  missingFromState: z.array(z.object({ name: z.string(), type: z.string() })),
  unexpectedInState: z.array(z.object({ name: z.string(), type: z.string() })),
});
export type Drift = z.infer<typeof DriftSchema>;

/** Looks up only types extracted from SST component declarations. */
export function pulumiTypeForKind(kind: string): string | undefined {
  return pulumiTypes[kind as keyof typeof pulumiTypes] ?? undefined;
}

/** Compares catalog component identity. Props are deliberately outside this identity check. */
export function driftAgainst(graph: Graph, state: State): Drift {
  const expected = new Map<string, { name: string; type: string }>(
    graph.nodes.flatMap((node) => {
      const type = pulumiTypeForKind(node.kind);
      return type ? [[`${type}::${node.name}`, { name: node.name, type }]] : [];
    }),
  );
  const actual = new Map<string, { name: string; type: string }>(
    state.resources
      .filter((r) => r.type.startsWith("sst:") && !r.type.endsWith(":LinkRef"))
      .map((r) => [`${r.type}::${r.name}`, { name: r.name, type: r.type }]),
  );
  return DriftSchema.parse({
    missingFromState: [...expected].filter(([key]) => !actual.has(key)).map(([, value]) => value),
    unexpectedInState: [...actual].filter(([key]) => !expected.has(key)).map(([, value]) => value),
  });
}
