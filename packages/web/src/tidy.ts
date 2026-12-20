import dagre from "@dagrejs/dagre";
import type { Graph } from "@ezzo-low/graph";

export type Size = { w: number; h: number };
export type Point = { x: number; y: number };

/** The gaps a tidy layout leaves: between columns (the direction a request travels) and between rows. */
export const TIDY_GAP = { column: 96, row: 40 };

/**
 * Where every component goes for a tidy diagram: left to right, so a request reads from the API through a function to
 * the table it uses, with no two components on top of each other. Positions only: nothing about the code changes.
 *
 * `sizes` are the components as drawn (React Flow measures them); `fallback` is used for one not measured yet. The result
 * keeps the top-left corner of the diagram where it already was, so the canvas does not jump away from the person.
 * The same graph always gives the same answer, so tidying twice changes nothing the second time.
 */
export function tidyPositions(
  graph: Graph,
  sizes: Map<string, Size>,
  fallback: Size,
  gap = TIDY_GAP,
): Map<string, Point> {
  return tidyLayout(graph, sizes, fallback, [], gap).positions;
}

/** Components that are kept together (a free group, a VPC with what references it): laid out as one block. */
export type Cluster = { id: string; members: string[] };
export type TidyResult = {
  positions: Map<string, Point>;
  /** Where each cluster's box ended up (the members plus room around them), in the same coordinates. */
  clusters: Map<string, { x: number; y: number; w: number; h: number }>;
};

/**
 * Like `tidyPositions`, with clusters: the members of a cluster stay together, and each cluster's box is returned so a
 * group can be drawn around exactly them. A component belongs to one cluster only (the first that lists it); a cluster with
 * nothing in the graph is ignored.
 */
export function tidyLayout(
  graph: Graph,
  sizes: Map<string, Size>,
  fallback: Size,
  clusters: Cluster[],
  gap = TIDY_GAP,
): TidyResult {
  const out = new Map<string, Point>();
  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
  if (graph.nodes.length === 0) return { positions: out, clusters: boxes };
  const size = (id: string) => sizes.get(id) ?? fallback;

  const g = new dagre.graphlib.Graph({ multigraph: false, compound: true });
  g.setGraph({
    rankdir: "LR",
    ranksep: gap.column,
    nodesep: gap.row,
    marginx: 0,
    marginy: 0,
    // Cycles (a function that reads a table that triggers it) are broken, not refused.
    acyclicer: "greedy",
    ranker: "network-simplex",
  });
  g.setDefaultEdgeLabel(() => ({}));
  // Input order is the tie-break for equal choices, so the result does not depend on how the graph happens to be sorted.
  const ordered = [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id));
  for (const n of ordered) g.setNode(n.id, { width: size(n.id).w, height: size(n.id).h });
  const ids = new Set(ordered.map((n) => n.id));
  for (const e of [...graph.edges].sort((a, b) => a.id.localeCompare(b.id)))
    if (ids.has(e.from) && ids.has(e.to) && e.from !== e.to) g.setEdge(e.from, e.to);
  // Place OpenAuth (`aws.Auth`) in front (to the left) of any HTTP API using it as a JWT authorizer.
  const authNodes = ordered.filter((n) => n.kind === "aws.Auth" && n.managed);
  if (authNodes.length > 0) {
    for (const api of ordered) {
      if (api.kind !== "aws.ApiGatewayV2") continue;
      const hasJwt = graph.edges.some(
        (e) => e.kind === "route" && e.from === api.id && e.props.auth === "jwt",
      );
      if (!hasJwt) continue;
      const callers = graph.edges
        .filter((e) => e.kind === "url" && e.to === api.id)
        .map((e) => e.from);
      const viaSite = graph.edges.find(
        (e) => e.kind === "url" && callers.includes(e.from) && authNodes.some((a) => a.id === e.to),
      );
      const issuer = authNodes.find((a) => a.id === viaSite?.to) ?? authNodes[0];
      if (issuer && ids.has(issuer.id) && ids.has(api.id) && issuer.id !== api.id) {
        g.setEdge(issuer.id, api.id);
      }
    }
  }
  // Each component belongs to one cluster; the cluster's own node holds the box dagre works out for it.
  const owned = new Set<string>();
  const live: Cluster[] = [];
  for (const c of [...clusters].sort((a, b) => a.id.localeCompare(b.id))) {
    const members = c.members.filter((m) => ids.has(m) && !owned.has(m)).sort();
    if (!members.length) continue;
    for (const m of members) owned.add(m);
    live.push({ id: c.id, members });
    g.setNode(c.id, {});
    for (const m of members) g.setParent(m, c.id);
  }
  dagre.layout(g);

  // dagre gives centres; the canvas wants top-left corners.
  const laid = ordered.map((n) => {
    const c = g.node(n.id) as { x: number; y: number };
    return { id: n.id, x: c.x - size(n.id).w / 2, y: c.y - size(n.id).h / 2 };
  });
  // Keep the diagram's top-left corner where the person had it.
  const minX = Math.min(...laid.map((p) => p.x));
  const minY = Math.min(...laid.map((p) => p.y));
  const homeX = Math.min(...graph.nodes.map((n) => n.position.x));
  const homeY = Math.min(...graph.nodes.map((n) => n.position.y));
  for (const p of laid)
    out.set(p.id, { x: Math.round(p.x - minX + homeX), y: Math.round(p.y - minY + homeY) });
  for (const c of live) {
    const n = g.node(c.id) as { x: number; y: number; width: number; height: number };
    boxes.set(c.id, {
      x: Math.round(n.x - n.width / 2 - minX + homeX),
      y: Math.round(n.y - n.height / 2 - minY + homeY),
      w: Math.round(n.width),
      h: Math.round(n.height),
    });
  }
  return { positions: out, clusters: boxes };
}

/** Whether laying out would move anything (by more than a pixel), so a button can say "already tidy". */
export function wouldMove(graph: Graph, next: Map<string, Point>): boolean {
  return graph.nodes.some((n) => {
    const p = next.get(n.id);
    return (
      p !== undefined && (Math.abs(p.x - n.position.x) > 1 || Math.abs(p.y - n.position.y) > 1)
    );
  });
}
