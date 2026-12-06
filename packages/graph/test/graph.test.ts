import { describe, expect, test } from "bun:test";
import {
  cloudsOf,
  edgeId,
  emptyGraph,
  Graph,
  makeEdge,
  nextNodeId,
  nodeCloud,
  varOf,
} from "../src";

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

describe("the clouds a stack declares", () => {
  const base = { version: 1, nodes: [], edges: [] };

  test("a graph saved before hybrid stacks existed still parses, with no clouds declared", () => {
    const parsed = Graph.parse({ ...base, app: { name: "old", region: "eu-west-1", home: "aws" } });
    expect(parsed.app.clouds).toBeUndefined();
  });

  test("a stack's enabled clouds are kept, and empty or unknown lists are refused", () => {
    const parsed = Graph.parse({
      ...base,
      app: { name: "h", region: "r", home: "aws", clouds: ["aws", "cloudflare"] },
    });
    expect(parsed.app.clouds).toEqual(["aws", "cloudflare"]);
    expect(() =>
      Graph.parse({ ...base, app: { name: "h", region: "r", home: "aws", clouds: [] } }),
    ).toThrow();
    expect(() =>
      Graph.parse({ ...base, app: { name: "h", region: "r", home: "aws", clouds: ["azure"] } }),
    ).toThrow();
  });

  test("cloudsOf defaults to both clouds and always includes clouds with components on the canvas", () => {
    expect(nodeCloud("aws.Function")).toBe("aws");
    expect(nodeCloud("pulumi:aws.s3.BucketV2")).toBe("aws");
    expect(nodeCloud("cloudflare.Worker")).toBe("cloudflare");
    expect(nodeCloud("pulumi:cloudflare.Record")).toBe("cloudflare");
    expect(nodeCloud("pulumi:vercel.Project")).toBeUndefined();
    expect(nodeCloud("custom")).toBeUndefined();

    expect(cloudsOf(emptyGraph("x"))).toEqual(["aws", "cloudflare"]);
    expect(
      cloudsOf({
        app: { name: "x", region: "eu-west-1", home: "aws", clouds: ["aws"] },
        nodes: [],
      }),
    ).toEqual(["aws"]);
    expect(
      cloudsOf({
        app: { name: "x", region: "eu-west-1", home: "cloudflare", clouds: ["cloudflare"] },
        nodes: [
          {
            id: "n1",
            kind: "aws.Bucket",
            name: "Files",
            props: {},
            position: { x: 0, y: 0 },
            managed: true,
          },
        ],
      }),
    ).toEqual(["aws", "cloudflare"]);
  });

  test("hybrid is not a place to keep state", () => {
    expect(() =>
      Graph.parse({ ...base, app: { name: "h", region: "r", home: "hybrid" } }),
    ).toThrow();
  });
});
