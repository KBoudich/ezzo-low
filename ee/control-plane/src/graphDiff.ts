import {
  type Edge,
  type Graph,
  type Node,
  normalize,
  pruneDiagram,
  pruneFinOps,
  type SecurityWaiver,
} from "@ezzo-low/graph";

export interface PropChange {
  key: string;
  before: unknown;
  after: unknown;
}

export interface NodeDiff {
  id: string;
  name: string;
  kind: string;
  nameChanged?: { before: string; after: string };
  kindChanged?: { before: string; after: string };
  positionChanged?: { before: { x: number; y: number }; after: { x: number; y: number } };
  linkChanged?: { before: Node["link"]; after: Node["link"] };
  propsChanged: PropChange[];
}

export interface EdgeDiff {
  id: string;
  from: string;
  to: string;
  kind: Edge["kind"];
  propsChanged: PropChange[];
}

export interface GraphDiff {
  nodesAdded: Node[];
  nodesRemoved: Node[];
  nodesModified: NodeDiff[];
  edgesAdded: Edge[];
  edgesRemoved: Edge[];
  edgesModified: EdgeDiff[];
  waiversAdded: SecurityWaiver[];
  waiversRemoved: SecurityWaiver[];
  iamIncludeChangedNodeIds: string[];
}

export interface MergeConflict {
  kind: "node_prop" | "node_field" | "node_delete_modify" | "edge_prop" | "edge_dangling";
  targetId: string;
  field?: string;
  baseValue?: unknown;
  mainValue?: unknown;
  proposalValue?: unknown;
  message: string;
}

export interface ThreeWayMergeResult {
  ok: boolean;
  merged?: Graph;
  conflicts: MergeConflict[];
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

function same(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

/** Deterministic SHA-256 hex digest of a normalized `Graph` for stale-approval detection. */
export async function graphHash(graph: Graph): Promise<string> {
  const canonical = stableStringify(normalize(graph));
  const bytes = new TextEncoder().encode(canonical);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function diffProps(before: Record<string, unknown>, after: Record<string, unknown>): PropChange[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changes: PropChange[] = [];
  for (const key of Array.from(keys).sort()) {
    if (!same(before[key], after[key])) {
      changes.push({ key, before: before[key], after: after[key] });
    }
  }
  return changes;
}

function waiverKey(w: SecurityWaiver): string {
  return `${w.target}::${w.code}`;
}

/** Computes a semantic, node/edge/prop/waiver-level diff between `base` and `target`. */
export function diffGraphs(base: Graph, target: Graph): GraphDiff {
  const baseNodes = new Map(base.nodes.map((n) => [n.id, n]));
  const targetNodes = new Map(target.nodes.map((n) => [n.id, n]));

  const nodesAdded: Node[] = [];
  const nodesRemoved: Node[] = [];
  const nodesModified: NodeDiff[] = [];
  const iamIncludeChangedNodeIds: string[] = [];

  for (const [id, node] of targetNodes) {
    const prev = baseNodes.get(id);
    if (!prev) {
      nodesAdded.push(node);
      if (node.link?.include) iamIncludeChangedNodeIds.push(id);
      continue;
    }
    const propsChanged = diffProps(prev.props, node.props);
    const nameChanged =
      prev.name !== node.name ? { before: prev.name, after: node.name } : undefined;
    const kindChanged =
      prev.kind !== node.kind ? { before: prev.kind, after: node.kind } : undefined;
    const positionChanged =
      prev.position.x !== node.position.x || prev.position.y !== node.position.y
        ? { before: prev.position, after: node.position }
        : undefined;
    const linkChanged = !same(prev.link, node.link)
      ? { before: prev.link, after: node.link }
      : undefined;

    if (prev.link?.include !== node.link?.include) {
      iamIncludeChangedNodeIds.push(id);
    }

    if (propsChanged.length > 0 || nameChanged || kindChanged || positionChanged || linkChanged) {
      nodesModified.push({
        id,
        name: node.name,
        kind: node.kind,
        ...(nameChanged ? { nameChanged } : {}),
        ...(kindChanged ? { kindChanged } : {}),
        ...(positionChanged ? { positionChanged } : {}),
        ...(linkChanged ? { linkChanged } : {}),
        propsChanged,
      });
    }
  }

  for (const [id, node] of baseNodes) {
    if (!targetNodes.has(id)) nodesRemoved.push(node);
  }

  const baseEdges = new Map(base.edges.map((e) => [e.id, e]));
  const targetEdges = new Map(target.edges.map((e) => [e.id, e]));
  const edgesAdded: Edge[] = [];
  const edgesRemoved: Edge[] = [];
  const edgesModified: EdgeDiff[] = [];

  for (const [id, edge] of targetEdges) {
    const prev = baseEdges.get(id);
    if (!prev) {
      edgesAdded.push(edge);
      continue;
    }
    const propsChanged = diffProps(prev.props, edge.props);
    if (propsChanged.length > 0) {
      edgesModified.push({
        id,
        from: edge.from,
        to: edge.to,
        kind: edge.kind,
        propsChanged,
      });
    }
  }
  for (const [id, edge] of baseEdges) {
    if (!targetEdges.has(id)) edgesRemoved.push(edge);
  }

  const baseWaivers = new Map((base.security?.waivers ?? []).map((w) => [waiverKey(w), w]));
  const targetWaivers = new Map((target.security?.waivers ?? []).map((w) => [waiverKey(w), w]));
  const waiversAdded: SecurityWaiver[] = [];
  const waiversRemoved: SecurityWaiver[] = [];
  for (const [k, w] of targetWaivers) {
    if (!baseWaivers.has(k) || !same(baseWaivers.get(k), w)) waiversAdded.push(w);
  }
  for (const [k, w] of baseWaivers) {
    if (!targetWaivers.has(k)) waiversRemoved.push(w);
  }

  return {
    nodesAdded,
    nodesRemoved,
    nodesModified,
    edgesAdded,
    edgesRemoved,
    edgesModified,
    waiversAdded,
    waiversRemoved,
    iamIncludeChangedNodeIds,
  };
}

function mergeRecord(
  base: Record<string, unknown>,
  main: Record<string, unknown>,
  proposal: Record<string, unknown>,
  targetId: string,
  kind: "node_prop" | "edge_prop",
  conflicts: MergeConflict[],
): Record<string, unknown> {
  const keys = new Set([...Object.keys(base), ...Object.keys(main), ...Object.keys(proposal)]);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const b = base[key];
    const m = main[key];
    const p = proposal[key];
    if (same(m, p)) {
      if (m !== undefined) out[key] = structuredClone(m);
    } else if (same(b, m)) {
      if (p !== undefined) out[key] = structuredClone(p);
    } else if (same(b, p)) {
      if (m !== undefined) out[key] = structuredClone(m);
    } else {
      conflicts.push({
        kind,
        targetId,
        field: key,
        baseValue: b,
        mainValue: m,
        proposalValue: p,
        message: `Both main and proposal changed ${kind === "node_prop" ? "node" : "edge"} "${targetId}" prop "${key}" to different values.`,
      });
      if (m !== undefined) out[key] = structuredClone(m);
    }
  }
  return out;
}

/**
 * Three-way semantic merge (`base`, `main`, `proposal`) at `(nodeId, field/propKey)` and
 * `(edgeId, propKey)` granularity. Non-overlapping edits auto-merge cleanly; overlapping
 * mutations or delete-vs-modify races return structured conflicts.
 */
export function threeWayMergeGraph(base: Graph, main: Graph, proposal: Graph): ThreeWayMergeResult {
  const conflicts: MergeConflict[] = [];
  const baseNodes = new Map(base.nodes.map((n) => [n.id, n]));
  const mainNodes = new Map(main.nodes.map((n) => [n.id, n]));
  const propNodes = new Map(proposal.nodes.map((n) => [n.id, n]));

  const allNodeIds = new Set([...baseNodes.keys(), ...mainNodes.keys(), ...propNodes.keys()]);
  const mergedNodes: Node[] = [];

  for (const id of allNodeIds) {
    const b = baseNodes.get(id);
    const m = mainNodes.get(id);
    const p = propNodes.get(id);

    // Added only in proposal
    if (!b && !m && p) {
      mergedNodes.push(structuredClone(p));
      continue;
    }
    // Added only in main
    if (!b && m && !p) {
      mergedNodes.push(structuredClone(m));
      continue;
    }
    // Added in both with same ID
    if (!b && m && p) {
      if (same(m, p)) {
        mergedNodes.push(structuredClone(m));
      } else {
        conflicts.push({
          kind: "node_field",
          targetId: id,
          mainValue: m,
          proposalValue: p,
          message: `Both main and proposal created distinct nodes with id "${id}".`,
        });
      }
      continue;
    }
    // Deleted in both
    if (b && !m && !p) continue;
    // Deleted in main, present in proposal
    if (b && !m && p) {
      if (!same(b, p)) {
        conflicts.push({
          kind: "node_delete_modify",
          targetId: id,
          baseValue: b,
          proposalValue: p,
          message: `Node "${b.name}" (${id}) was deleted on main but modified in the proposal.`,
        });
      }
      continue;
    }
    // Deleted in proposal, present in main
    if (b && m && !p) {
      if (!same(b, m)) {
        conflicts.push({
          kind: "node_delete_modify",
          targetId: id,
          baseValue: b,
          mainValue: m,
          message: `Node "${b.name}" (${id}) was modified on main but deleted in the proposal.`,
        });
      }
      continue;
    }

    // Present in all three: merge field-by-field and prop-by-prop
    if (b && m && p) {
      const mergeScalar = <T>(field: string, bv: T, mv: T, pv: T): T => {
        if (same(mv, pv)) return structuredClone(mv);
        if (same(bv, mv)) return structuredClone(pv);
        if (same(bv, pv)) return structuredClone(mv);
        conflicts.push({
          kind: "node_field",
          targetId: id,
          field,
          baseValue: bv,
          mainValue: mv,
          proposalValue: pv,
          message: `Both main and proposal changed node "${m.name}" (${id}) field "${field}".`,
        });
        return structuredClone(mv);
      };

      const mergedProps = mergeRecord(b.props, m.props, p.props, id, "node_prop", conflicts);
      const mergedNode: Node = {
        id,
        kind: mergeScalar("kind", b.kind, m.kind, p.kind),
        name: mergeScalar("name", b.name, m.name, p.name),
        props: mergedProps,
        position: same(b.position, m.position)
          ? structuredClone(p.position)
          : structuredClone(m.position),
        managed: mergeScalar("managed", b.managed, m.managed, p.managed),
      };
      const varName = mergeScalar("varName", b.varName, m.varName, p.varName);
      if (varName !== undefined) mergedNode.varName = varName;
      const source = mergeScalar("source", b.source, m.source, p.source);
      if (source !== undefined) mergedNode.source = source;
      const link = mergeScalar("link", b.link, m.link, p.link);
      if (link !== undefined) mergedNode.link = link;

      mergedNodes.push(mergedNode);
    }
  }

  const survivingNodeIds = new Set(mergedNodes.map((n) => n.id));
  const baseEdges = new Map(base.edges.map((e) => [e.id, e]));
  const mainEdges = new Map(main.edges.map((e) => [e.id, e]));
  const propEdges = new Map(proposal.edges.map((e) => [e.id, e]));
  const allEdgeIds = new Set([...baseEdges.keys(), ...mainEdges.keys(), ...propEdges.keys()]);
  const mergedEdges: Edge[] = [];

  for (const id of allEdgeIds) {
    const b = baseEdges.get(id);
    const m = mainEdges.get(id);
    const p = propEdges.get(id);

    let candidate: Edge | null = null;
    if (!b && !m && p) candidate = structuredClone(p);
    else if (!b && m && !p) candidate = structuredClone(m);
    else if (!b && m && p) candidate = structuredClone(same(m, p) ? m : p);
    else if (b && m && p) {
      candidate = {
        ...structuredClone(m),
        props: mergeRecord(b.props, m.props, p.props, id, "edge_prop", conflicts),
      };
    }

    if (candidate) {
      if (!survivingNodeIds.has(candidate.from) || !survivingNodeIds.has(candidate.to)) {
        conflicts.push({
          kind: "edge_dangling",
          targetId: id,
          proposalValue: candidate,
          message: `Edge "${id}" references a node deleted by the other branch.`,
        });
      } else {
        mergedEdges.push(candidate);
      }
    }
  }

  // Merge waivers by (target, code) key: union of additions minus explicit removals
  const baseW = new Map((base.security?.waivers ?? []).map((w) => [waiverKey(w), w]));
  const mainW = new Map((main.security?.waivers ?? []).map((w) => [waiverKey(w), w]));
  const propW = new Map((proposal.security?.waivers ?? []).map((w) => [waiverKey(w), w]));
  const mergedWaivers: SecurityWaiver[] = [];
  for (const k of new Set([...mainW.keys(), ...propW.keys()])) {
    const b = baseW.get(k);
    const m = mainW.get(k);
    const p = propW.get(k);
    if (m && p) mergedWaivers.push(structuredClone(same(b, m) ? p : m));
    else if (m && !b) mergedWaivers.push(structuredClone(m));
    else if (p && !b) mergedWaivers.push(structuredClone(p));
  }

  if (conflicts.length > 0) {
    return { ok: false, conflicts };
  }

  const nextGraph: Graph = pruneFinOps(
    pruneDiagram({
      version: 1,
      app: same(base.app, main.app) ? structuredClone(proposal.app) : structuredClone(main.app),
      nodes: mergedNodes,
      edges: mergedEdges,
      ...(same(base.diagram, main.diagram)
        ? proposal.diagram
          ? { diagram: structuredClone(proposal.diagram) }
          : {}
        : main.diagram
          ? { diagram: structuredClone(main.diagram) }
          : {}),
      ...(mergedWaivers.length > 0 ? { security: { waivers: mergedWaivers } } : {}),
      ...(same(base.finops, main.finops)
        ? proposal.finops
          ? { finops: structuredClone(proposal.finops) }
          : {}
        : main.finops
          ? { finops: structuredClone(main.finops) }
          : {}),
    }),
  );

  return { ok: true, merged: nextGraph, conflicts: [] };
}
