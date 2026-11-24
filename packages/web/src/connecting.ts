import { assessConnection } from "@ezzo-low/catalog";
import type { Graph } from "@ezzo-low/graph";

/**
 * What a node is, as a drop target, while a connection is being dragged. Worked out once when the drag starts,
 * from the same rules the drop uses, so what is shown is what will happen.
 *
 * - can:     the drop makes a connection of this kind
 * - unknown: custom code, which may or may not fit
 * - via:     not directly, but through a new Function (the drop offers to do it)
 * - reverse: not this way, but dragging from the other component would work
 * - cannot:  no
 */
export type Mark = {
  state: "can" | "unknown" | "via" | "reverse" | "cannot";
  /** For "can": "link", "route", "subscribe", "schedule", "url" or "ref". */
  kind?: string;
  /** For "can": it would replace a connection that is already there. */
  replaces?: boolean;
};

/** The words on the badge a marked node shows. Nothing for a node that is out of the question. */
export function badgeText(mark: Mark): string | undefined {
  switch (mark.state) {
    case "can":
      return mark.replaces ? `${mark.kind} · replaces` : mark.kind;
    case "unknown":
      return "maybe";
    case "via":
      return "via a Function";
    case "reverse":
      return "other way";
    default:
      return undefined;
  }
}

/**
 * Marks every other node for a drag that started on `dragId`'s handle. `handleType` is the handle's side: a drag
 * from a source handle ends on a target, a drag from a target handle ends on a source.
 */
export function markTargets(
  graph: Graph,
  dragId: string,
  handleType: "source" | "target",
): Map<string, Mark> {
  const marks = new Map<string, Mark>();
  const dragged = graph.nodes.find((n) => n.id === dragId);
  if (!dragged) return marks;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const connectedFrom = (id: string) =>
    graph.edges
      .filter((e) => e.from === id && byId.has(e.to))
      .map((e) => ({ kind: e.kind, props: e.props, target: byId.get(e.to)! }));
  for (const n of graph.nodes) {
    if (n.id === dragId) continue;
    const from = handleType === "source" ? dragged : n;
    const to = handleType === "source" ? n : dragged;
    const a = assessConnection(from, to, connectedFrom(from.id));
    if (a.ok) {
      marks.set(
        n.id,
        a.unknown
          ? { state: "unknown" }
          : {
              state: "can",
              kind: a.rule.syntax === "inline-ref" ? a.rule.prop : a.kind,
              replaces: a.replaces,
            },
      );
    } else if (a.detour) marks.set(n.id, { state: "via" });
    else if (a.reverse) marks.set(n.id, { state: "reverse" });
    else marks.set(n.id, { state: "cannot" });
  }
  return marks;
}
