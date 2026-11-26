import { diagramOf, type Graph } from "@ezzo-low/graph";
import { CATEGORY_LABEL, type Category, categoryOf, EDGE_KINDS, edgeLook } from "./diagramStyle";

/** A number in a circle for the first twenty steps (①...⑳), "(n)" after that: it is just text on a connection. */
export function circled(n: number): string {
  return n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : `(${n})`;
}

/** The graph with `step` set on an edge (or cleared when it is not a positive whole number). Unchanged if nothing differs. */
export function setStep(graph: Graph, edgeId: string, step: number | undefined): Graph {
  if (!graph.edges.some((e) => e.id === edgeId)) return graph;
  const diagram = diagramOf(graph);
  const valid = step !== undefined && Number.isInteger(step) && step > 0 ? step : undefined;
  if (diagram.steps[edgeId] === valid) return graph;
  const steps = { ...diagram.steps };
  if (valid === undefined) delete steps[edgeId];
  else steps[edgeId] = valid;
  return { ...graph, diagram: { ...diagram, steps } };
}

/** The next free step number: one more than the highest in use. */
export function nextStep(graph: Graph): number {
  const used = Object.values(diagramOf(graph).steps);
  return used.length ? Math.max(...used) + 1 : 1;
}

/** The graph with a title (blank removes it). Unchanged if nothing differs. */
export function setTitle(graph: Graph, title: string): Graph {
  const diagram = diagramOf(graph);
  const next = title.trim() === "" ? undefined : title.trim();
  if (diagram.title === next) return graph;
  const { title: _old, ...rest } = diagram;
  return { ...graph, diagram: next === undefined ? rest : { ...rest, title: next } };
}

export type Legend = {
  categories: { category: Category; label: string }[];
  edges: { kind: string; className: string; meaning: string }[];
};

/** What the legend lists: only the categories and kinds of connection that are on the canvas, in a stable order. */
export function legendFor(graph: Graph): Legend {
  const order = Object.keys(CATEGORY_LABEL) as Category[];
  const present = new Set(graph.nodes.map((n) => categoryOf(n.kind, n.managed)));
  const kinds = new Set(graph.edges.map((e) => e.kind));
  return {
    categories: order
      .filter((c) => present.has(c))
      .map((category) => ({ category, label: CATEGORY_LABEL[category] })),
    edges: [...EDGE_KINDS, ...[...kinds].filter((k) => !EDGE_KINDS.includes(k)).sort()]
      .filter((k) => kinds.has(k as never))
      .map((kind) => ({ kind, ...edgeLook(kind) })),
  };
}

/**
 * Views: the same diagram showing only some of it, to answer one question at a time (one diagram for everything is hard to
 * read). Built in, not saved per stack: choosing one hides components and the connections to them; nothing is changed.
 */
export const VIEWS = [
  { id: "all", label: "Everything", categories: undefined },
  {
    id: "flow",
    label: "Request flow",
    categories: ["web", "api", "compute", "messaging", "database", "storage"] as Category[],
  },
  {
    id: "network",
    label: "Network",
    categories: ["network", "api", "web", "compute"] as Category[],
  },
  {
    id: "data",
    label: "Data",
    categories: ["compute", "storage", "database", "messaging"] as Category[],
  },
  {
    id: "security",
    label: "Security",
    categories: ["security", "api", "compute", "web"] as Category[],
  },
] as const;
export type ViewId = (typeof VIEWS)[number]["id"];

/** The components a view shows. Custom code always shows (it is locked and may be what the rest depends on). */
export function visibleNodeIds(graph: Graph, view: ViewId): Set<string> {
  const v = VIEWS.find((x) => x.id === view);
  if (!v?.categories) return new Set(graph.nodes.map((n) => n.id));
  const keep = new Set<Category>(v.categories);
  return new Set(
    graph.nodes
      .filter((n) => {
        const c = categoryOf(n.kind, n.managed);
        return c === "custom" || keep.has(c);
      })
      .map((n) => n.id),
  );
}
