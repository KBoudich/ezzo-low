import { type Edge, type Graph, makeEdge, type Node, nextNodeId, varOf } from "@ezzo-low/graph";

import { components, rulesFor } from "./index";

/**
 * What a component cannot exist without, read from the catalog: its required properties that refer to another
 * component (a Service's cluster, a Cluster's or a database's vpc). Not kept by hand, so a new SST component with a
 * required reference is covered without anyone remembering it.
 */
export function requiredRefs(kind: string): { prop: string; target: string }[] {
  const e = components.get(kind);
  if (!e) return [];
  return rulesFor(kind).flatMap((r) => {
    if (r.syntax !== "inline-ref" || r.to.length !== 1) return [];
    const prop = e.props.find((p) => p.name === r.prop);
    return prop && !prop.optional ? [{ prop: r.prop, target: r.to[0]! }] : [];
  });
}

/** Does this kind need a Vpc, directly or through the cluster it runs in? */
export function needsVpcKind(kind: string): boolean {
  const refs = requiredRefs(kind);
  return refs.some((r) => r.target === "aws.Vpc" || needsVpcKind(r.target));
}

export type Prerequisite = { node: Node; reason: string } | { edge: Edge; reason: string };

/** Plan the missing component references without changing the input graph. */
export function missingPrerequisites(graph: Graph): Prerequisite[] {
  const nodes = [...graph.nodes];
  const edges = [...graph.edges];
  const additions: Prerequisite[] = [];
  const create = (kind: string, base: string): Node => {
    const variables = new Set(nodes.map(varOf));
    const names = new Set(nodes.map((n) => n.name));
    let name = base;
    for (let i = 2; names.has(name) || variables.has(varOf({ name })); i++) name = `${base}${i}`;
    const node: Node = {
      id: nextNodeId({ ...graph, nodes }),
      kind,
      name,
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    };
    nodes.push(node);
    additions.push({ node, reason: `${kind} is needed by components in this graph.` });
    return node;
  };
  const ensure = (node: Node, prop: string, kind: string, base: string) => {
    // A literal/custom expression or an existing ref already supplies this property.
    if (
      node.props[prop] !== undefined ||
      edges.some((e) => e.from === node.id && e.kind === "ref" && e.props.prop === prop)
    )
      return;
    const target = nodes.find((n) => n.kind === kind) ?? create(kind, base);
    const edge = makeEdge({ from: node.id, to: target.id, kind: "ref", props: { prop } });
    edges.push(edge);
    additions.push({ edge, reason: `${node.name} requires ${prop} (${kind}).` });
  };
  // A reference can need another reference (Service -> Cluster -> Vpc), so repeat until nothing more is added.
  for (let round = 0; round < 4; round++) {
    const before = additions.length;
    for (const node of [...nodes])
      if (node.managed)
        for (const { prop, target } of requiredRefs(node.kind))
          ensure(node, prop, target, `App${target.split(".")[1]}`);
    if (additions.length === before) break;
  }
  return additions;
}

/** Return a new graph containing the planned prerequisites. */
export function addPrerequisites(graph: Graph): Graph {
  const additions = missingPrerequisites(graph);
  return {
    ...graph,
    nodes: [...graph.nodes, ...additions.flatMap((a) => ("node" in a ? [a.node] : []))],
    edges: [...graph.edges, ...additions.flatMap((a) => ("edge" in a ? [a.edge] : []))],
  };
}
