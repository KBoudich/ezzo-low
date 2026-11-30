import { describe, expect, test } from "bun:test";
import { emptyGraph, makeEdge, type Node } from "@ezzo-low/graph";
import { addPrerequisites, missingPrerequisites } from "../src";

const node = (id: string, kind: string, name = id): Node => ({
  id,
  kind,
  name,
  props: {},
  position: { x: 0, y: 0 },
  managed: true,
});

describe("prerequisites", () => {
  test("creates shared dependencies and is pure and idempotent", () => {
    const g = {
      ...emptyGraph(),
      nodes: [
        node("s1", "aws.Service"),
        node("s2", "aws.Service"),
        node("a", "aws.Alb"),
        node("r", "aws.Redis"),
      ],
    };
    const plan = missingPrerequisites(g);
    expect(plan.every((a) => a.reason.length > 0)).toBe(true);
    expect(g.nodes).toHaveLength(4);
    const result = addPrerequisites(g);
    expect(result.nodes.filter((n) => n.kind === "aws.Cluster")).toHaveLength(1);
    expect(result.nodes.filter((n) => n.kind === "aws.Vpc")).toHaveLength(1);
    expect(result.edges).toHaveLength(5);
    expect(missingPrerequisites(result)).toEqual([]);
  });
  test("reuses existing resources and avoids variable and name collisions", () => {
    const vpc = node("v", "aws.Vpc");
    const cluster = node("c", "aws.Cluster");
    const g = {
      ...emptyGraph(),
      nodes: [node("s", "aws.Service"), cluster, vpc],
      edges: [makeEdge({ from: "c", to: "v", kind: "ref", props: { prop: "vpc" } })],
    };
    expect(addPrerequisites(g).nodes).toHaveLength(3);
    const collision = {
      ...emptyGraph(),
      nodes: [
        node("s", "aws.Service"),
        { ...node("x", "aws.Bucket", "Other"), varName: "appCluster" },
        node("y", "aws.Bucket", "AppVpc"),
      ],
    };
    const result = addPrerequisites(collision);
    expect(result.nodes.find((n) => n.kind === "aws.Cluster")?.name).toBe("AppCluster2");
    expect(result.nodes.find((n) => n.kind === "aws.Vpc")?.name).toBe("AppVpc2");
  });
  test("preserves literal properties", () => {
    const service = { ...node("s", "aws.Service"), props: { cluster: "existing" } };
    expect(missingPrerequisites({ ...emptyGraph(), nodes: [service] })).toEqual([]);
  });
});
