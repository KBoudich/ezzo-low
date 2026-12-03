import { describe, expect, test } from "bun:test";
import { components, edgeProps, rulesFor } from "@ezzo-low/catalog";
import { type Graph, makeEdge, type Node, normalize } from "@ezzo-low/graph";
import { emitFile, parse } from "../src";

/**
 * Every connection the canvas can draw, written as code and read back. A rule added to the catalog without the code
 * writer and reader understanding it fails here, instead of showing up as a connection that vanishes after a reload.
 */

const node = (
  id: string,
  kind: string,
  name: string,
  props: Record<string, unknown> = {},
): Node => ({
  id,
  kind,
  name,
  props,
  position: { x: 0, y: 0 },
  managed: true,
});

const SAMPLE_PROPS: Record<string, Record<string, unknown>> = {
  "aws.Function": { handler: "packages/functions/src/x.handler" },
  "cloudflare.Worker": { handler: "src/x.ts" },
  "aws.Dynamo": { fields: { id: "string" }, primaryIndex: { hashKey: "id" } },
};

const sampleRoute = (from: string) =>
  from === "aws.Router" ? "/x/*" : from === "aws.ApiGatewayWebSocket" ? "$connect" : "GET /x";

const cases: { name: string; graph: Graph }[] = [];
for (const kind of components.keys()) {
  for (const rule of rulesFor(kind)) {
    // Frontends take their URL from an environment object the template owns; those have their own tests.
    if (rule.syntax === "inline-env") continue;
    const target = rule.to === "*" ? "aws.Bucket" : rule.to[0]!;
    if (!components.has(target)) continue;
    const from = node("n1", kind, "From", SAMPLE_PROPS[kind]);
    const to = node("n2", target, "Target", SAMPLE_PROPS[target]);
    const route = rule.kind === "route" ? sampleRoute(kind) : undefined;
    const props = edgeProps(rule, route);
    const label = `${kind} -[${rule.kind}${rule.syntax === "call" ? ` ${rule.method}` : rule.syntax === "inline-ref" ? ` ${rule.prop}` : ""}]-> ${target}`;
    cases.push({
      name: label,
      graph: {
        version: 1,
        app: {
          name: "t",
          region: "eu-west-1",
          home: kind.startsWith("cloudflare.") ? "cloudflare" : "aws",
        },
        nodes: [from, to],
        edges: [makeEdge({ kind: rule.kind, from: "n1", to: "n2", props })],
      },
    });
  }
}

describe("every connection rule round-trips through code", () => {
  test("there are rules to check", () => expect(cases.length).toBeGreaterThan(30));

  for (const { name, graph } of cases)
    test(name, () => {
      const code = emitFile(graph);
      const back = parse(code, graph).graph;
      expect(normalize(back).edges.map((e) => e.id)).toEqual(
        normalize(graph).edges.map((e) => e.id),
      );
      expect(emitFile(back)).toBe(code);
    });
});
