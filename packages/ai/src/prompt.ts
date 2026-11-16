import { components, rulesFor } from "@ezzo-low/catalog";
import type { Graph } from "@ezzo-low/graph";

/** The components offered to the model. A short list keeps weaker models on track. */
export const OFFERED = [
  "aws.ApiGatewayV2",
  "aws.Function",
  "aws.Bucket",
  "aws.Dynamo",
  "aws.Queue",
  "aws.Cron",
  "aws.Astro",
  "aws.StaticSite",
];

function describeKind(kind: string): string {
  const e = components.get(kind)!;
  const props = e.props
    .filter(
      (p) => !p.deprecated && !p.name.startsWith("_") && !["code-only", "link"].includes(p.control),
    )
    .filter(
      (p) => p.control !== "complex" || !p.optional || ["fields", "primaryIndex"].includes(p.name),
    )
    .map(
      (p) =>
        `${p.name}${p.optional ? "?" : ""}: ${p.options ? p.options.map((o) => `"${o}"`).join(" | ") : p.control === "complex" ? p.type.slice(0, 80) : p.control}`,
    )
    .join(", ");
  const edges = rulesFor(kind)
    .map((s) => `${s.kind} -> ${s.to === "*" ? "any linkable component" : s.to.join(" or ")}`)
    .join("; ");
  return `- ${kind}: ${e.description?.split(". ")[0] ?? ""}\n  props: ${props || "none"}\n  can connect to: ${edges || "nothing (it is only a target)"}`;
}

export function systemPrompt(offered: string[] = OFFERED): string {
  return `You design serverless systems for the SST framework by editing a canvas.
You never write code. You call the tool apply_canvas_operations exactly once with the list of operations.

Components you can use:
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
- aws.Cron needs "schedule", e.g. "rate(1 day)" or "cron(0 3 * * ? *)".
- Sizes look like "512 MB", durations like "30 seconds".
- Props must be literal JSON values. Only use props listed above.
- Add components before connecting them. Change only what the request needs; leave the rest of the canvas alone.`;
}

export function userPrompt(graph: Graph, request: string): string {
  const name = (id: string) => graph.nodes.find((n) => n.id === id)?.name ?? id;
  const nodes = graph.nodes
    .map(
      (n) =>
        `- ${n.name} (${n.managed ? n.kind : "custom code, read-only"}) ${n.managed ? JSON.stringify(n.props) : ""}`,
    )
    .join("\n");
  const edges = graph.edges
    .map(
      (e) =>
        `- ${name(e.from)} -> ${name(e.to)} (${e.kind}${e.kind === "route" ? ` ${e.props.route}` : ""})`,
    )
    .join("\n");
  return `Current canvas:\n${nodes || "(empty)"}\n\nConnections:\n${edges || "(none)"}\n\nRequest: ${request}`;
}
