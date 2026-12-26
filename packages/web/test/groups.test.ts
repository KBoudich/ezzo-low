import { describe, expect, test } from "bun:test";
import { diagramOf, emptyGraph, type Graph, makeEdge } from "@ezzo-low/graph";
import {
  AREA_PAD,
  addShape,
  assignMember,
  type Box,
  clustersOf,
  deriveAreas,
  fitGroup,
  groupAt,
  moveGroup,
  nextShapeId,
} from "../src/groups";

const node = (id: string, kind: string, x = 0, y = 0) => ({
  id,
  kind,
  name: id,
  managed: true,
  position: { x, y },
  props: {},
});
const box = (x: number, y: number, w = 100, h = 80): Box => ({ x, y, w, h });

const vpcGraph = (): Graph => {
  const g = emptyGraph("t", "eu-west-1");
  g.nodes.push(
    node("net", "aws.Vpc"),
    node("fn", "aws.Function"),
    node("db", "aws.Postgres"),
    node("out", "aws.Bucket"),
  );
  g.edges.push(
    makeEdge({ kind: "ref", from: "fn", to: "net", props: { prop: "vpc" } }),
    makeEdge({ kind: "ref", from: "db", to: "net", props: { prop: "vpc" } }),
  );
  return g;
};
const boxes = new Map<string, Box>([
  ["net", box(0, 0)],
  ["fn", box(200, 0)],
  ["db", box(400, 100)],
  ["out", box(900, 500)],
]);

describe("areas the code implies", () => {
  test("a VPC is drawn around itself and what references it, not around what does not", () => {
    const [vpc] = deriveAreas(vpcGraph(), boxes);
    expect(vpc?.kind).toBe("vpc");
    expect(vpc?.label).toBe("VPC · net");
    const r = vpc!.rect;
    // Holds net, fn, db with the padding, and stops short of the unrelated bucket.
    expect(r.x).toBe(0 - AREA_PAD.side);
    expect(r.y).toBe(0 - AREA_PAD.top);
    expect(r.x + r.w).toBe(500 + AREA_PAD.side);
    expect(r.y + r.h).toBe(180 + AREA_PAD.bottom);
    expect(r.x + r.w).toBeLessThan(900);
  });

  test("it follows the components: moving one changes the area", () => {
    const moved = new Map(boxes);
    moved.set("db", box(400, 400));
    const a = deriveAreas(vpcGraph(), boxes)[0]!.rect;
    const b = deriveAreas(vpcGraph(), moved)[0]!.rect;
    expect(b.h).toBeGreaterThan(a.h);
  });

  test("a component not measured yet is left out, and a VPC with no box is skipped", () => {
    const partial = new Map(boxes);
    partial.delete("db");
    expect(
      deriveAreas(vpcGraph(), partial)[0]!.rect.x + deriveAreas(vpcGraph(), partial)[0]!.rect.w,
    ).toBe(300 + AREA_PAD.side);
    partial.delete("net");
    expect(deriveAreas(vpcGraph(), partial)).toEqual([]);
  });

  test("the optional AWS Cloud box holds everything, and is drawn first (largest first)", () => {
    const areas = deriveAreas(vpcGraph(), boxes, { cloud: true });
    expect(areas.map((a) => a.kind)).toEqual(["cloud", "vpc"]);
    expect(areas[0]!.label).toBe("AWS Cloud · eu-west-1");
    const cloud = areas[0]!.rect;
    const out = boxes.get("out")!;
    expect(cloud.x + cloud.w).toBeGreaterThanOrEqual(out.x + out.w);
    expect(cloud.y + cloud.h).toBeGreaterThanOrEqual(out.y + out.h);
    expect(deriveAreas(vpcGraph(), boxes).map((a) => a.kind)).toEqual(["vpc"]);
  });

  test("no VPC and no cloud option: nothing; no AWS components with cloud on: nothing", () => {
    const g = emptyGraph("t");
    g.nodes.push(node("w", "cloudflare.Worker"));
    expect(deriveAreas(g, new Map([["w", box(0, 0)]]), { cloud: true })).toEqual([]);
    expect(deriveAreas(emptyGraph("t"), new Map())).toEqual([]);
  });
});

const grouped = (): Graph => {
  let g = emptyGraph("t");
  g.nodes.push(node("a", "aws.Function", 120, 120), node("b", "aws.Bucket", 700, 700));
  g = addShape(g, "group", { x: 100, y: 100 }).graph;
  return g;
};

describe("free groups", () => {
  test("shapes get fresh ids and sensible defaults", () => {
    let g = emptyGraph("t");
    const first = addShape(g, "group", { x: 0, y: 0 });
    g = first.graph;
    const second = addShape(g, "note", { x: 10, y: 10 });
    expect([first.id, second.id]).toEqual(["s1", "s2"]);
    expect(diagramOf(second.graph).shapes.map((s) => s.type)).toEqual(["group", "note"]);
    expect(diagramOf(second.graph).shapes[0]!.tone).toBe("neutral");
    expect(nextShapeId(second.graph)).toBe("s3");
    // Ids are reused only after the shape is gone.
    expect(
      nextShapeId({ ...second.graph, diagram: { ...diagramOf(second.graph), shapes: [] } }),
    ).toBe("s1");
  });

  test("dropping a component inside a group makes it a member; dropping it outside, or elsewhere, removes it", () => {
    const g = grouped();
    const inGroup = assignMember(g, "a", box(120, 120, 100, 80));
    expect(diagramOf(inGroup).members).toEqual({ a: "s1" });
    const out = assignMember(inGroup, "a", box(900, 900));
    expect(diagramOf(out).members).toEqual({});
    // Nothing to change returns the very same graph.
    expect(assignMember(g, "b", box(700, 700))).toBe(g);
  });

  test("the smallest group holding the centre wins, so nested groups work", () => {
    let g = grouped();
    g = addShape(g, "group", { x: 110, y: 110 }).graph;
    g = {
      ...g,
      diagram: {
        ...diagramOf(g),
        shapes: diagramOf(g).shapes.map((s) =>
          s.id === "s2" ? { ...s, size: { width: 120, height: 100 } } : s,
        ),
      },
    };
    expect(groupAt(g, box(120, 120, 40, 40))).toBe("s2");
    expect(groupAt(g, box(250, 250, 40, 40))).toBe("s1");
  });

  test("moving a group carries its members, and only its members", () => {
    const g = assignMember(grouped(), "a", box(120, 120));
    const moved = moveGroup(g, "s1", 50, -20);
    expect(moved.nodes.find((n) => n.id === "a")!.position).toEqual({ x: 170, y: 100 });
    expect(moved.nodes.find((n) => n.id === "b")!.position).toEqual({ x: 700, y: 700 });
    expect(diagramOf(moved).shapes[0]!.position).toEqual({ x: 150, y: 80 });
    expect(moveGroup(g, "s1", 0, 0)).toBe(g);
  });

  test("a note inside a group moves with it when it is a member", () => {
    let g = grouped();
    const n = addShape(g, "note", { x: 130, y: 130 });
    g = { ...n.graph, diagram: { ...diagramOf(n.graph), members: { [n.id]: "s1" } } };
    const moved = moveGroup(g, "s1", 10, 10);
    expect(diagramOf(moved).shapes.find((s) => s.id === n.id)!.position).toEqual({
      x: 140,
      y: 140,
    });
  });

  test("a group grows to hold its members with padding, and never shrinks", () => {
    const g = assignMember(grouped(), "a", box(120, 120));
    const far = new Map([["a", box(600, 500, 100, 80)]]);
    const grown = fitGroup(g, "s1", far);
    const s = diagramOf(grown).shapes[0]!;
    expect(s.position.x + s.size.width).toBeGreaterThanOrEqual(700 + AREA_PAD.side);
    expect(s.position.y + s.size.height).toBeGreaterThanOrEqual(580 + AREA_PAD.bottom);
    // Already big enough: the same graph back.
    expect(fitGroup(g, "s1", new Map([["a", box(140, 170, 50, 40)]]))).toBe(g);
    expect(fitGroup(g, "nope", far)).toBe(g);
  });

  test("the input graph is never changed", () => {
    const g = grouped();
    const before = JSON.stringify(g);
    assignMember(g, "a", box(120, 120));
    moveGroup(assignMember(g, "a", box(120, 120)), "s1", 5, 5);
    fitGroup(g, "s1", new Map([["a", box(900, 900)]]));
    expect(JSON.stringify(g)).toBe(before);
  });
});

describe("what Tidy keeps together", () => {
  test("free groups first, then each VPC with what references it", () => {
    let g = vpcGraph();
    g = addShape(g, "group", { x: 0, y: 0 }).graph;
    g = { ...g, diagram: { ...diagramOf(g), members: { out: "s1", fn: "s1" } } };
    expect(clustersOf(g)).toEqual([
      { id: "s1", members: ["fn", "out"] },
      { id: "vpc:net", members: ["db", "fn", "net"] },
    ]);
  });

  test("nothing to keep together gives nothing", () => {
    expect(clustersOf(emptyGraph("t"))).toEqual([]);
    expect(clustersOf(vpcGraph()).map((c) => c.id)).toEqual(["vpc:net"]);
  });
});

describe("AWS Cloud area encloses AWS member groups", () => {
  test("cloud box wraps custom groups containing AWS nodes without slicing their borders", () => {
    let g = vpcGraph();
    g = addShape(g, "group", { x: 20, y: 10 }).graph;
    const d = diagramOf(g);
    g = {
      ...g,
      diagram: {
        ...d,
        shapes: d.shapes.map((s) =>
          s.id === "s1" ? { ...s, size: { width: 420, height: 260 } } : s,
        ),
        members: { out: "s1", fn: "s1" },
      },
    };
    const boxes = new Map([
      ["net", box(80, 120)],
      ["db", box(240, 120)],
      ["fn", box(80, 60)],
      ["out", box(240, 60)],
    ]);
    const cloud = deriveAreas(g, boxes, { cloud: true }).find((a) => a.kind === "cloud");
    expect(cloud).toBeDefined();
    expect(cloud!.rect.x).toBeLessThanOrEqual(20 - AREA_PAD.side);
    expect(cloud!.rect.y).toBeLessThanOrEqual(10 - AREA_PAD.top);
    expect(cloud!.rect.x + cloud!.rect.w).toBeGreaterThanOrEqual(20 + 420 + AREA_PAD.side);
    expect(cloud!.rect.y + cloud!.rect.h).toBeGreaterThanOrEqual(10 + 260 + AREA_PAD.bottom);
  });
});
