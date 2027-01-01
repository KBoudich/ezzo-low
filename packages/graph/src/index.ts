/**
 * The graph is the contract every part of the product shares: the canvas draws it,
 * the sync engine turns it into SST code and back, and the AI edits it through operations.
 */
import { z } from "zod";

/**
 * - link:      the source can use the target (SST resource linking)
 * - route:     an API sends a route to a function
 * - subscribe: a function consumes a queue
 * - schedule:  a cron runs a function
 * - url:       a frontend gets the target's URL as an environment variable
 * - ref:       the source is configured with the target itself, e.g. a database placed in a VPC;
 *              `props.prop` names the argument
 */
export const EdgeKind = z.enum(["link", "route", "subscribe", "schedule", "url", "ref"]);
export type EdgeKind = z.infer<typeof EdgeKind>;

/** Kind used for hand-written code the designer shows but never rewrites. */
export const CUSTOM_KIND = "custom";

export const Node = z.object({
  id: z.string(),
  /** Catalog kind, e.g. "aws.Function", or CUSTOM_KIND. */
  kind: z.string(),
  /** SST component name (first constructor argument). */
  name: z.string(),
  /** Variable name in code, only stored when it differs from the default derived from `name`. */
  varName: z.string().optional(),
  props: z.record(z.string(), z.unknown()),
  position: z.object({ x: z.number(), y: z.number() }),
  /** false = hand-written code: visible, locked, never regenerated. */
  managed: z.boolean(),
  /** Verbatim source, only for custom nodes. */
  source: z.string().optional(),
  /**
   * How a Pulumi resource is linked (`sst.Linkable`): the outputs a linked function can read as
   * `Resource.<Name>.<output>`, and the permissions it gets (`include`, written as code and kept as the person
   * wrote it). Only used when something is linked to the resource.
   */
  link: z
    .object({
      outputs: z.array(z.string()),
      include: z.string().optional(),
    })
    .optional(),
});
export type Node = z.infer<typeof Node>;

export const Edge = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  kind: EdgeKind,
  props: z.record(z.string(), z.unknown()),
});
export type Edge = z.infer<typeof Edge>;

/**
 * A shape drawn on the canvas that is not infrastructure: a labelled box that components can sit in, a note, a piece of
 * text. It never reaches the code: it lives in the graph file only (see `Graph.diagram`).
 */
export const DiagramShape = z.object({
  id: z.string(),
  type: z.enum(["group", "note", "text"]),
  /** A group's title, or a note's or text's body. */
  label: z.string(),
  position: z.object({ x: z.number(), y: z.number() }),
  size: z.object({ width: z.number().positive(), height: z.number().positive() }),
  /** A group's colour family, in the look of the AWS group shapes. */
  tone: z.enum(["neutral", "public", "private", "vpc", "cloud"]).optional(),
});
export type DiagramShape = z.infer<typeof DiagramShape>;

/**
 * What the picture carries that code cannot: free groups, notes and text, which component sits in which free group, a
 * title, and numbered steps along a request path. Code edits never touch it (`parse` hands it through unchanged), and
 * `emit` never writes it. Groups that follow from the code (a VPC around what references it) are not stored here: they
 * are drawn from the graph.
 */
export const Diagram = z.object({
  shapes: z.array(DiagramShape).default([]),
  /** Component id -> id of the free group it is drawn inside. */
  members: z.record(z.string(), z.string()).default({}),
  title: z.string().optional(),
  /** Edge id -> its number in a request flow (1, 2, 3...). */
  steps: z.record(z.string(), z.number().int().positive()).default({}),
});
export type Diagram = z.infer<typeof Diagram>;

/** Why a person accepts one specific finding. A short list, so the reader sees what was waived. */
export const WAIVER_CATEGORIES = [
  "webhook-signed",
  "health-check",
  "oauth-callback",
  "public-read",
  "other",
] as const;

/**
 * A person's decision to let one finding stand. Written only by a person, from the designer: the assistant's
 * operations and design schema have no way to create one, so a model cannot waive its own check.
 * `target` is a node id or an edge id, and `code` names the finding, so one waiver covers one thing.
 */
export const SecurityWaiver = z.object({
  target: z.string(),
  code: z.string(),
  /**
   * What the waiver was given for: the target's kind, name and (for a route) its endpoints and path, or a hand-written
   * node's code. A node that is repurposed under the same id no longer matches, so the old acceptance does not carry over.
   */
  about: z.string().optional(),
  category: z.enum(WAIVER_CATEGORIES),
  reason: z.string().trim().min(1),
});
export type SecurityWaiver = z.infer<typeof SecurityWaiver>;

export const ALL_CLOUDS = ["aws", "cloudflare"] as const;
export const Cloud = z.enum(ALL_CLOUDS);
export type Cloud = z.infer<typeof Cloud>;

/** Built-in traffic/usage scale presets for FinOps cost estimation. */
export const SCALE_PRESETS = ["idle", "mvp", "startup", "growth", "scale", "custom"] as const;
export const ScalePreset = z.enum(SCALE_PRESETS);
export type ScalePreset = z.infer<typeof ScalePreset>;

export const UsageProfile = z.object({
  monthlyRequests: z.number().nonnegative(),
  avgDurationMs: z.number().positive(),
  avgPayloadKb: z.number().nonnegative(),
  storageGb: z.number().nonnegative(),
  egressGb: z.number().nonnegative(),
  activeHoursPerDay: z.number().min(0).max(24),
  peakMultiplier: z.number().min(1).default(3),
});
export type UsageProfile = z.infer<typeof UsageProfile>;

export const NodeUsageOverride = z.object({
  monthlyRequests: z.number().nonnegative().optional(),
  avgDurationMs: z.number().positive().optional(),
  storageGb: z.number().nonnegative().optional(),
  egressGb: z.number().nonnegative().optional(),
  writeRatio: z.number().min(0).max(1).optional(),
  avgCapacity: z.number().nonnegative().optional(),
});
export type NodeUsageOverride = z.infer<typeof NodeUsageOverride>;

/**
 * FinOps assumptions and budget target kept with the stack. Canvas/designer-only: `emit` never writes it
 * and `parse` passes it through untouched (pruning overrides for deleted nodes).
 */
export const FinOpsConfig = z.object({
  preset: ScalePreset.default("startup"),
  custom: UsageProfile.optional(),
  includeFreeTier: z.boolean().default(false),
  monthlyBudgetUsd: z.number().positive().optional(),
  overrides: z.record(z.string(), NodeUsageOverride).default({}),
});
export type FinOpsConfig = z.infer<typeof FinOpsConfig>;

export const Graph = z.object({
  version: z.literal(1),
  app: z.object({
    name: z.string(),
    region: z.string(),
    home: Cloud.default("aws"),
    /**
     * Which clouds are enabled on the canvas. Both are available when absent (stacks saved before this setting existed).
     * `home` stays where SST keeps the state: SST accepts a single state provider, so "hybrid" is never a home.
     */
    clouds: z.array(Cloud).min(1).optional(),
    /** Optional template ID this stack was instantiated from (used for README/architecture docs). */
    templateId: z.string().optional(),
  }),
  nodes: z.array(Node),
  edges: z.array(Edge),
  /** Canvas-only drawing: see `Diagram`. Absent in a stack that has none. */
  diagram: Diagram.optional(),
  /** Findings a person accepted on purpose. Absent in a stack with none. */
  security: z.object({ waivers: z.array(SecurityWaiver).default([]) }).optional(),
  /** FinOps usage profile, overrides and budget target. Absent in a stack with defaults. */
  finops: FinOpsConfig.optional(),
});
export type Graph = z.infer<typeof Graph>;

/** Which cloud a component kind belongs to, if it is an AWS or Cloudflare SST/Pulumi resource. */
export function nodeCloud(kind: string): Cloud | undefined {
  const bare = kind.startsWith("pulumi:") ? kind.slice("pulumi:".length) : kind;
  if (bare.startsWith("aws.")) return "aws";
  if (bare.startsWith("cloudflare.")) return "cloudflare";
  return undefined;
}

/**
 * The clouds enabled for a stack, in fixed order (`aws`, `cloudflare`). Defaults to both when `app.clouds` is absent,
 * and always includes any cloud that already has components on the canvas.
 */
export function cloudsOf(g: Pick<Graph, "app" | "nodes">): Cloud[] {
  const active = new Set<Cloud>(g.app.clouds ?? ALL_CLOUDS);
  for (const n of g.nodes) {
    const c = nodeCloud(n.kind);
    if (c) active.add(c);
  }
  return ALL_CLOUDS.filter((c) => active.has(c));
}

export const emptyDiagram = (): Diagram => ({ shapes: [], members: {}, steps: {} });

/** The graph's diagram, or an empty one: callers need not check for absence. */
export const diagramOf = (g: Pick<Graph, "diagram">): Diagram => g.diagram ?? emptyDiagram();

/**
 * Drops what points at something that is gone: members of a deleted component or group, steps on a deleted edge, and
 * the whole section when nothing is left (so a stack that never used it stays as it was).
 */
export function pruneDiagram(g: Graph): Graph {
  if (!g.diagram) return g;
  const nodes = new Set(g.nodes.map((n) => n.id));
  const groups = new Set(g.diagram.shapes.filter((s) => s.type === "group").map((s) => s.id));
  const edges = new Set(g.edges.map((e) => e.id));
  const members = Object.fromEntries(
    Object.entries(g.diagram.members).filter(([n, grp]) => nodes.has(n) && groups.has(grp)),
  );
  const steps = Object.fromEntries(Object.entries(g.diagram.steps).filter(([e]) => edges.has(e)));
  const next = { ...g.diagram, members, steps };
  const empty =
    next.shapes.length === 0 &&
    Object.keys(members).length === 0 &&
    Object.keys(steps).length === 0 &&
    !next.title;
  if (empty) {
    const { diagram: _drop, ...rest } = g;
    return rest;
  }
  return { ...g, diagram: next };
}

/** Drops per-node FinOps overrides for nodes that no longer exist. */
export function pruneFinOps(g: Graph): Graph {
  if (!g.finops) return g;
  const nodes = new Set(g.nodes.map((n) => n.id));
  const overrides = Object.fromEntries(
    Object.entries(g.finops.overrides).filter(([id]) => nodes.has(id)),
  );
  return { ...g, finops: { ...g.finops, overrides } };
}

export function emptyGraph(name = "my-app", region = "eu-west-1"): Graph {
  return { version: 1, app: { name, region, home: "aws" }, nodes: [], edges: [] };
}

/**
 * Edge ids are derived from what the edge connects, so code that carries no id
 * (an entry in `link: [...]`) still maps to a stable edge.
 */
export function edgeId(e: Pick<Edge, "kind" | "from" | "to" | "props">): string {
  const suffix =
    e.kind === "route"
      ? `:${String(e.props.route)}`
      : e.kind === "ref"
        ? `:${String(e.props.prop)}`
        : "";
  return `${e.kind}:${e.from}->${e.to}${suffix}`;
}

export function makeEdge(e: Omit<Edge, "id">): Edge {
  return { id: edgeId(e), ...e };
}

/** The variable a component is assigned to in code. */
/**
 * Words a variable cannot be called (JavaScript's reserved words, strict mode's, and `sst`, which would hide
 * SST's own global). A component named "Function" or "Delete" is fine; its variable gets a suffix.
 */
const RESERVED = new Set(
  (
    "break case catch class const continue debugger default delete do else enum export extends false finally " +
    "for function if import in instanceof new null return super switch this throw true try typeof var void " +
    "while with yield let static implements interface package private protected public await arguments eval " +
    "sst"
  ).split(" "),
);

export function varOf(n: Pick<Node, "name" | "varName">): string {
  if (n.varName) return n.varName;
  const name = n.name.charAt(0).toLowerCase() + n.name.slice(1);
  return RESERVED.has(name) ? `${name}Resource` : name;
}

/** The next free node id of the form n1, n2, ... */
export function nextNodeId(g: Graph): string {
  const taken = new Set(g.nodes.map((n) => n.id));
  for (let i = g.nodes.length + 1; ; i++) if (!taken.has(`n${i}`)) return `n${i}`;
}

/**
 * Mints a collision-free node id (`n_<8-char-base36>`) safe for concurrent multiplayer creation
 * across peers before round-trip sync.
 */
export function collabNodeId(g?: Pick<Graph, "nodes">): string {
  const taken = g ? new Set(g.nodes.map((n) => n.id)) : null;
  const bytes = new Uint8Array(6);
  for (;;) {
    crypto.getRandomValues(bytes);
    let n = 0n;
    for (const b of bytes) n = (n << 8n) | BigInt(b);
    const id = `n_${n.toString(36).padStart(8, "0").slice(0, 8)}`;
    if (!taken?.has(id)) return id;
  }
}

/** Order-insensitive form, for comparing two graphs. */
export function normalize(g: Graph): Graph {
  return {
    ...g,
    nodes: [...g.nodes].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...g.edges].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** A project as a flat map of path -> contents. No filesystem, so it works in the browser. */
export type Files = Record<string, string>;

export const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;
export const ROUTE = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY) \/\S*$|^\$default$/;
/** A WebSocket API's route key: the three SST names ($connect, $disconnect, $default) or an action name such as "sendMessage". */
export const WEBSOCKET_ROUTE = /^(\$connect|\$disconnect|\$default|[A-Za-z][\w.-]*)$/;

/**
 * Is this a route the component can have? An HTTP API takes "GET /orders"; a Router takes a path pattern such as "/api/*"
 * or "/"; a WebSocket API takes a route key.
 */
export function routeAllowed(fromKind: string, route: string): boolean {
  if (fromKind === "aws.Router") return /^\/\S*$/.test(route);
  if (fromKind === "aws.ApiGatewayWebSocket") return WEBSOCKET_ROUTE.test(route);
  return ROUTE.test(route);
}

/** The route a new connection starts with, named after what it points at. */
export function defaultRoute(fromKind: string, targetName: string): string {
  const slug = targetName
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (fromKind === "aws.Router") return `/${slug}/*`;
  if (fromKind === "aws.ApiGatewayWebSocket") return "$default";
  return `GET /${slug}`;
}

/**
 * The custom (hand-written, locked) code that uses a component's variable, with the first line that does. An
 * identifier counts when it is not a property (`x.files`), so `files.name` matches and `bucket.files` does not.
 * Removing or renaming a component that custom code uses would leave that code pointing at nothing.
 */
export function customCodeUsing(g: Graph, node: Node): { name: string; line: string }[] {
  if (!node.managed) return [];
  const variable = varOf(node).replace(/[$]/g, "\\$");
  const use = new RegExp(`(?<![\\w$.])${variable}(?![\\w$])`);
  const found: { name: string; line: string }[] = [];
  for (const other of g.nodes) {
    if (other.managed || other.id === node.id || !other.source) continue;
    const line = other.source.split("\n").find((l) => use.test(l));
    if (line !== undefined) found.push({ name: other.name, line: line.trim().slice(0, 120) });
  }
  return found;
}

/** A component under a new name. If custom code uses its variable, the variable stays as it was. */
export function renamed(g: Graph, node: Node, name: string): Node {
  const keep = customCodeUsing(g, node).length > 0 && !node.varName;
  return { ...node, name, ...(keep ? { varName: varOf(node) } : {}) };
}
