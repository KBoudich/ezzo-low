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
  const out = new Map<string, Point>();
  if (graph.nodes.length === 0) return out;
  const size = (id: string) => sizes.get(id) ?? fallback;

  const g = new dagre.graphlib.Graph({ multigraph: false });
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
  return out;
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
