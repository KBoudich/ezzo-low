import { describe, expect, test } from "bun:test";
import { emptyGraph, type Graph, type Node } from "@ezzo-low/graph";
import { diagramToDrawio } from "../src/export/drawio";
import { diagramToSvg, type ExportOptions } from "../src/export/svg";
import { DRAWINGS } from "../src/Glyph";

const special = `A & <B> "C" 'D'`;
const escaped = "A &amp; &lt;B&gt; &quot;C&quot; &apos;D&apos;";
const opts: ExportOptions = {
  sizes: new Map([["api", { w: 112, h: 88 }]]),
  fallback: { w: 120, h: 88 },
  theme: "light",
  view: "icons",
  groups: [
    {
      id: "subnet",
      tone: "private",
      label: "Private subnet",
      rect: { x: 100, y: 0, w: 420, h: 180 },
    },
    { id: "cloud", tone: "cloud", label: "AWS Cloud", rect: { x: -180, y: -100, w: 800, h: 400 } },
    {
      id: "region",
      tone: "cloud",
      label: "AWS Region: eu-west-1",
      rect: { x: -165, y: -65, w: 710, h: 300 },
    },
  ],
};

function node(id: string, name: string, kind: string, x: number, y: number): Node {
  return { id, name, kind, position: { x, y }, managed: true, props: {} };
}

const graph: Graph = {
  ...emptyGraph(),
  nodes: [
    node("api", special, "aws.ApiGatewayV2", -120, -10),
    node("fn", "ProcessOrder", "aws.Function", 130, 35),
    node("custom", "OtherService", "cloudflare.FutureService", 355, 35),
  ],
  edges: [
    { id: "request", from: "api", to: "fn", kind: "route", props: { route: `GET /${special}` } },
    { id: "property", from: "fn", to: "api", kind: "ref", props: { prop: special } },
    ...(["link", "subscribe", "schedule", "url"] as const).map((kind) => ({
      id: kind,
      from: "fn",
      to: "custom",
      kind,
      props: {},
    })),
  ],
  diagram: {
    title: `Diagram ${special}`,
    members: { api: "free" },
    steps: { request: 12 },
    shapes: [
      {
        id: "free",
        type: "group",
        label: "Free group",
        position: { x: 290, y: 145 },
        size: { width: 240, height: 70 },
      },
      {
        id: "note",
        type: "note",
        label: "Line one comes first and wraps\nLast line",
        position: { x: -195, y: 250 },
        size: { width: 120, height: 95 },
      },
      {
        id: "text",
        type: "text",
        label: "Text shape",
        position: { x: 750, y: 10 },
        size: { width: 130, height: 30 },
      },
    ],
  },
};

const badEntity = /&(?!amp;|lt;|gt;|quot;|apos;|#(?:9|10|13);)/u;

// The exporters emit a constrained XML vocabulary. This checks nesting, one root,
// quoted attributes and escaped content without adding an XML parser dependency.
function checkXml(document: string, root: string) {
  const tags: string[] = [];
  let seenRoots = 0;
  for (const part of document.split(/(<!--[\s\S]*?-->|<[^<>]+>)/u).filter(Boolean)) {
    if (part.startsWith("<!--")) continue;
    if (!part.startsWith("<")) {
      expect(part).not.toMatch(badEntity);
      expect(part).not.toMatch(/[<>]/u);
      if (!tags.length) expect(part.trim()).toBe("");
      continue;
    }
    const closing = /^<\/([\w-]+)>$/u.exec(part);
    if (closing) {
      expect(tags.pop()).toBe(closing[1]);
      continue;
    }
    const opening = /^<([\w-]+)((?:\s+[\w:-]+="[^"<>]*")*)\s*(\/?)>$/u.exec(part);
    expect(opening).not.toBeNull();
    if (!opening?.[1]) throw new Error(`Malformed XML tag: ${part}`);
    expect(opening[2]).not.toMatch(badEntity);
    if (!tags.length) {
      expect(opening[1]).toBe(root);
      seenRoots++;
    }
    if (opening[3] !== "/") tags.push(opening[1]);
  }
  expect(seenRoots).toBe(1);
  expect(tags).toEqual([]);
}

function attributes(tag: string): Record<string, string> {
  return Object.fromEntries(
    Array.from(tag.matchAll(/([\w:-]+)="([^"]*)"/gu), ([, name, value]) => [name, value]),
  );
}

describe("SVG export", () => {
  test("writes deterministic XML containing all edges, nodes, groups, annotations, and steps", () => {
    const svg = diagramToSvg(graph, opts);
    checkXml(svg, "svg");
    expect(diagramToSvg(graph, opts)).toBe(svg);
    for (const value of [
      escaped,
      "ProcessOrder",
      "OtherService",
      "AWS Cloud",
      "Private subnet",
      "Free group",
      "Text shape",
      "Last line",
      `Diagram ${escaped}`,
      `GET /${escaped}`,
      "aws.Function",
      "cloudflare.FutureService",
      "link",
      "subscribe",
      "schedule",
      "url",
    ]) {
      expect(svg).toContain(`>${value}</text>`);
    }
    expect(svg.indexOf(">AWS Cloud</text>")).toBeLessThan(svg.indexOf(">Private subnet</text>"));
    expect(svg.indexOf(">Free group</text>")).toBeLessThan(svg.indexOf(">ProcessOrder</text>"));
    expect(svg.match(/ l -8 -4 v 8 Z"/gu)).toHaveLength(graph.edges.length);
    expect(svg).toMatch(/<circle[^>]+\/>\s*<text[^>]+>12<\/text>/u);
    expect(svg).toContain(DRAWINGS.function);
    expect(svg).not.toContain("Line one comes first and wraps");
    for (const dash of ["7 5", "2 5", "10 4 2 4", "1 5"]) {
      expect(svg).toContain(`stroke-dasharray="${dash}"`);
    }
    expect(svg).toContain('stroke-width="1"');
  });

  test("fits all visible rectangles and drawing extents in its viewBox", () => {
    const svg = diagramToSvg(graph, { ...opts, view: "cards", theme: "dark" });
    const [x, y, w, h] = (svg.match(/viewBox="([^"]+)"/u)?.[1] ?? "").split(" ").map(Number);
    expect(x).toBeLessThan(-195);
    expect(y).toBeLessThan(-100);
    expect(x + w).toBeGreaterThan(880);
    expect(y + h).toBeGreaterThan(345);
    for (const [rect] of svg.matchAll(/<rect\b[^>]+>/gu)) {
      const a = attributes(rect);
      expect(Number(a.x)).toBeGreaterThanOrEqual(x);
      expect(Number(a.y)).toBeGreaterThanOrEqual(y);
      expect(Number(a.x) + Number(a.width)).toBeLessThanOrEqual(x + w);
      expect(Number(a.y) + Number(a.height)).toBeLessThanOrEqual(y + h);
    }
    expect(svg).toContain('stroke="#fb923c"');
    expect(svg).toContain('width="112" height="88" rx="8"');
  });

  test("exports a positive-size empty document and handles odd content", () => {
    const empty = diagramToSvg(emptyGraph(), opts);
    checkXml(empty, "svg");
    const emptyWithoutGroups = diagramToSvg(emptyGraph(), { ...opts, groups: [] });
    expect(emptyWithoutGroups).toContain('width="48" height="48"');
    const odd = emptyGraph();
    odd.nodes = [node("id", "A\u0000\ud800😀B", "aws.constructor", Infinity, NaN)];
    odd.edges = [
      { id: "self", from: "id", to: "id", kind: "ref", props: { prop: Object.create(null) } },
      { id: "missing", from: "id", to: "missing", kind: "link", props: {} },
    ];
    const result = diagramToSvg(odd, { ...opts, fallback: { w: -1, h: NaN } });
    checkXml(result, "svg");
    expect(result).toContain(">A😀B</text>");
    expect(result).not.toMatch(/NaN|Infinity|undefined/u);
    expect(result.match(/ l -8 -4 v 8 Z"/gu)).toHaveLength(1);
  });
});

describe("draw.io export", () => {
  test("writes deterministic uncompressed XML with sequential cells and valid references", () => {
    const file = diagramToDrawio(graph, opts);
    checkXml(file, "mxfile");
    expect(file.startsWith("<!-- One-way export from ezzo-low.")).toBe(true);
    expect(diagramToDrawio(graph, opts)).toBe(file);
    const cells = Array.from(file.matchAll(/<mxCell\b[^>]+>/gu), ([tag]) => attributes(tag));
    expect(cells.map(({ id }) => id)).toEqual(cells.map((_, index) => String(index)));
    const byId = new Map(cells.map((cell) => [cell.id, cell]));
    for (const cell of cells) {
      if (cell.id !== "0") expect(Number(cell.parent)).toBeLessThan(Number(cell.id));
      if (cell.edge === "1") {
        expect(byId.get(cell.source)?.vertex).toBe("1");
        expect(byId.get(cell.target)?.vertex).toBe("1");
        expect(cell.style).toContain("edgeStyle=orthogonalEdgeStyle");
        expect(cell.style).toContain("endArrow=block");
      }
    }
    expect(cells.filter(({ edge }) => edge === "1")).toHaveLength(graph.edges.length);
    const byValue = new Map(cells.map((cell) => [cell.value, cell]));
    expect(byValue.get("12")?.parent).toBe(byValue.get(`GET /${escaped}`)?.id);
    expect(byValue.get("AWS Region: eu-west-1")?.parent).toBe(byValue.get("AWS Cloud")?.id);
    expect(byValue.get("Private subnet")?.parent).toBe(byValue.get("AWS Region: eu-west-1")?.id);
    expect(byValue.get(`${escaped}&#10;aws.ApiGatewayV2`)?.parent).toBe(
      byValue.get("Free group")?.id,
    );
    expect(file).toContain('<mxGeometry x="30" y="35" width="120" height="88"');
  });

  test("uses AWS styles for mapped kinds and tinted rectangles for unknown kinds", () => {
    const file = diagramToDrawio(graph, opts);
    expect(file).toContain("resIcon=mxgraph.aws4.lambda");
    expect(file).toContain("grIcon=mxgraph.aws4.group_private_subnet");
    expect(file).toContain("grIcon=mxgraph.aws4.group_region");
    expect(file).toMatch(
      /value="OtherService&#10;cloudflare\.FutureService" style="rounded=1;[^"]*fillColor=#[0-9a-f]{6}/u,
    );
    expect(file).toContain('value="Line one comes first and wraps&#10;Last line"');
    expect(file).toContain('value="Text shape"');
    expect(file).toContain(`value="Diagram ${escaped}"`);
    for (const dash of ["7 5", "2 5", "10 4 2 4", "1 5"])
      expect(file).toContain(`dashPattern=${dash};`);
  });

  test("exports an empty file and ignores edges with missing vertices", () => {
    const empty = emptyGraph();
    empty.edges = [{ id: "dangling", from: "a", to: "b", kind: "url", props: {} }];
    const file = diagramToDrawio(empty, { ...opts, groups: [] });
    checkXml(file, "mxfile");
    expect(file.match(/<mxCell\b/gu)).toHaveLength(2);
    expect(file).not.toContain('edge="1"');
  });
});
