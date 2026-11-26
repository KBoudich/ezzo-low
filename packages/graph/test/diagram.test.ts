import { describe, expect, test } from "bun:test";
import { Diagram, diagramOf, emptyGraph, Graph, makeEdge, pruneDiagram } from "../src";

const node = (id: string) => ({
  id,
  kind: "aws.Function",
  name: id,
  managed: true,
  position: { x: 0, y: 0 },
  props: {},
});
const group = (id: string) => ({
  id,
  type: "group" as const,
  label: "Public tier",
  position: { x: 0, y: 0 },
  size: { width: 300, height: 200 },
  tone: "public" as const,
});

describe("the diagram: what the picture carries that code cannot", () => {
  test("a graph without one is valid and reads as empty", () => {
    const g = emptyGraph("t");
    expect(Graph.parse(g).diagram).toBeUndefined();
    expect(diagramOf(g)).toEqual({ shapes: [], members: {}, steps: {} });
  });

  test("defaults fill in, and a bad shape is refused", () => {
    expect(Diagram.parse({})).toEqual({ shapes: [], members: {}, steps: {} });
    expect(() =>
      Diagram.parse({ shapes: [{ ...group("g"), size: { width: 0, height: 10 } }] }),
    ).toThrow();
    expect(() => Diagram.parse({ shapes: [{ ...group("g"), type: "circle" }] })).toThrow();
    expect(() => Diagram.parse({ steps: { e: 0 } })).toThrow();
  });

  test("it survives the schema that reads a saved graph", () => {
    const g = emptyGraph("t");
    g.nodes.push(node("a"));
    g.diagram = { shapes: [group("g1")], members: { a: "g1" }, steps: {}, title: "Orders" };
    expect(Graph.parse(JSON.parse(JSON.stringify(g)))).toEqual(g);
  });

  test("pruning drops members and steps that point at nothing, and the whole section when empty", () => {
    const g = emptyGraph("t");
    g.nodes.push(node("a"), node("b"));
    g.edges.push(makeEdge({ kind: "link", from: "a", to: "b", props: {} }));
    const e = g.edges[0]!.id;
    g.diagram = {
      shapes: [group("g1")],
      members: { a: "g1", ghost: "g1", b: "gone" },
      steps: { [e]: 1, "link:x->y": 2 },
    };
    const p = pruneDiagram(g);
    expect(p.diagram?.members).toEqual({ a: "g1" });
    expect(p.diagram?.steps).toEqual({ [e]: 1 });
    // A diagram with nothing left is removed, so a stack that never used it is unchanged.
    const bare = { ...g, diagram: { shapes: [], members: { ghost: "g1" }, steps: {} } };
    expect("diagram" in pruneDiagram(bare)).toBe(false);
    // Notes keep it alive even with no members.
    expect(
      pruneDiagram({ ...g, diagram: { shapes: [group("g1")], members: {}, steps: {} } }).diagram,
    ).toBeDefined();
    expect(pruneDiagram(emptyGraph("t"))).toEqual(emptyGraph("t"));
  });
});
