import { describe, expect, test } from "bun:test";
import { diagramOf, emptyGraph, type Graph, makeEdge } from "@ezzo-low/graph";
import {
  circled,
  legendFor,
  nextStep,
  setStep,
  setTitle,
  VIEWS,
  visibleNodeIds,
} from "../src/annotation";

const node = (id: string, kind: string, managed = true) => ({
  id,
  kind,
  name: id,
  managed,
  position: { x: 0, y: 0 },
  props: {},
});
const g = (): Graph => {
  const x = emptyGraph("t");
  x.nodes.push(
    node("api", "aws.ApiGatewayV2"),
    node("fn", "aws.Function"),
    node("db", "aws.Dynamo"),
    node("auth", "aws.Auth"),
    node("net", "aws.Vpc"),
    node("mine", "custom", false),
  );
  x.edges.push(
    makeEdge({ kind: "route", from: "api", to: "fn", props: { route: "GET /a" } }),
    makeEdge({ kind: "link", from: "fn", to: "db", props: {} }),
  );
  return x;
};

describe("numbered steps and the title", () => {
  test("circled numbers for the first twenty, plain after", () => {
    expect(circled(1)).toBe("①");
    expect(circled(10)).toBe("⑩");
    expect(circled(20)).toBe("⑳");
    expect(circled(21)).toBe("(21)");
    expect(circled(0)).toBe("(0)");
  });

  test("a step is set, replaced and cleared; bad numbers and unknown edges change nothing", () => {
    const graph = g();
    const e = graph.edges[0]!.id;
    const one = setStep(graph, e, 1);
    expect(diagramOf(one).steps).toEqual({ [e]: 1 });
    expect(diagramOf(setStep(one, e, 3)).steps).toEqual({ [e]: 3 });
    expect("diagram" in setStep(setStep(one, e, undefined), e, undefined)).toBe(true);
    expect(diagramOf(setStep(one, e, undefined)).steps).toEqual({});
    expect(setStep(graph, e, 0)).toBe(graph);
    expect(setStep(graph, e, 1.5)).toBe(graph);
    expect(setStep(graph, e, -2)).toBe(graph);
    expect(setStep(graph, "nope", 1)).toBe(graph);
    expect(setStep(one, e, 1)).toBe(one);
  });

  test("the next step follows the highest in use", () => {
    const graph = g();
    expect(nextStep(graph)).toBe(1);
    const [a, b] = graph.edges;
    expect(nextStep(setStep(setStep(graph, a!.id, 1), b!.id, 4))).toBe(5);
  });

  test("a title is trimmed, replaced and removed; the same title returns the same graph", () => {
    const graph = g();
    const t = setTitle(graph, "  Orders system ");
    expect(diagramOf(t).title).toBe("Orders system");
    expect(setTitle(t, "Orders system")).toBe(t);
    expect(diagramOf(setTitle(t, "")).title).toBeUndefined();
    expect(setTitle(graph, "   ")).toBe(graph);
  });

  test("the input is never changed", () => {
    const graph = g();
    const before = JSON.stringify(graph);
    setStep(graph, graph.edges[0]!.id, 2);
    setTitle(graph, "x");
    expect(JSON.stringify(graph)).toBe(before);
  });
});

describe("the legend", () => {
  test("lists only what is on the canvas, categories in a fixed order", () => {
    const l = legendFor(g());
    expect(l.categories.map((c) => c.category)).toEqual([
      "compute",
      "database",
      "network",
      "api",
      "security",
      "custom",
    ]);
    expect(l.edges.map((e) => e.kind)).toEqual(["route", "link"]);
    expect(l.edges[0]!.meaning).toContain("route");
  });

  test("an empty canvas has an empty legend, and an unknown connection kind still gets a line", () => {
    expect(legendFor(emptyGraph("t"))).toEqual({ categories: [], edges: [] });
    const x = g();
    x.edges.push({ id: "weird:a->b", from: "api", to: "fn", kind: "weird" as never, props: {} });
    expect(legendFor(x).edges.map((e) => e.kind)).toContain("weird");
  });
});

describe("views", () => {
  test("everything shows everything", () => {
    expect(visibleNodeIds(g(), "all").size).toBe(6);
  });

  test("the data view keeps functions, tables and queues, drops the rest, and keeps custom code", () => {
    const v = visibleNodeIds(g(), "data");
    expect([...v].sort()).toEqual(["db", "fn", "mine"]);
  });

  test("the network and security views show what they say", () => {
    expect([...visibleNodeIds(g(), "network")].sort()).toEqual(["api", "fn", "mine", "net"]);
    expect([...visibleNodeIds(g(), "security")].sort()).toEqual(["api", "auth", "fn", "mine"]);
  });

  test("every view id is unique and has a label", () => {
    expect(new Set(VIEWS.map((v) => v.id)).size).toBe(VIEWS.length);
    expect(VIEWS.every((v) => v.label.length > 0)).toBe(true);
  });
});
