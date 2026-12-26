import { type DiagramShape, diagramOf, type Graph } from "@ezzo-low/graph";

export type Rect = { x: number; y: number; w: number; h: number };
/** A component as drawn: where it is and how big. */
export type Box = Rect;

/** An area the code implies, drawn behind the components it contains. It is not stored: it follows the graph. */
export type Area = {
  id: string;
  kind: "vpc" | "cloud";
  label: string;
  tone: NonNullable<DiagramShape["tone"]>;
  rect: Rect;
};

/** Space around what an area contains, and room at the top for its label. */
export const AREA_PAD = { side: 28, top: 44, bottom: 28 };

const union = (rects: Rect[]): Rect => {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  };
};

const pad = (r: Rect, p = AREA_PAD): Rect => ({
  x: r.x - p.side,
  y: r.y - p.top,
  w: r.w + 2 * p.side,
  h: r.h + p.top + p.bottom,
});

/**
 * The areas the code implies. A VPC is drawn around itself and everything that references it (a function, a service, a
 * database set up with `vpc: ...`); optionally an AWS Cloud box around every AWS component and area. `boxes` are the
 * components as drawn now (live positions while one is being dragged), so the area follows them. A component that is
 * not in `boxes` yet (not measured) is left out rather than guessed.
 */
export function deriveAreas(
  graph: Graph,
  boxes: Map<string, Box>,
  opts: { cloud?: boolean } = {},
): Area[] {
  const areas: Area[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const vpc of graph.nodes.filter((n) => n.kind === "aws.Vpc")) {
    const own = boxes.get(vpc.id);
    if (!own) continue;
    const members = graph.edges
      .filter((e) => e.kind === "ref" && e.to === vpc.id)
      .map((e) => boxes.get(e.from))
      .filter((b): b is Box => !!b);
    areas.push({
      id: `area:vpc:${vpc.id}`,
      kind: "vpc",
      label: `VPC · ${vpc.name}`,
      tone: "vpc",
      rect: pad(union([own, ...members])),
    });
  }
  if (opts.cloud) {
    const isAwsNode = (n: { id: string; kind: string }) =>
      n.kind.startsWith("aws.") || (n.kind.startsWith("pulumi:aws.") && byId.has(n.id));
    const aws = graph.nodes
      .filter(isAwsNode)
      .map((n) => boxes.get(n.id))
      .filter((b): b is Box => !!b);
    const d = diagramOf(graph);
    const awsGroupRects: Rect[] = [];
    for (const sh of d.shapes) {
      if (sh.type !== "group") continue;
      const groupMembers = graph.nodes.filter((n) => d.members[n.id] === sh.id);
      if (groupMembers.length > 0 && groupMembers.every(isAwsNode)) {
        awsGroupRects.push(shapeRect(sh));
      }
    }
    if (aws.length)
      areas.push({
        id: "area:cloud",
        kind: "cloud",
        label: `AWS Cloud · ${graph.app.region}`,
        tone: "cloud",
        rect: pad(union([...aws, ...areas.map((a) => a.rect), ...awsGroupRects]), {
          side: AREA_PAD.side,
          top: AREA_PAD.top,
          bottom: AREA_PAD.bottom,
        }),
      });
  }
  // The biggest first, so a smaller area is drawn over a larger one.
  return areas.sort(
    (a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h || a.id.localeCompare(b.id),
  );
}

const centre = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const inside = (p: { x: number; y: number }, r: Rect) =>
  p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

const shapeRect = (s: DiagramShape): Rect => ({
  x: s.position.x,
  y: s.position.y,
  w: s.size.width,
  h: s.size.height,
});

/**
 * Which free group a component sits in: the smallest group whose area holds its centre, or none. Called when a drag ends.
 */
export function groupAt(graph: Graph, box: Box): string | undefined {
  const c = centre(box);
  return diagramOf(graph)
    .shapes.filter((s) => s.type === "group" && inside(c, shapeRect(s)))
    .sort(
      (a, b) =>
        a.size.width * a.size.height - b.size.width * b.size.height || a.id.localeCompare(b.id),
    )[0]?.id;
}

/** The graph with `nodeId` a member of the group it is dropped on (or of none). Unchanged when nothing differs. */
export function assignMember(graph: Graph, nodeId: string, box: Box): Graph {
  const diagram = diagramOf(graph);
  const next = groupAt(graph, box);
  if (diagram.members[nodeId] === next) return graph;
  const members = { ...diagram.members };
  if (next) members[nodeId] = next;
  else delete members[nodeId];
  return { ...graph, diagram: { ...diagram, members } };
}

/** The graph with a free group moved by (dx, dy), carrying its members (components and shapes inside it) along. */
export function moveGroup(graph: Graph, groupId: string, dx: number, dy: number): Graph {
  if (dx === 0 && dy === 0) return graph;
  const diagram = diagramOf(graph);
  const memberIds = new Set(
    Object.entries(diagram.members)
      .filter(([, g]) => g === groupId)
      .map(([n]) => n),
  );
  const shift = (p: { x: number; y: number }) => ({ x: p.x + dx, y: p.y + dy });
  return {
    ...graph,
    nodes: graph.nodes.map((n) =>
      memberIds.has(n.id) ? { ...n, position: shift(n.position) } : n,
    ),
    diagram: {
      ...diagram,
      shapes: diagram.shapes.map((s) =>
        s.id === groupId || memberIds.has(s.id) ? { ...s, position: shift(s.position) } : s,
      ),
    },
  };
}

/** The group resized to hold all its members with the usual padding (never smaller than it is now). */
export function fitGroup(graph: Graph, groupId: string, boxes: Map<string, Box>): Graph {
  const diagram = diagramOf(graph);
  const group = diagram.shapes.find((s) => s.id === groupId);
  if (!group) return graph;
  const held = Object.entries(diagram.members)
    .filter(([, g]) => g === groupId)
    .map(([n]) => boxes.get(n))
    .filter((b): b is Box => !!b);
  if (!held.length) return graph;
  const want = pad(union(held));
  const x = Math.min(group.position.x, want.x);
  const y = Math.min(group.position.y, want.y);
  const w = Math.max(group.position.x + group.size.width, want.x + want.w) - x;
  const h = Math.max(group.position.y + group.size.height, want.y + want.h) - y;
  if (
    x === group.position.x &&
    y === group.position.y &&
    w === group.size.width &&
    h === group.size.height
  )
    return graph;
  return {
    ...graph,
    diagram: {
      ...diagram,
      shapes: diagram.shapes.map((s) =>
        s.id === groupId ? { ...s, position: { x, y }, size: { width: w, height: h } } : s,
      ),
    },
  };
}

/** A fresh shape id: `s1`, `s2`, ... never one that is taken. */
export function nextShapeId(graph: Graph): string {
  const taken = new Set(diagramOf(graph).shapes.map((s) => s.id));
  for (let i = 1; ; i++) if (!taken.has(`s${i}`)) return `s${i}`;
}

const DEFAULTS: Record<DiagramShape["type"], { w: number; h: number; label: string }> = {
  group: { w: 320, h: 220, label: "Group" },
  note: { w: 200, h: 90, label: "Note" },
  text: { w: 180, h: 36, label: "Text" },
};

/** The graph with a new shape of `type` at `position`. */
export function addShape(
  graph: Graph,
  type: DiagramShape["type"],
  position: { x: number; y: number },
): { graph: Graph; id: string } {
  const diagram = diagramOf(graph);
  const id = nextShapeId(graph);
  const d = DEFAULTS[type];
  const shape: DiagramShape = {
    id,
    type,
    label: d.label,
    position,
    size: { width: d.w, height: d.h },
    ...(type === "group" ? { tone: "neutral" as const } : {}),
  };
  return { graph: { ...graph, diagram: { ...diagram, shapes: [...diagram.shapes, shape] } }, id };
}

/**
 * What Tidy should keep together: each free group with the components in it (listed first, so a component that is both in a
 * free group and referenced by a VPC stays with its group), then each VPC with what references it.
 */
export function clustersOf(graph: Graph): { id: string; members: string[] }[] {
  const diagram = diagramOf(graph);
  const out: { id: string; members: string[] }[] = [];
  const free = new Map<string, string[]>();
  for (const [node, group] of Object.entries(diagram.members))
    free.set(group, [...(free.get(group) ?? []), node]);
  for (const [id, members] of free) out.push({ id, members: members.sort() });
  for (const vpc of graph.nodes.filter((n) => n.kind === "aws.Vpc"))
    out.push({
      id: `vpc:${vpc.id}`,
      members: [
        vpc.id,
        ...graph.edges.filter((e) => e.kind === "ref" && e.to === vpc.id).map((e) => e.from),
      ].sort(),
    });
  return out;
}
