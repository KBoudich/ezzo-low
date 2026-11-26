import {
  CUSTOM_KIND,
  type DiagramShape,
  diagramOf,
  type Edge,
  type Graph,
  makeEdge,
  type Node,
  nextNodeId,
  PASCAL_CASE,
} from "@ezzo-low/graph";
import type { Point } from "./align";

/** Plain JSON-serialisable snapshot of selected managed nodes, internal edges, and diagram shapes. */
export type Clipboard = {
  nodes: Node[];
  edges: Edge[];
  shapes: DiagramShape[];
  /** Ids of custom/unmanaged nodes that were selected but cannot be copied. */
  skipped: string[];
};

export type PasteResult = {
  graph: Graph;
  /** Newly created node and shape ids, in paste order. */
  newIds: string[];
  /** Non-fatal issues noticed during paste, such as dropped route edges. */
  warnings: string[];
};

const cleanZero = (n: number): number => (n === 0 ? 0 : n);

/** Recursive plain-data clone so callers can pass arbitrary `props` without throwing or sharing refs. */
function cloneUnknown(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneUnknown);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = cloneUnknown(v);
    }
    return out;
  }
  return value;
}

function cloneRecord(record: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!record || typeof record !== "object") return {};
  return cloneUnknown(record) as Record<string, unknown>;
}

function cloneNode(n: Node): Node {
  return {
    id: n.id,
    kind: n.kind,
    name: n.name,
    ...(n.varName !== undefined ? { varName: n.varName } : {}),
    props: cloneRecord(n.props),
    position: { x: cleanZero(n.position.x), y: cleanZero(n.position.y) },
    managed: n.managed,
    ...(n.source !== undefined ? { source: n.source } : {}),
    ...(n.link !== undefined
      ? {
          link: {
            outputs: [...n.link.outputs],
            ...(n.link.include !== undefined ? { include: n.link.include } : {}),
          },
        }
      : {}),
  };
}

function cloneEdge(e: Edge): Edge {
  return {
    id: e.id,
    from: e.from,
    to: e.to,
    kind: e.kind,
    props: cloneRecord(e.props),
  };
}

function cloneShape(s: DiagramShape): DiagramShape {
  return {
    id: s.id,
    type: s.type,
    label: s.label,
    position: { x: cleanZero(s.position.x), y: cleanZero(s.position.y) },
    size: { width: s.size.width, height: s.size.height },
    ...(s.tone !== undefined ? { tone: s.tone } : {}),
  };
}

function toPascalBase(raw: string): string {
  if (PASCAL_CASE.test(raw)) return raw;
  const parts = raw
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1));
  const joined = parts.join("");
  if (joined && PASCAL_CASE.test(joined)) return joined;
  return joined ? `Node${joined}` : "Node";
}

/**
 * Produces a unique PascalCase name that never collides with `taken`.
 * Stripping a trailing number ensures chains like `Orders` -> `Orders2` -> `Orders3` rather than `Orders22`.
 */
function uniquePascalName(rawName: string, taken: ReadonlySet<string>): string {
  const initial = toPascalBase(rawName);
  if (!taken.has(initial)) return initial;

  const numbered = /^([A-Z][A-Za-z0-9]*?)(\d+)$/.exec(initial);
  let base = initial;
  let start = 2;
  if (numbered) {
    const parsed = Number(numbered[2]);
    if (Number.isSafeInteger(parsed)) {
      base = numbered[1]!;
      start = Math.max(2, parsed + 1);
    }
  }
  for (let i = start; ; i++) {
    const candidate = `${base}${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function nextFreshShapeId(taken: Set<string>): string {
  for (let i = 1; ; i++) {
    const id = `s${i}`;
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
}

/**
 * Copies the managed nodes, internal edges, and diagram shapes identified by `ids`.
 * Custom/unmanaged nodes are never copied and are reported in `skipped`.
 */
export function copySelection(graph: Graph, ids: string[]): Clipboard {
  const wanted = new Set(ids);
  const nodes: Node[] = [];
  const skipped: string[] = [];
  const copiedNodeIds = new Set<string>();

  for (const n of graph.nodes) {
    if (!wanted.has(n.id)) continue;
    if (!n.managed || n.kind === CUSTOM_KIND) {
      skipped.push(n.id);
      continue;
    }
    nodes.push(cloneNode(n));
    copiedNodeIds.add(n.id);
  }

  const edges: Edge[] = [];
  for (const e of graph.edges) {
    if (copiedNodeIds.has(e.from) && copiedNodeIds.has(e.to)) {
      edges.push(cloneEdge(e));
    }
  }

  const shapes: DiagramShape[] = [];
  for (const sh of diagramOf(graph).shapes) {
    if (wanted.has(sh.id)) shapes.push(cloneShape(sh));
  }

  return { nodes, edges, shapes, skipped };
}

/**
 * Pastes a clipboard snapshot into `graph` shifted by `offset`, without mutating `graph` or `clip`.
 * Nodes get fresh ids, unique PascalCase names, dropped `varName`, and deep-copied props.
 * Route edges are dropped and reported in `warnings` rather than duplicated with colliding routes.
 * Pasted shapes get fresh ids, and group memberships are not carried over.
 */
export function pasteSelection(graph: Graph, clip: Clipboard, offset: Point): PasteResult {
  const dx = Number.isFinite(offset.x) ? offset.x : 0;
  const dy = Number.isFinite(offset.y) ? offset.y : 0;
  const clipNodes = Array.isArray(clip.nodes) ? clip.nodes : [];
  const clipEdges = Array.isArray(clip.edges) ? clip.edges : [];
  const clipShapes = Array.isArray(clip.shapes) ? clip.shapes : [];

  const nextNodes: Node[] = [...graph.nodes];
  const takenNames = new Set(graph.nodes.map((n) => n.name));
  const takenPaths = new Set(
    graph.nodes.flatMap((n) => (typeof n.props.path === "string" ? [n.props.path] : [])),
  );
  const idMap = new Map<string, string>();
  const newIds: string[] = [];
  const warnings: string[] = [];

  for (const src of clipNodes) {
    if (!src.managed || src.kind === CUSTOM_KIND) {
      warnings.push(`Skipped unmanaged node "${src.name || src.id}".`);
      continue;
    }
    const id = nextNodeId({ ...graph, nodes: nextNodes });
    const name = uniquePascalName(src.name, takenNames);
    takenNames.add(name);
    const props = cloneRecord(src.props);
    // A website lives in its own project folder; a copy that kept the original's would overwrite it. Give it its own.
    if (typeof props.path === "string") {
      const kebab = name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
      let path = `packages/${kebab}`;
      for (let i = 2; takenPaths.has(path); i++) path = `packages/${kebab}-${i}`;
      takenPaths.add(path);
      props.path = path;
    }
    const pasted: Node = {
      id,
      kind: src.kind,
      name,
      // `varName` is derived from `name` and omitted so the pasted copy gets its own variable.
      props,
      position: {
        x: cleanZero(src.position.x + dx),
        y: cleanZero(src.position.y + dy),
      },
      managed: true,
      ...(src.link !== undefined
        ? {
            link: {
              outputs: [...src.link.outputs],
              ...(src.link.include !== undefined ? { include: src.link.include } : {}),
            },
          }
        : {}),
    };
    nextNodes.push(pasted);
    idMap.set(src.id, id);
    newIds.push(id);
  }

  const existingEdgeIds = new Set(graph.edges.map((e) => e.id));
  const nextEdges: Edge[] = [...graph.edges];
  for (const src of clipEdges) {
    const from = idMap.get(src.from);
    const to = idMap.get(src.to);
    if (!from || !to) continue;
    if (src.kind === "route") {
      // Keeping the route string verbatim would collide when two functions share a route; drop and report.
      const route =
        typeof src.props?.route === "string" ? src.props.route : String(src.props?.route ?? "");
      warnings.push(
        `Dropped route edge ${route ? `"${route}" ` : ""}(${src.from} -> ${src.to}) on paste.`,
      );
      continue;
    }
    const edge = makeEdge({
      kind: src.kind,
      from,
      to,
      props: cloneRecord(src.props),
    });
    if (!existingEdgeIds.has(edge.id)) {
      existingEdgeIds.add(edge.id);
      nextEdges.push(edge);
    }
  }

  let nextDiagram = graph.diagram;
  if (clipShapes.length > 0) {
    const existingDiagram = diagramOf(graph);
    const takenShapeIds = new Set([
      ...existingDiagram.shapes.map((s) => s.id),
      ...nextNodes.map((n) => n.id),
    ]);
    const pastedShapes: DiagramShape[] = [];
    for (const sh of clipShapes) {
      const id = nextFreshShapeId(takenShapeIds);
      pastedShapes.push({
        id,
        type: sh.type,
        label: sh.label,
        position: {
          x: cleanZero(sh.position.x + dx),
          y: cleanZero(sh.position.y + dy),
        },
        size: { width: sh.size.width, height: sh.size.height },
        ...(sh.tone !== undefined ? { tone: sh.tone } : {}),
      });
      newIds.push(id);
    }
    nextDiagram = {
      ...existingDiagram,
      shapes: [...existingDiagram.shapes, ...pastedShapes],
      members: { ...existingDiagram.members },
      steps: { ...existingDiagram.steps },
    };
  }

  if (newIds.length === 0) {
    return { graph, newIds, warnings };
  }

  const nextGraph: Graph = {
    ...graph,
    app: { ...graph.app },
    nodes: nextNodes,
    edges: nextEdges,
    ...(nextDiagram !== undefined ? { diagram: nextDiagram } : {}),
  };
  return { graph: nextGraph, newIds, warnings };
}
