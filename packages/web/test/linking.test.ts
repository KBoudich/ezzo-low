import { describe, expect, test } from "bun:test";
import { emptyGraph, type Graph, makeEdge } from "@ezzo-low/graph";
import { grantsEverything, needsPermissions } from "../src/linking";

const graph = (link?: { outputs: string[]; include?: string }): Graph => ({
  ...emptyGraph("x"),
  nodes: [
    {
      id: "f",
      kind: "aws.Function",
      name: "F",
      props: { handler: "a.b" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "b",
      kind: "pulumi:aws.s3.BucketV2",
      name: "B",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
      ...(link ? { link } : {}),
    },
  ],
  edges: [makeEdge({ kind: "link", from: "f", to: "b", props: {} })],
});

describe("a linked resource that still has no permissions", () => {
  test("is flagged until include is written", () => {
    expect(needsPermissions(graph(), graph().nodes[1]!)).toBe(true);
    expect(needsPermissions(graph({ outputs: ["id"] }), graph({ outputs: ["id"] }).nodes[1]!)).toBe(
      true,
    );
    const done = graph({
      outputs: ["id"],
      include: "[sst.aws.permission({ actions: [], resources: [] })]",
    });
    expect(needsPermissions(done, done.nodes[1]!)).toBe(false);
  });

  test("is not flagged when nothing links to it", () => {
    const g = graph();
    g.edges = [];
    expect(needsPermissions(g, g.nodes[1]!)).toBe(false);
  });

  test("is never flagged for the function, or for a resource that cannot be linked", () => {
    const g = graph();
    expect(needsPermissions(g, g.nodes[0]!)).toBe(false);
    g.nodes[1] = { ...g.nodes[1]!, kind: "pulumi:random.RandomPassword" };
    expect(needsPermissions(g, g.nodes[1]!)).toBe(false);
  });
});

describe("an include that grants everything", () => {
  test("is recognised, in either quote style and as a service wildcard", () => {
    expect(grantsEverything('[sst.aws.permission({ actions: ["*"], resources: ["*"] })]')).toBe(
      true,
    );
    expect(
      grantsEverything("[sst.aws.permission({ actions: ['s3:*'], resources: [b.arn] })]"),
    ).toBe(true);
    expect(
      grantsEverything('[sst.aws.permission({ actions: ["s3:GetObject"], resources: ["*"] })]'),
    ).toBe(true);
  });

  test("is not raised for specific actions on a specific resource", () => {
    expect(
      grantsEverything(
        '[sst.aws.permission({ actions: ["s3:GetObject", "s3:PutObject"], resources: [b.arn] })]',
      ),
    ).toBe(false);
    expect(grantsEverything("")).toBe(false);
  });
});
