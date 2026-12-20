import { assessConnection, connectionRule, label, rulesFor } from "@ezzo-low/catalog";
import type { Node as GNode, Graph } from "@ezzo-low/graph";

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
    if (from.kind === "aws.Auth" && to.kind === "aws.ApiGatewayV2") {
      marks.set(n.id, { state: "can", kind: "jwt auth" });
      continue;
    }
    if (from.kind === "aws.ApiGatewayV2" && to.kind === "aws.Auth") {
      marks.set(n.id, { state: "reverse" });
      continue;
    }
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

/** One other component, as a connection to or from the selected one. */
export type ConnectOption = {
  id: string;
  name: string;
  /** The component's kind, as the palette names it ("Bucket", "Function"). */
  kind: string;
  mark: Mark;
  /** The badge words a drag shows: "link", "route", "maybe", "via a Function". */
  text: string;
  /** The two are already connected (outgoing only). */
  connected: boolean;
};

/**
 * A kind of connection the component could make but has nothing on the canvas to make it with. The rules say what can
 * connect, not what is required, so this is an opening, not a missing piece (a function does not need a VPC).
 */
export type Need = {
  /** The edge's own word: "route", "link", "subscribe", ... */
  kind: string;
  /** What it would connect to: component kinds, or "anything that can be linked". */
  accepts: string[];
};

export type ConnectionView = {
  /** Custom code is locked: it has no connections of its own to offer. */
  locked: boolean;
  /** Where this component can connect to (a drag from it would be accepted, or offer a detour). */
  outgoing: ConnectOption[];
  /** What can connect to this component. */
  incoming: ConnectOption[];
  needs: Need[];
};

const shown = (m: Mark) => m.state === "can" || m.state === "unknown" || m.state === "via";

/**
 * What the inspector says about a selected component: the same verdicts a drag gives (this is `markTargets`, not a copy
 * of the rules), so the list and a drop cannot disagree. `needs` are the kinds of connection the component can make
 * where nothing on the canvas would take one (named `needs` in the type; shown as "could also connect").
 */
export function connectionView(graph: Graph, id: string): ConnectionView {
  const self = graph.nodes.find((n) => n.id === id);
  if (!self) return { locked: false, outgoing: [], incoming: [], needs: [] };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const options = (side: "source" | "target") =>
    [...markTargets(graph, id, side)]
      .filter(([, m]) => shown(m))
      .map(([otherId, mark]): ConnectOption => {
        const other = byId.get(otherId)!;
        return {
          id: otherId,
          name: other.name,
          kind: other.managed ? label(other.kind) : "custom code",
          mark,
          text: badgeText(mark) ?? "",
          connected:
            (side === "source" && graph.edges.some((e) => e.from === id && e.to === otherId)) ||
            (mark.state === "can" &&
              mark.kind === "jwt auth" &&
              graph.edges.some(
                (e) =>
                  e.kind === "route" &&
                  e.from === (side === "source" ? otherId : id) &&
                  e.props.auth === "jwt",
              )),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  const outgoing = options("source");
  const incoming = options("target");
  const needs: Need[] = [];
  if (self.managed) {
    const reachable = new Set(
      graph.nodes.filter((n) => n.id !== id).map((n) => connectionRule(self, n)?.kind),
    );
    for (const rule of rulesFor(self.kind)) {
      if (reachable.has(rule.kind) || needs.some((n) => n.kind === rule.kind)) continue;
      const accepts =
        rule.to === "*"
          ? ["anything that can be linked"]
          : [...new Set(rule.to.map((k) => label(k)))];
      needs.push({ kind: rule.kind, accepts });
    }
  }
  return { locked: !self.managed, outgoing, incoming, needs };
}

/**
 * The kinds from `kinds` that a new component could be connected to `selected` as: either way round, by the same
 * assessment a drag uses (so custom code counts as "maybe", as it does there). A connection that needs a Function in
 * between is not direct and is not counted.
 */
export function compatibleKinds(selected: GNode, kinds: string[]): string[] {
  return kinds.filter((kind) => {
    const fresh = { kind, managed: true };
    return assessConnection(selected, fresh).ok || assessConnection(fresh, selected).ok;
  });
}

/** One component the picker offers after a drag ends on empty canvas. */
export type Choice = {
  kind: string;
  /** What it would make: a connection of this kind, or a detour through a new Function. */
  how: "direct" | "via";
  /** The words a drag shows: "link", "route", ..., or "via a Function". */
  text: string;
};

/**
 * What to offer when a drag from `dragId`'s handle (`side` as in `markTargets`) is let go on empty canvas: the kinds of
 * component that would take the connection, by the same assessment as a drop, directly or through a new Function.
 * Direct ones come first.
 */
export function connectChoices(
  graph: Graph,
  dragId: string,
  side: "source" | "target",
  kinds: string[],
): Choice[] {
  const dragged = graph.nodes.find((n) => n.id === dragId);
  if (!dragged) return [];
  const existing = graph.edges
    .filter((e) => e.from === dragId)
    .flatMap((e) => {
      const target = graph.nodes.find((n) => n.id === e.to);
      return target ? [{ kind: e.kind, props: e.props, target }] : [];
    });
  const choices: Choice[] = [];
  for (const kind of kinds) {
    const fresh = { kind, managed: true };
    const a =
      side === "source"
        ? assessConnection(dragged, fresh, existing)
        : assessConnection(fresh, dragged);
    if (a.ok)
      choices.push({
        kind,
        how: "direct",
        text: a.rule.syntax === "inline-ref" ? a.rule.prop : a.kind,
      });
    else if (a.detour) choices.push({ kind, how: "via", text: "via a Function" });
  }
  return choices.sort(
    (a, b) =>
      (a.how === b.how ? 0 : a.how === "direct" ? -1 : 1) ||
      label(a.kind).localeCompare(label(b.kind)),
  );
}
