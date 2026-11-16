import { components, connectionRule } from "@ezzo-low/catalog";
import { type Edge, edgeId, type Graph, nextNodeId, PASCAL_CASE, ROUTE } from "@ezzo-low/graph";
import { templateFor } from "@ezzo-low/templates";
import { z } from "zod";

/**
 * What the model is allowed to do to the canvas. Components are referred to by name,
 * because names are what a person (and a model) sees; ids stay internal.
 */
export const Op = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("addNode"),
    kind: z.string().describe('Catalog kind, e.g. "aws.Function"'),
    name: z.string().regex(PASCAL_CASE, "PascalCase, letters and digits only"),
    props: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({
    op: z.literal("connect"),
    from: z.string().describe("Name of the source component"),
    to: z.string().describe("Name of the target component"),
    route: z.string().optional().describe('Only for Api -> Function, e.g. "GET /orders/{id}"'),
  }),
  z.object({ op: z.literal("setProp"), name: z.string(), prop: z.string(), value: z.unknown() }),
  z.object({ op: z.literal("removeNode"), name: z.string() }),
  z.object({ op: z.literal("disconnect"), from: z.string(), to: z.string() }),
]);
export type Op = z.infer<typeof Op>;
export const Ops = z.array(Op);

/** JSON Schema for the tool call. Written by hand so every provider gets the same plain shape. */
export const opsJsonSchema = {
  type: "object",
  required: ["operations"],
  properties: {
    operations: {
      type: "array",
      items: {
        type: "object",
        required: ["op"],
        properties: {
          op: {
            type: "string",
            enum: ["addNode", "connect", "setProp", "removeNode", "disconnect"],
          },
          kind: { type: "string", description: 'addNode: catalog kind, e.g. "aws.Function"' },
          name: {
            type: "string",
            description: "addNode/setProp/removeNode: component name, PascalCase",
          },
          props: { type: "object", description: "addNode: literal props only" },
          from: { type: "string", description: "connect/disconnect: source component name" },
          to: { type: "string", description: "connect/disconnect: target component name" },
          route: {
            type: "string",
            description: 'connect, Api -> Function only: e.g. "POST /orders"',
          },
          prop: { type: "string", description: "setProp: property name" },
          value: { description: "setProp: literal value; null removes the property" },
        },
      },
    },
  },
} as const;

export type Applied = { graph: Graph; errors: string[]; applied: number };

/** Applies one operation in place. Returns what was wrong with it, or undefined if it applied. */
function applyOne(graph: Graph, op: Op): string | undefined {
  const byName = (name: string) => graph.nodes.find((n) => n.name === name);
  if (op.op === "addNode") {
    const entry = components.get(op.kind);
    if (!entry) return `unknown kind "${op.kind}"`;
    if (byName(op.name)) return `a component named "${op.name}" already exists`;
    const bad = Object.keys(op.props).filter((k) => !entry.props.some((p) => p.name === k));
    if (bad.length) return `${op.kind} has no prop ${bad.map((b) => `"${b}"`).join(", ")}`;
    if ("link" in op.props || "transform" in op.props)
      return 'use "connect" for links; "transform" is not allowed';
    // A frontend needs a folder (and, for a static site, a build command); fill those in
    // from its starter template so the model does not have to know them.
    const kebab = op.name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
    const defaults = templateFor(op.kind)?.nodeProps(`packages/${kebab}`) ?? {};
    graph.nodes.push({
      id: nextNodeId(graph),
      kind: op.kind,
      name: op.name,
      props: { ...defaults, ...op.props },
      position: { x: 0, y: 0 },
      managed: true,
    });
  } else if (op.op === "setProp") {
    const node = byName(op.name);
    if (!node) return `no component named "${op.name}"`;
    if (!node.managed) return `"${op.name}" is custom code and cannot be edited`;
    const entry = components.get(node.kind);
    if (
      !entry?.props.some((p) => p.name === op.prop) ||
      op.prop === "link" ||
      op.prop === "transform"
    ) {
      return `${node.kind} has no settable prop "${op.prop}"`;
    }
    if (op.value === null || op.value === undefined) delete node.props[op.prop];
    else node.props[op.prop] = op.value;
  } else if (op.op === "removeNode") {
    const node = byName(op.name);
    if (!node) return `no component named "${op.name}"`;
    if (!node.managed) return `"${op.name}" is custom code and cannot be removed`;
    graph.nodes = graph.nodes.filter((n) => n.id !== node.id);
    graph.edges = graph.edges.filter((e) => e.from !== node.id && e.to !== node.id);
  } else if (op.op === "connect") {
    const from = byName(op.from);
    const to = byName(op.to);
    if (!from) return `no component named "${op.from}"`;
    if (!to) return `no component named "${op.to}"`;
    if (!from.managed) return `"${op.from}" is custom code`;
    const syntax = connectionRule(from, to);
    if (!syntax) {
      const hint = connectionRule(to, from) ? ` Did you mean ${op.to} -> ${op.from}?` : "";
      return `${from.kind} cannot connect to ${to.kind}.${hint}`;
    }
    let props: Record<string, unknown> = {};
    if (syntax.kind === "route") {
      if (!op.route || !ROUTE.test(op.route))
        return `an Api -> Function connection needs a route like "GET /orders"`;
      props = { route: op.route };
    }
    const edge: Omit<Edge, "id"> = { kind: syntax.kind, from: from.id, to: to.id, props };
    const id = edgeId(edge);
    if (graph.edges.some((e) => e.id === id)) return "already connected";
    // These are written as a single value in code, so a new connection replaces the old one.
    if (syntax.syntax === "inline-arn" || syntax.syntax === "inline-env") {
      graph.edges = graph.edges.filter((e) => !(e.kind === syntax.kind && e.from === from.id));
    }
    graph.edges.push({ id, ...edge });
  } else {
    const from = byName(op.from);
    const to = byName(op.to);
    const before = graph.edges.length;
    graph.edges = graph.edges.filter((e) => !(e.from === from?.id && e.to === to?.id));
    if (graph.edges.length === before) return `"${op.from}" is not connected to "${op.to}"`;
  }
  return undefined;
}

/**
 * Applies operations one by one. A bad operation is skipped and reported, so the user
 * (and the model, on a retry) sees exactly what was wrong; the rest still apply.
 */
export function applyOps(start: Graph, ops: unknown): Applied {
  const errors: string[] = [];
  const graph: Graph = structuredClone(start);
  let applied = 0;
  if (!Array.isArray(ops)) return { graph, errors: ["operations must be an array"], applied };

  for (const [i, raw] of ops.entries()) {
    const at = `#${i + 1}`;
    const parsed = Op.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((x) => `${x.path.join(".") || "op"}: ${x.message}`);
      errors.push(`${at}: ${issues.join("; ")}`);
      continue;
    }
    const problem = applyOne(graph, parsed.data);
    if (problem) errors.push(`${at} ${parsed.data.op}: ${problem}`);
    else applied++;
  }

  return { graph, errors, applied };
}

/** Simple left-to-right layout by dependency depth, so AI-made graphs are readable at once. */
export function layout(g: Graph): Graph {
  const out = structuredClone(g);
  const depth = new Map<string, number>();
  const visit = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const incoming = out.edges.filter((e) => e.to === id).map((e) => visit(e.from, seen) + 1);
    const d = Math.max(0, ...incoming);
    depth.set(id, d);
    return d;
  };
  for (const n of out.nodes) visit(n.id, new Set());
  const rows = new Map<number, number>();
  for (const n of out.nodes) {
    const d = depth.get(n.id) ?? 0;
    const row = rows.get(d) ?? 0;
    rows.set(d, row + 1);
    n.position = { x: d * 260, y: row * 120 };
  }
  return out;
}

/**
 * Positions for components that an edit added, leaving everything already on the canvas where
 * the user put it. A new component goes beside something it is connected to, in the first free slot.
 */
export function placeNew(before: Graph, after: Graph): Graph {
  if (before.nodes.length === 0) return layout(after);
  const out = structuredClone(after);
  const placed = new Map(before.nodes.map((n) => [n.id, n.position]));
  const free = (x: number, y: number) =>
    ![...placed.values()].some((p) => Math.abs(p.x - x) < 200 && Math.abs(p.y - y) < 100);
  const pending = out.nodes.filter((n) => !placed.has(n.id));
  // Several passes, so a chain of new components is laid out from the existing ones outwards.
  // The last pass places whatever is connected to nothing.
  for (let pass = 0; pass <= pending.length; pass++) {
    const last = pass === pending.length;
    for (const n of pending) {
      if (placed.has(n.id)) continue;
      const incoming = out.edges.find((e) => e.to === n.id && placed.has(e.from));
      const outgoing = out.edges.find((e) => e.from === n.id && placed.has(e.to));
      if (!incoming && !outgoing && !last) continue;
      const anchor = placed.get(incoming?.from ?? outgoing?.to ?? "");
      const maxX = Math.max(...[...placed.values()].map((p) => p.x));
      const x = anchor ? anchor.x + (incoming ? 260 : -260) : maxX + 260;
      let y = anchor?.y ?? 0;
      while (!free(x, y)) y += 120;
      n.position = { x, y };
      placed.set(n.id, n.position);
    }
  }
  return out;
}
