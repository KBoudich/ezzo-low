import {
  checkProposedInclude,
  components,
  connectionHint,
  connectionRule,
  DEFAULT_LINK_OUTPUTS,
  edgeProps,
  isPulumiKind,
  isSingle,
  pulumiProviderOf,
  ruleOwns,
  rulesFor,
} from "@ezzo-low/catalog";
import {
  customCodeUsing,
  type Edge,
  edgeId,
  type Graph,
  nextNodeId,
  PASCAL_CASE,
  routeAllowed,
  varOf,
} from "@ezzo-low/graph";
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
    route: z
      .string()
      .optional()
      .describe(
        'Only for Api -> Function: "GET /orders/{id}" for an HTTP API, a route key like "$connect" or "sendMessage" for a WebSocket API',
      ),
    auth: z
      .enum(["jwt", "iam"])
      .optional()
      .describe(
        'Only for Api -> Function: who may call the route. "jwt" = signed-in users (HTTP API; needs an aws.Auth in the stack). "iam" = another AWS service (WebSocket "$connect", or service-to-service). Every route of a user-facing API needs one.',
      ),
  }),
  z.object({ op: z.literal("setProp"), name: z.string(), prop: z.string(), value: z.unknown() }),
  z.object({ op: z.literal("removeNode"), name: z.string() }),
  z.object({ op: z.literal("disconnect"), from: z.string(), to: z.string() }),
  z.object({
    op: z.literal("setInclude"),
    name: z.string().describe("Name of an AWS Pulumi resource a function is already linked to"),
    include: z
      .string()
      .describe(
        'The permissions the linked function gets: [sst.aws.permission({ actions: ["s3:GetObject"], resources: [<var>.arn] })], exact actions, no wildcards',
      ),
  }),
]);
export type Op = z.infer<typeof Op>;
export const Ops = z.array(Op);

/**
 * JSON Schema for the tool call. Written by hand so every provider gets the same plain shape. The `anyOf` lists
 * what each operation requires: some providers fill in only required properties (OpenRouter's Wafer, for
 * DeepSeek, on 2026-12-13), and with `op` alone required they sent operations with nothing else in them.
 */
export const opsJsonSchema = {
  type: "object",
  required: ["operations"],
  properties: {
    operations: {
      type: "array",
      items: {
        type: "object",
        required: ["op"],
        anyOf: (
          [
            ["addNode", "kind", "name"],
            ["connect", "from", "to"],
            ["setProp", "name", "prop", "value"],
            ["removeNode", "name"],
            ["disconnect", "from", "to"],
            ["setInclude", "name", "include"],
          ] as const
        ).map(([op, ...fields]) => ({
          properties: { op: { const: op } },
          required: ["op", ...fields],
        })),
        properties: {
          op: {
            type: "string",
            enum: ["addNode", "connect", "setProp", "removeNode", "disconnect", "setInclude"],
          },
          kind: { type: "string", description: 'addNode: catalog kind, e.g. "aws.Function"' },
          name: {
            type: "string",
            description: "addNode/setProp/removeNode: component name, PascalCase",
          },
          props: { type: "object", description: "addNode: literal props only" },
          from: { type: "string", description: "connect/disconnect: source component name" },
          to: { type: "string", description: "connect/disconnect: target component name" },
          auth: {
            type: "string",
            enum: ["jwt", "iam"],
            description:
              'connect, Api -> Function only: "jwt" = signed-in users (HTTP API, needs an aws.Auth), "iam" = another AWS service',
          },
          route: {
            type: "string",
            description: 'connect, Api -> Function only: e.g. "POST /orders"',
          },
          prop: { type: "string", description: "setProp: property name" },
          include: {
            type: "string",
            description:
              'setInclude: [sst.aws.permission({ actions: ["s3:GetObject"], resources: [<resource variable>.arn] })]. Exact actions, only the resource\'s own ARN, no wildcards. Only for an AWS Pulumi resource a function is already linked to. The person reviews it.',
          },
          value: { description: "setProp: literal value; null removes the property" },
        },
      },
    },
  },
} as const;

export type Applied = {
  graph: Graph;
  /** Operations that were refused, each with the reason. */
  errors: string[];
  applied: number;
  /** Components this change left unfinished: a required prop or connection is missing. */
  incomplete: string[];
};

/** Props that are set by connecting to another component, not by value. */
const refProps = (kind: string) =>
  rulesFor(kind).flatMap((r) => (r.syntax === "inline-ref" ? [r.prop] : []));

/** What a component still needs: required props with no value and no connection. */
export function missingFor(graph: Graph): string[] {
  const out: string[] = [];
  for (const n of graph.nodes) {
    if (!n.managed) continue;
    const entry = components.get(n.kind);
    for (const p of entry?.props ?? []) {
      if (p.optional || p.deprecated || p.control === "link" || p.control === "code-only") continue;
      if (p.name in n.props) continue;
      const fromEdge = graph.edges.some(
        (e) => e.from === n.id && e.kind === "ref" && e.props.prop === p.name,
      );
      if (fromEdge) continue;
      const rule = rulesFor(n.kind).find((r) => r.syntax === "inline-ref" && r.prop === p.name);
      const target = rule && rule.syntax === "inline-ref" ? rule.to[0] : undefined;
      out.push(
        target
          ? `${n.name} (${n.kind}) needs ${p.name}: connect it to a ${target}`
          : `${n.name} (${n.kind}) needs the prop "${p.name}"`,
      );
    }
  }
  return out;
}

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
    const refs = Object.keys(op.props).filter((k) => refProps(op.kind).includes(k));
    if (refs.length)
      return `"${op.name}" (${op.kind}): ${refs.join(", ")} must be set with "connect", not as a prop. Leave ${refs.map((r) => `"${r}"`).join(", ")} out of its props and add a connection from "${op.name}" to the component it refers to.`;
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
    if (refProps(node.kind).includes(op.prop)) {
      return `${op.prop} must be set with "connect", not as a prop`;
    }
    if (op.value === null || op.value === undefined) delete node.props[op.prop];
    else node.props[op.prop] = op.value;
  } else if (op.op === "removeNode") {
    const node = byName(op.name);
    if (!node) return `no component named "${op.name}"`;
    if (!node.managed) return `"${op.name}" is custom code and cannot be removed`;
    if (isPulumiKind(node.kind))
      return `"${op.name}" is a Pulumi resource, which the person removes themselves: it holds arguments and a link that are theirs.`;
    const used = customCodeUsing(graph, node);
    if (used.length)
      return `"${op.name}" is used by custom code (${used[0]!.name}: ${used[0]!.line}), so it cannot be removed here. The person must change that code first.`;
    graph.nodes = graph.nodes.filter((n) => n.id !== node.id);
    graph.edges = graph.edges.filter((e) => e.from !== node.id && e.to !== node.id);
  } else if (op.op === "setInclude") {
    const node = byName(op.name);
    if (!node) return `no component named "${op.name}"`;
    const linked =
      isPulumiKind(node.kind) &&
      pulumiProviderOf(node.kind) === "aws" &&
      graph.edges.some(
        (e) =>
          e.kind === "link" &&
          e.to === node.id &&
          graph.nodes.find((x) => x.id === e.from)?.managed,
      );
    if (!linked)
      return `"${op.name}" is not an AWS Pulumi resource that a function is linked to, so there are no permissions to write`;
    // Code that goes into the infra file: accepted only in the one shape, and written as rebuilt from it.
    const checked = checkProposedInclude(op.include, varOf(node));
    if (!checked.ok) return checked.reason;
    node.link = {
      outputs: node.link?.outputs ?? [...DEFAULT_LINK_OUTPUTS],
      include: checked.include,
    };
  } else if (op.op === "connect") {
    const from = byName(op.from);
    const to = byName(op.to);
    if (!from) return `no component named "${op.from}"`;
    if (!to) return `no component named "${op.to}"`;
    if (!from.managed) return `"${op.from}" is custom code`;
    // Linking a Pulumi resource writes an sst.Linkable and decides what a function may read of it: the person's call.
    if (isPulumiKind(from.kind) || isPulumiKind(to.kind))
      return `"${isPulumiKind(to.kind) ? op.to : op.from}" is a Pulumi resource. The person links it themselves on the canvas, so it cannot be connected here.`;
    const syntax = connectionRule(from, to);
    if (!syntax) return connectionHint(from, to);
    if (syntax.kind === "route") {
      // An API's route is "GET /orders"; a Router's route is a path pattern such as "/api/*" or "/".
      const router = from.kind === "aws.Router";
      if (!op.route || !routeAllowed(from.kind, op.route))
        return router
          ? `a Router -> target connection needs a path like "/api/*" (or "/" for the default)`
          : from.kind === "aws.ApiGatewayWebSocket"
            ? `a WebSocket API -> Function connection needs a route key: "$connect", "$disconnect", "$default" or an action name such as "sendMessage"`
            : `an Api -> Function connection needs a route like "GET /orders"`;
    }
    const props: Record<string, unknown> = { ...edgeProps(syntax, op.route) };
    if (op.auth) {
      if (syntax.kind !== "route" || from.kind === "aws.Router")
        return `"auth" is only for an API -> Function route`;
      if (op.auth === "jwt" && from.kind !== "aws.ApiGatewayV2")
        return `"jwt" works on an HTTP API (aws.ApiGatewayV2); use "iam" for ${from.kind}`;
      if (op.auth === "jwt" && !graph.nodes.some((n) => n.kind === "aws.Auth" && n.managed))
        return `"jwt" needs an aws.Auth in the stack: add one first`;
      props.auth = op.auth;
    }
    const edge: Omit<Edge, "id"> = { kind: syntax.kind, from: from.id, to: to.id, props };
    const id = edgeId(edge);
    if (graph.edges.some((e) => e.id === id)) return "already connected";
    // These are written as a single value in code, so a new connection replaces the old one.
    if (isSingle(syntax)) {
      graph.edges = graph.edges.filter(
        (e) =>
          !(
            e.from === from.id &&
            ruleOwns(
              syntax,
              from.kind,
              e,
              graph.nodes.find((n) => n.id === e.to),
            ) &&
            e.props.prop === props.prop
          ),
      );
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
/**
 * A site that signs people in sends `Authorization` to its API, and browsers do not let a CORS wildcard cover
 * that header. So an API called by such a site gets explicit CORS, unless the person already set its `cors`.
 */
export function withSignInCors(g: Graph): Graph {
  const kindOf = (id: string) => g.nodes.find((n) => n.id === id)?.kind;
  const signingIn = new Set(
    g.edges.filter((e) => e.kind === "url" && kindOf(e.to) === "aws.Auth").map((e) => e.from),
  );
  const apis = new Set(
    g.edges
      .filter(
        (e) => e.kind === "url" && signingIn.has(e.from) && kindOf(e.to) === "aws.ApiGatewayV2",
      )
      .map((e) => e.to),
  );
  if (apis.size === 0) return g;
  let changed = false;
  const nodes = g.nodes.map((n) => {
    if (!apis.has(n.id) || n.props.cors !== undefined) return n;
    changed = true;
    return {
      ...n,
      props: {
        ...n.props,
        cors: {
          allowHeaders: ["authorization", "content-type"],
          allowMethods: ["*"],
          allowOrigins: ["*"],
        },
      },
    };
  });
  return changed ? { ...g, nodes } : g;
}

export function applyOps(start: Graph, ops: unknown): Applied {
  const errors: string[] = [];
  const graph: Graph = structuredClone(start);
  let applied = 0;
  if (!Array.isArray(ops)) {
    return { graph, errors: ["operations must be an array"], applied, incomplete: [] };
  }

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

  // Only what this change left unfinished: components that were already incomplete are not its fault.
  const before = new Set(missingFor(start));
  const incomplete = missingFor(graph).filter((m) => !before.has(m));
  return { graph: withSignInCors(graph), errors, applied, incomplete };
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
