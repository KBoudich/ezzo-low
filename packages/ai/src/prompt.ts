import { components, rulesFor } from "@ezzo-low/catalog";
import type { Graph } from "@ezzo-low/graph";

/** The components offered to the model. A short list keeps weaker models on track. */
export const OFFERED = [
  "aws.ApiGatewayV2",
  "aws.Function",
  "aws.Bucket",
  "aws.Dynamo",
  "aws.Queue",
  "aws.CronV2",
  "aws.Astro",
  "aws.StaticSite",
];

/** A wider palette: the common building blocks of a serverless backend plus databases and events. */
export const WIDE = [
  ...OFFERED,
  "aws.SnsTopic",
  "aws.Bus",
  "aws.Vpc",
  "aws.Postgres",
  "aws.Nextjs",
  "aws.Email",
  "aws.Realtime",
  "aws.Router",
  "aws.Redis",
  "aws.Auth",
];

/**
 * Optional structured props the designer is told about, because the playbook or a check relies on them: a WAF is
 * Router's waf, a sign-in server needs Auth's issuer, a Service needs an image, a Vpc's nat and bastion bill while idle.
 */
const SHOWN_OPTIONAL = [
  "fields",
  "primaryIndex",
  "waf",
  "issuer",
  "image",
  "scaling",
  "nat",
  "bastion",
  "stream",
];

export function describeKind(kind: string): string {
  const e = components.get(kind)!;
  const refs = rulesFor(kind).flatMap((r) => (r.syntax === "inline-ref" ? [r.prop] : []));
  const props = e.props
    .filter(
      (p) =>
        !p.deprecated &&
        !p.name.startsWith("_") &&
        !["code-only", "link"].includes(p.control) &&
        !refs.includes(p.name),
    )
    .filter((p) => p.control !== "complex" || !p.optional || SHOWN_OPTIONAL.includes(p.name))
    .map(
      (p) =>
        `${p.name}${p.optional ? "?" : ""}: ${p.options ? p.options.map((o) => `"${o}"`).join(" | ") : p.control === "complex" ? p.type.slice(0, 80) : p.control}`,
    )
    .join(", ");
  const edges = rulesFor(kind)
    .map((s) => {
      const target = s.to === "*" ? "any linkable component" : s.to.join(" or ");
      return s.syntax === "inline-ref"
        ? `${s.prop} (required: ${!e.props.find((p) => p.name === s.prop)?.optional}) -> ${target}`
        : `${s.kind} -> ${target}`;
    })
    .join("; ");
  return `- ${kind}: ${e.description?.split(". ")[0] ?? ""}\n  props: ${props || "none"}\n  can connect to: ${edges || "nothing (it is only a target)"}`;
}

export function systemPrompt(offered: string[] = OFFERED): string {
  return `You design serverless systems for the SST framework by editing a canvas.
You never write code. You call the tool apply_canvas_operations exactly once with the list of operations.

${canvasRules(offered)}`;
}

/** What the model must know to edit the canvas: the components and how they connect. */
export function canvasRules(offered: string[] = OFFERED): string {
  return `Components you can use:
${offered.map(describeKind).join("\n")}

Rules:
- Refer to components by name. Names are PascalCase and unique.
- A connection has a direction. Function -> resource means the function can use that resource (a "link").
  Api -> Function is a route and needs "route", e.g. "GET /orders/{id}". Queue -> Function subscribes the
  function to the queue. Cron -> Function runs the function on the schedule.
- A web frontend is aws.Astro (server-rendered pages) or aws.StaticSite (a React single-page app). Use aws.Astro unless a single-page app is asked for. Frontends need no props.
- A frontend that calls the API is Frontend -> Api. Never connect a frontend straight to a function, table, bucket or queue.
- A function that sends to a queue is Function -> Queue. The function that processes the queue is Queue -> Function.
- Every aws.Function needs a "handler" like "packages/functions/src/create-order.handler" (kebab-case file).
- aws.Dynamo needs "fields" (e.g. {"orderId": "string"}) and "primaryIndex" (e.g. {"hashKey": "orderId"}).
- aws.CronV2 needs "schedule", e.g. "rate(1 day)", "cron(0 3 * * ? *)" or "at(2027-01-01T00:00:00)".
- Sign-in is aws.Auth (OpenAuth) with "issuer" like "packages/auth/src/issuer.handler". A function that must know who is calling is Function -> Auth; its handler then checks the caller before doing anything.
- Sizes look like "512 MB", durations like "30 seconds".
- Props must be literal JSON values. Only use props listed above.
- Add components before connecting them. Change only what the request needs; leave the rest of the canvas alone.`;
}

/** An earlier request in this conversation and what it did, so "it" and "that" can be resolved. */
export type Turn = { request: string; summary: string[] };

export function userPrompt(graph: Graph, request: string, history: Turn[] = []): string {
  const name = (id: string) => graph.nodes.find((n) => n.id === id)?.name ?? id;
  const nodes = graph.nodes
    .map(
      (n) =>
        `- ${n.name} (${n.managed ? n.kind : "custom code, read-only"}) ${n.managed ? JSON.stringify(n.props) : ""}`,
    )
    .join("\n");
  const edges = graph.edges
    .map((e) => {
      const detail =
        e.kind === "route" ? ` ${e.props.route}` : e.kind === "ref" ? ` ${e.props.prop}` : "";
      return `- ${name(e.from)} -> ${name(e.to)} (${e.kind}${detail})`;
    })
    .join("\n");
  const earlier = history
    .slice(-4)
    .map((t) => `- You asked: ${t.request}\n  Done: ${t.summary.join("; ") || "nothing"}`)
    .join("\n");
  return `${earlier ? `Earlier in this conversation:\n${earlier}\n\n` : ""}Current canvas:\n${nodes || "(empty)"}\n\nConnections:\n${edges || "(none)"}\n\nRequest: ${request}`;
}
