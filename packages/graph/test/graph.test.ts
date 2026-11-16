import { expect, test } from "bun:test";
import { edgeId, emptyGraph, Graph, makeEdge, nextNodeId, varOf } from "../src";

test("edge ids are derived and routes are part of them", () => {
  expect(edgeId({ kind: "link", from: "n1", to: "n2", props: {} })).toBe("link:n1->n2");
  expect(makeEdge({ kind: "route", from: "n1", to: "n2", props: { route: "GET /a" } }).id).toBe(
    "route:n1->n2:GET /a",
  );
});

test("variable names default to the component name in camelCase", () => {
  expect(varOf({ name: "CreateOrder" })).toBe("createOrder");
  expect(varOf({ name: "CreateOrder", varName: "co" })).toBe("co");
});

test("node ids skip ones already taken", () => {
  const g = emptyGraph();
  g.nodes.push({
    id: "n2",
    kind: "aws.Bucket",
    name: "A",
    props: {},
    position: { x: 0, y: 0 },
    managed: true,
  });
  expect(nextNodeId(g)).toBe("n3");
});

test("the schema rejects an unknown edge kind", () => {
  const bad = {
    ...emptyGraph(),
    edges: [{ id: "x", from: "a", to: "b", kind: "teleport", props: {} }],
  };
  expect(Graph.safeParse(bad).success).toBe(false);
});
