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

export const Graph = z.object({
  version: z.literal(1),
  app: z.object({
    name: z.string(),
    region: z.string(),
    home: z.enum(["aws", "cloudflare"]).default("aws"),
  }),
  nodes: z.array(Node),
  edges: z.array(Edge),
});
export type Graph = z.infer<typeof Graph>;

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
