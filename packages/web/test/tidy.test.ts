import { describe, expect, test } from "bun:test";
import { emptyGraph, type Graph, makeEdge } from "@ezzo-low/graph";
import { tidyLayout, tidyPositions, wouldMove } from "../src/tidy";

const node = (id: string, kind: string, x = 0, y = 0) => ({
  id,
  kind,
  name: id,
  managed: true,
  position: { x, y },
  props: {},
});
const fallback = { w: 120, h: 100 };
const apply = (g: Graph, p: Map<string, { x: number; y: number }>): Graph => ({
  ...g,
  nodes: g.nodes.map((n) => ({ ...n, position: p.get(n.id) ?? n.position })),
});
const overlaps = (g: Graph, sizes = new Map<string, { w: number; h: number }>()) => {
  const rect = (id: string) => {
    const n = g.nodes.find((m) => m.id === id)!;
    const s = sizes.get(id) ?? fallback;
    return { x: n.position.x, y: n.position.y, w: s.w, h: s.h };
  };
  const out: string[] = [];
  for (const a of g.nodes)
    for (const b of g.nodes) {
      if (a.id >= b.id) continue;
      const r = rect(a.id);
      const s = rect(b.id);
      if (r.x < s.x + s.w && s.x < r.x + r.w && r.y < s.y + s.h && s.y < r.y + r.h)
        out.push(`${a.id}/${b.id}`);
    }
  return out;
};

const orders = (): Graph => {
  const g = emptyGraph("t");
  g.nodes.push(
    node("api", "aws.ApiGatewayV2", 400, 300),
    node("create", "aws.Function", 10, 10),
    node("list", "aws.Function", 10, 12),
    node("table", "aws.Dynamo", 11, 11),
    node("files", "aws.Bucket", 12, 12),
    node("cron", "aws.Cron", 0, 0),
    node("clean", "aws.Function", 0, 1),
  );
  g.edges.push(
    makeEdge({ kind: "route", from: "api", to: "create", props: { route: "POST /orders" } }),
    makeEdge({ kind: "route", from: "api", to: "list", props: { route: "GET /orders" } }),
    makeEdge({ kind: "link", from: "create", to: "table", props: {} }),
    makeEdge({ kind: "link", from: "list", to: "table", props: {} }),
    makeEdge({ kind: "link", from: "clean", to: "files", props: {} }),
    makeEdge({ kind: "schedule", from: "cron", to: "clean", props: {} }),
  );
  return g;
};

describe("tidy layout", () => {
  test("reads left to right: a request goes from the API through a function to the table", () => {
    const g = orders();
    const p = tidyPositions(g, new Map(), fallback);
    const x = (id: string) => p.get(id)!.x;
    expect(x("api")).toBeLessThan(x("create"));
    expect(x("create")).toBeLessThan(x("table"));
    expect(x("list")).toBeLessThan(x("table"));
    expect(x("cron")).toBeLessThan(x("clean"));
    expect(x("clean")).toBeLessThan(x("files"));
  });

  test("no two components overlap, including ones not connected to anything", () => {
    const g = orders();
    g.nodes.push(node("lonely", "aws.Queue", 5, 5));
    const laid = apply(g, tidyPositions(g, new Map(), fallback));
    expect(overlaps(laid)).toEqual([]);
  });

  test("uses the sizes it is given, so tall tiles do not collide", () => {
    const g = orders();
    const sizes = new Map(g.nodes.map((n) => [n.id, { w: 150, h: 130 }]));
    const laid = apply(g, tidyPositions(g, sizes, fallback));
    expect(overlaps(laid, sizes)).toEqual([]);
    // Wider components push columns further apart than narrow ones.
    const narrow = tidyPositions(
      g,
      new Map(g.nodes.map((n) => [n.id, { w: 60, h: 60 }])),
      fallback,
    );
    const wide = tidyPositions(g, new Map(g.nodes.map((n) => [n.id, { w: 200, h: 60 }])), fallback);
    expect(wide.get("table")!.x - wide.get("api")!.x).toBeGreaterThan(
      narrow.get("table")!.x - narrow.get("api")!.x,
    );
  });

  test("tidying twice changes nothing the second time", () => {
    const g = orders();
    const once = apply(g, tidyPositions(g, new Map(), fallback));
    const twice = tidyPositions(once, new Map(), fallback);
    expect(wouldMove(once, twice)).toBe(false);
    expect(wouldMove(g, tidyPositions(g, new Map(), fallback))).toBe(true);
  });

  test("the answer does not depend on the order the components are listed in", () => {
    const g = orders();
    const reversed = { ...g, nodes: [...g.nodes].reverse(), edges: [...g.edges].reverse() };
    const a = tidyPositions(g, new Map(), fallback);
    const b = tidyPositions(reversed, new Map(), fallback);
    for (const n of g.nodes) expect(b.get(n.id)).toEqual(a.get(n.id));
  });

  test("the diagram keeps its top-left corner where it was", () => {
    const g = orders();
    const p = tidyPositions(g, new Map(), fallback);
    const minX = Math.min(...[...p.values()].map((q) => q.x));
    const minY = Math.min(...[...p.values()].map((q) => q.y));
    expect(minX).toBe(Math.min(...g.nodes.map((n) => n.position.x)));
    expect(minY).toBe(Math.min(...g.nodes.map((n) => n.position.y)));
  });

  test("a cycle is laid out, not refused", () => {
    const g = emptyGraph("t");
    g.nodes.push(node("a", "aws.Function"), node("b", "aws.Dynamo"));
    g.edges.push(
      makeEdge({ kind: "link", from: "a", to: "b", props: {} }),
      makeEdge({ kind: "subscribe", from: "b", to: "a", props: {} }),
    );
    expect(overlaps(apply(g, tidyPositions(g, new Map(), fallback)))).toEqual([]);
  });

  test("edges to missing components and to itself are ignored; nothing or one component is fine", () => {
    const g = emptyGraph("t");
    expect(tidyPositions(g, new Map(), fallback).size).toBe(0);
    g.nodes.push(node("a", "aws.Function", 40, 50));
    g.edges.push(
      makeEdge({ kind: "link", from: "a", to: "ghost", props: {} }),
      makeEdge({ kind: "link", from: "a", to: "a", props: {} }),
    );
    expect(tidyPositions(g, new Map(), fallback).get("a")).toEqual({ x: 40, y: 50 });
  });

  test("a bigger diagram: 40 components, still no overlap", () => {
    const g = emptyGraph("t");
    for (let i = 0; i < 40; i++) g.nodes.push(node(`n${i}`, "aws.Function", i, i));
    for (let i = 1; i < 40; i++)
      g.edges.push(
        makeEdge({ kind: "link", from: `n${Math.floor(i / 3)}`, to: `n${i}`, props: {} }),
      );
    expect(overlaps(apply(g, tidyPositions(g, new Map(), fallback)))).toEqual([]);
  });
});

describe("tidy with clusters (groups)", () => {
  const rect = (g: Graph, p: Map<string, { x: number; y: number }>, id: string) => ({
    x: p.get(id)!.x,
    y: p.get(id)!.y,
    w: fallback.w,
    h: fallback.h,
    id: g.nodes.find((n) => n.id === id)!.id,
  });
  const inside = (
    b: { x: number; y: number; w: number; h: number },
    r: { x: number; y: number; w: number; h: number },
  ) => r.x >= b.x && r.y >= b.y && r.x + r.w <= b.x + b.w && r.y + r.h <= b.y + b.h;
  const touches = (
    a: { x: number; y: number; w: number; h: number },
    b: { x: number; y: number; w: number; h: number },
  ) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  const chain = (): Graph => {
    const g = emptyGraph("t");
    for (const id of ["a", "b", "c", "d", "e", "f"]) g.nodes.push(node(id, "aws.Function", 3, 3));
    for (const [x, y] of [
      ["a", "b"],
      ["b", "c"],
      ["c", "d"],
      ["d", "e"],
      ["a", "f"],
      ["f", "e"],
    ])
      g.edges.push(makeEdge({ kind: "link", from: x!, to: y!, props: {} }));
    return g;
  };
  const clusters = [
    { id: "G1", members: ["a", "b"] },
    { id: "G2", members: ["d", "e"] },
  ];

  test("each cluster's box holds its members and no one else", () => {
    const g = chain();
    const { positions, clusters: boxes } = tidyLayout(g, new Map(), fallback, clusters);
    for (const c of clusters) {
      const box = boxes.get(c.id)!;
      for (const id of g.nodes.map((n) => n.id)) {
        const r = rect(g, positions, id);
        if (c.members.includes(id)) expect(inside(box, r)).toBe(true);
        else expect(touches(box, r)).toBe(false);
      }
    }
  });

  test("two cluster boxes never overlap, and no components overlap", () => {
    const g = chain();
    const { positions, clusters: boxes } = tidyLayout(g, new Map(), fallback, clusters);
    expect(touches(boxes.get("G1")!, boxes.get("G2")!)).toBe(false);
    expect(overlaps(apply(g, positions))).toEqual([]);
  });

  test("a component listed in two clusters belongs to the first; an empty or unknown cluster is ignored", () => {
    const g = chain();
    const { clusters: boxes } = tidyLayout(g, new Map(), fallback, [
      { id: "A", members: ["a", "b"] },
      { id: "B", members: ["b", "c"] },
      { id: "Empty", members: [] },
      { id: "Ghost", members: ["nope"] },
    ]);
    expect([...boxes.keys()].sort()).toEqual(["A", "B"]);
    // b is in A only: B's box holds just c.
    const lone = tidyLayout(g, new Map(), fallback, [
      { id: "A", members: ["a", "b"] },
      { id: "B", members: ["b", "c"] },
    ]);
    expect(lone.clusters.get("B")!.w).toBeLessThan(lone.clusters.get("A")!.w * 1.5);
  });

  test("the same graph and clusters give the same answer, whatever order they are listed in", () => {
    const g = chain();
    const a = tidyLayout(g, new Map(), fallback, clusters);
    const b = tidyLayout(
      { ...g, nodes: [...g.nodes].reverse(), edges: [...g.edges].reverse() },
      new Map(),
      fallback,
      [...clusters].reverse().map((c) => ({ ...c, members: [...c.members].reverse() })),
    );
    for (const n of g.nodes) expect(b.positions.get(n.id)).toEqual(a.positions.get(n.id));
    expect(b.clusters.get("G1")).toEqual(a.clusters.get("G1"));
  });

  test("no clusters gives exactly what tidyPositions gives", () => {
    const g = chain();
    expect(tidyLayout(g, new Map(), fallback, []).positions).toEqual(
      tidyPositions(g, new Map(), fallback),
    );
  });
});
