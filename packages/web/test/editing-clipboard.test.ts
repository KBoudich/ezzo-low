import { describe, expect, test } from "bun:test";
import {
  CUSTOM_KIND,
  diagramOf,
  edgeId,
  emptyGraph,
  Graph,
  makeEdge,
  type Node,
  PASCAL_CASE,
} from "@ezzo-low/graph";
import { type Clipboard, copySelection, pasteSelection } from "../src/editing/clipboard";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

const makeNode = (
  id: string,
  name: string,
  kind = "aws.Function",
  extra: Partial<Node> = {},
): Node => ({
  id,
  kind,
  name,
  props: { handler: `packages/functions/src/${name.toLowerCase()}.handler` },
  position: { x: 100, y: 200 },
  managed: true,
  ...extra,
});

describe("clipboard copySelection and pasteSelection", () => {
  test("copies and pastes a connected pair with fresh ids, unique names, remapped edges, dropped varName, and deep-copied props", () => {
    const g: Graph = {
      ...emptyGraph("shop", "eu-west-1"),
      nodes: [
        makeNode("n1", "Orders", "aws.Function", {
          varName: "legacyOrders",
          props: { handler: "src/orders.handler", env: { STAGE: "prod" }, tags: ["a", "b"] },
          position: { x: 10, y: 20 },
        }),
        makeNode("n2", "Items", "aws.Dynamo", {
          props: { fields: { id: "string" } },
          position: { x: 250, y: 40 },
          link: { outputs: ["name", "arn"], include: "extra" },
        }),
        makeNode("n3", "Outside", "aws.Bucket", { position: { x: 500, y: 40 } }),
      ],
      edges: [
        makeEdge({ kind: "link", from: "n1", to: "n2", props: {} }),
        // Edge to unselected node n3 must not be copied.
        makeEdge({ kind: "link", from: "n1", to: "n3", props: {} }),
      ],
    };
    deepFreeze(g);
    const snapshotBefore = JSON.stringify(g);

    const clip = copySelection(g, ["n1", "n2"]);
    expect(clip.skipped).toEqual([]);
    expect(clip.nodes.map((n) => n.id)).toEqual(["n1", "n2"]);
    expect(clip.edges.map((e) => e.id)).toEqual(["link:n1->n2"]);
    expect(clip.shapes).toEqual([]);

    // JSON round-trip preserves the clipboard identically.
    const roundTripped = JSON.parse(JSON.stringify(clip)) as Clipboard;
    expect(roundTripped).toEqual(clip);

    const res = pasteSelection(g, roundTripped, { x: 40, y: 60 });
    expect(res.warnings).toEqual([]);
    expect(res.newIds).toEqual(["n4", "n5"]);
    expect(res.graph.nodes).toHaveLength(5);

    const pastedOrders = res.graph.nodes.find((n) => n.id === "n4")!;
    const pastedItems = res.graph.nodes.find((n) => n.id === "n5")!;
    expect(pastedOrders.name).toBe("Orders2");
    expect(pastedItems.name).toBe("Items2");
    expect(PASCAL_CASE.test(pastedOrders.name)).toBe(true);
    expect(PASCAL_CASE.test(pastedItems.name)).toBe(true);
    expect("varName" in pastedOrders).toBe(false);
    expect(pastedOrders.position).toEqual({ x: 50, y: 80 });
    expect(pastedItems.position).toEqual({ x: 290, y: 100 });

    // Props and link outputs are deep-copied (mutating pasted does not affect clipboard or input).
    (pastedOrders.props.env as Record<string, string>).STAGE = "dev";
    (pastedOrders.props.tags as string[]).push("c");
    pastedItems.link!.outputs.push("streamArn");
    expect((g.nodes[0]!.props.env as Record<string, string>).STAGE).toBe("prod");
    expect((roundTripped.nodes[0]!.props.env as Record<string, string>).STAGE).toBe("prod");
    expect(g.nodes[1]!.link!.outputs).toEqual(["name", "arn"]);

    // Edge is remapped with recomputed edgeId, and no edge to Outside was duplicated.
    const expectedEdgeId = edgeId({ kind: "link", from: "n4", to: "n5", props: {} });
    expect(res.graph.edges.map((e) => e.id)).toEqual([
      "link:n1->n2",
      "link:n1->n3",
      expectedEdgeId,
    ]);

    // Input graph remained untouched and pasted graph validates against Zod Graph schema.
    expect(JSON.stringify(g)).toBe(snapshotBefore);
    expect(() => Graph.parse(res.graph)).not.toThrow();
  });

  test("resolves name collision chains without producing Orders22 or colliding", () => {
    let g: Graph = {
      ...emptyGraph("t"),
      nodes: [makeNode("n1", "Orders"), makeNode("n2", "Orders2"), makeNode("n3", "Orders4")],
    };

    // Copying Orders when Orders and Orders2 exist picks Orders3 (fills the free slot).
    const clipOrders = copySelection(g, ["n1"]);
    const p1 = pasteSelection(g, clipOrders, { x: 10, y: 10 });
    expect(p1.graph.nodes.find((n) => n.id === p1.newIds[0])!.name).toBe("Orders3");
    g = p1.graph;

    // Pasting the same clipboard again skips taken Orders4 and picks Orders5.
    const p2 = pasteSelection(g, clipOrders, { x: 20, y: 20 });
    expect(p2.graph.nodes.find((n) => n.id === p2.newIds[0])!.name).toBe("Orders5");
    g = p2.graph;

    // Copying Orders2 (already numbered) continues the chain to Orders6, never Orders22.
    const clipOrders2 = copySelection(g, ["n2"]);
    const p3 = pasteSelection(g, clipOrders2, { x: 30, y: 30 });
    expect(p3.graph.nodes.find((n) => n.id === p3.newIds[0])!.name).toBe("Orders6");
    g = p3.graph;

    // Copying multiple colliding nodes together yields distinct sequential names.
    const clipPair = copySelection(g, ["n1", "n2"]);
    const p4 = pasteSelection(g, clipPair, { x: 40, y: 40 });
    const names = p4.newIds.map((id) => p4.graph.nodes.find((n) => n.id === id)!.name);
    expect(names).toEqual(["Orders7", "Orders8"]);
    expect(new Set(p4.graph.nodes.map((n) => n.name)).size).toBe(p4.graph.nodes.length);
  });

  test("drops route edges on paste and reports them in warnings while keeping other edges", () => {
    const g: Graph = {
      ...emptyGraph("api"),
      nodes: [
        makeNode("n1", "Api", "aws.ApiGatewayV2", { props: {} }),
        makeNode("n2", "Handler", "aws.Function"),
        makeNode("n3", "Store", "aws.Bucket", { props: {} }),
      ],
      edges: [
        makeEdge({ kind: "route", from: "n1", to: "n2", props: { route: "GET /orders" } }),
        makeEdge({ kind: "link", from: "n2", to: "n3", props: {} }),
      ],
    };
    deepFreeze(g);

    const clip = copySelection(g, ["n1", "n2", "n3"]);
    expect(clip.edges).toHaveLength(2);

    const res = pasteSelection(g, clip, { x: 50, y: 50 });
    expect(res.newIds).toEqual(["n4", "n5", "n6"]);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toContain("GET /orders");

    // Only the non-route edge was added for the pasted nodes.
    const pastedEdges = res.graph.edges.filter((e) => !g.edges.some((orig) => orig.id === e.id));
    expect(pastedEdges).toEqual([makeEdge({ kind: "link", from: "n5", to: "n6", props: {} })]);
  });

  test("skips custom/unmanaged nodes and reports them in skipped", () => {
    const g: Graph = {
      ...emptyGraph("mix"),
      nodes: [
        makeNode("n1", "ManagedFn"),
        makeNode("n2", "CustomCode", CUSTOM_KIND, { managed: false, source: "new Thing()" }),
        makeNode("n3", "LockedFn", "aws.Function", { managed: false }),
      ],
      edges: [makeEdge({ kind: "link", from: "n1", to: "n2", props: {} })],
    };

    const clip = copySelection(g, ["n1", "n2", "n3", "missing-id", "n2"]);
    expect(clip.nodes.map((n) => n.id)).toEqual(["n1"]);
    expect(clip.edges).toEqual([]);
    expect(clip.skipped).toEqual(["n2", "n3"]);

    const res = pasteSelection(g, clip, { x: 20, y: 20 });
    expect(res.newIds).toEqual(["n4"]);
    expect(res.graph.nodes).toHaveLength(4);
  });

  test("copies and pastes diagram shapes with fresh ids without carrying group members", () => {
    const g: Graph = {
      ...emptyGraph("shapes"),
      nodes: [makeNode("n1", "Worker", "aws.Function", { position: { x: 40, y: 50 } })],
      edges: [],
      diagram: {
        title: "Architecture",
        shapes: [
          {
            id: "s1",
            type: "group",
            label: "Core",
            position: { x: 0, y: 0 },
            size: { width: 320, height: 220 },
            tone: "private",
          },
          {
            id: "s2",
            type: "note",
            label: "Remember retries",
            position: { x: 400, y: 20 },
            size: { width: 200, height: 90 },
          },
          {
            id: "s3",
            type: "text",
            label: "Ignored",
            position: { x: 600, y: 20 },
            size: { width: 120, height: 36 },
          },
        ],
        members: { n1: "s1" },
        steps: {},
      },
    };
    deepFreeze(g);

    const clip = copySelection(g, ["n1", "s1", "s2"]);
    expect(clip.shapes.map((s) => s.id)).toEqual(["s1", "s2"]);

    const roundTripped = JSON.parse(JSON.stringify(clip)) as Clipboard;
    expect(roundTripped).toEqual(clip);

    const res = pasteSelection(g, roundTripped, { x: 100, y: 50 });
    expect(res.newIds).toEqual(["n2", "s4", "s5"]);

    const d = diagramOf(res.graph);
    expect(d.shapes.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4", "s5"]);
    const pastedGroup = d.shapes.find((s) => s.id === "s4")!;
    const pastedNote = d.shapes.find((s) => s.id === "s5")!;
    expect(pastedGroup).toEqual({
      id: "s4",
      type: "group",
      label: "Core",
      position: { x: 100, y: 50 },
      size: { width: 320, height: 220 },
      tone: "private",
    });
    expect(pastedNote).toEqual({
      id: "s5",
      type: "note",
      label: "Remember retries",
      position: { x: 500, y: 70 },
      size: { width: 200, height: 90 },
    });
    // Existing membership stays intact; pasted group has no members carried over.
    expect(d.members).toEqual({ n1: "s1" });
    expect(() => Graph.parse(res.graph)).not.toThrow();
  });

  test("handles empty selection, pasting into empty graph, and odd inputs without throwing", () => {
    const empty = emptyGraph("blank");
    const emptyClip = copySelection(empty, []);
    expect(emptyClip).toEqual({ nodes: [], edges: [], shapes: [], skipped: [] });

    const noop = pasteSelection(empty, emptyClip, { x: 20, y: 20 });
    expect(noop).toEqual({ graph: empty, newIds: [], warnings: [] });
    expect("diagram" in noop.graph).toBe(false);

    // Pasting into a graph without name collision keeps the original valid PascalCase name.
    const src: Graph = {
      ...emptyGraph("src"),
      nodes: [makeNode("n1", "Billing")],
    };
    const pastedIntoEmpty = pasteSelection(empty, copySelection(src, ["n1"]), {
      x: Number.NaN,
      y: 10,
    });
    expect(pastedIntoEmpty.newIds).toEqual(["n1"]);
    expect(pastedIntoEmpty.graph.nodes[0]!.name).toBe("Billing");
    expect(pastedIntoEmpty.graph.nodes[0]!.position).toEqual({ x: 100, y: 210 });
  });
});

describe("pasting a website", () => {
  test("a copy gets its own project folder, so two sites never share one", () => {
    const g = emptyGraph("t");
    g.nodes.push({
      id: "n1",
      kind: "aws.StaticSite",
      name: "Web",
      managed: true,
      position: { x: 0, y: 0 },
      props: { path: "packages/web" },
    });
    const clip = copySelection(g, ["n1"]);
    const once = pasteSelection(g, clip, { x: 10, y: 10 });
    const twice = pasteSelection(once.graph, clip, { x: 20, y: 20 });
    const paths = twice.graph.nodes.map((n) => n.props.path);
    expect(new Set(paths).size).toBe(3);
    expect(paths[0]).toBe("packages/web");
    expect(paths[1]).toBe("packages/web2");
    expect(paths[2]).toBe("packages/web3");
  });
});
