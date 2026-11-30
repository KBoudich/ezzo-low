import { type Edge, type Graph, makeEdge, type Node, nextNodeId, varOf } from "@ezzo-low/graph";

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
  // Services can create a cluster; process clusters afterwards so it receives a VPC too.
  for (const node of [...nodes])
    if (node.managed && node.kind === "aws.Service")
      ensure(node, "cluster", "aws.Cluster", "AppCluster");
  for (const node of [...nodes])
    if (node.managed && ["aws.Cluster", "aws.Alb", "aws.Redis"].includes(node.kind))
      ensure(node, "vpc", "aws.Vpc", "AppVpc");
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
