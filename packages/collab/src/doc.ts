import { type Edge, type Files, Graph, type Node } from "@ezzo-low/graph";
import * as Y from "yjs";

export const GRAPH_KEY = "graph";
export const FILES_KEY = "files";

/** Root Y.Map holding the shared graph (`app`, `nodes`, `edges`). */
export function graphMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>(GRAPH_KEY);
}

/** Root Y.Map<string, Y.Text> holding project files keyed by relative path. */
export function filesMap(doc: Y.Doc): Y.Map<Y.Text> {
  return doc.getMap<Y.Text>(FILES_KEY);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

function syncRecordToYMap(target: Y.Map<unknown>, next: Record<string, unknown>): void {
  for (const existingKey of Array.from(target.keys())) {
    if (!(existingKey in next)) {
      target.delete(existingKey);
    }
  }
  for (const [key, value] of Object.entries(next)) {
    if (!target.has(key) || !sameJson(target.get(key), value)) {
      target.set(key, cloneValue(value));
    }
  }
}

function readYMapToRecord(source: unknown): Record<string, unknown> {
  if (source instanceof Y.Map) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of source.entries()) {
      out[key] = cloneValue(value);
    }
    return out;
  }
  if (source && typeof source === "object") {
    return cloneValue(source as Record<string, unknown>);
  }
  return {};
}

function writeNodeToYMap(nodeMap: Y.Map<unknown>, node: Node): void {
  if (nodeMap.get("id") !== node.id) nodeMap.set("id", node.id);
  if (nodeMap.get("kind") !== node.kind) nodeMap.set("kind", node.kind);
  if (nodeMap.get("name") !== node.name) nodeMap.set("name", node.name);

  if (node.varName !== undefined) {
    if (nodeMap.get("varName") !== node.varName) nodeMap.set("varName", node.varName);
  } else if (nodeMap.has("varName")) {
    nodeMap.delete("varName");
  }

  let propsMap = nodeMap.get("props");
  if (!(propsMap instanceof Y.Map)) {
    propsMap = new Y.Map<unknown>();
    nodeMap.set("props", propsMap);
  }
  syncRecordToYMap(propsMap as Y.Map<unknown>, node.props);

  const pos = nodeMap.get("position") as { x?: number; y?: number } | undefined;
  if (!pos || pos.x !== node.position.x || pos.y !== node.position.y) {
    nodeMap.set("position", { x: node.position.x, y: node.position.y });
  }

  if (nodeMap.get("managed") !== node.managed) nodeMap.set("managed", node.managed);

  if (node.source !== undefined) {
    if (nodeMap.get("source") !== node.source) nodeMap.set("source", node.source);
  } else if (nodeMap.has("source")) {
    nodeMap.delete("source");
  }
}

function readNodeFromYMap(nodeMap: Y.Map<unknown>): Node {
  const rawPos = nodeMap.get("position") as { x: number; y: number } | undefined;
  const node: Node = {
    id: String(nodeMap.get("id")),
    kind: String(nodeMap.get("kind")),
    name: String(nodeMap.get("name")),
    props: readYMapToRecord(nodeMap.get("props")),
    position: {
      x: Number(rawPos?.x ?? 0),
      y: Number(rawPos?.y ?? 0),
    },
    managed: Boolean(nodeMap.get("managed")),
  };
  const varName = nodeMap.get("varName");
  if (typeof varName === "string") node.varName = varName;
  const source = nodeMap.get("source");
  if (typeof source === "string") node.source = source;
  return node;
}

function writeEdgeToYMap(edgeMap: Y.Map<unknown>, edge: Edge): void {
  if (edgeMap.get("id") !== edge.id) edgeMap.set("id", edge.id);
  if (edgeMap.get("from") !== edge.from) edgeMap.set("from", edge.from);
  if (edgeMap.get("to") !== edge.to) edgeMap.set("to", edge.to);
  if (edgeMap.get("kind") !== edge.kind) edgeMap.set("kind", edge.kind);

  let propsMap = edgeMap.get("props");
  if (!(propsMap instanceof Y.Map)) {
    propsMap = new Y.Map<unknown>();
    edgeMap.set("props", propsMap);
  }
  syncRecordToYMap(propsMap as Y.Map<unknown>, edge.props);
}

function readEdgeFromYMap(edgeMap: Y.Map<unknown>): Edge {
  return {
    id: String(edgeMap.get("id")),
    from: String(edgeMap.get("from")),
    to: String(edgeMap.get("to")),
    kind: String(edgeMap.get("kind")) as Edge["kind"],
    props: readYMapToRecord(edgeMap.get("props")),
  };
}

function ensureNodesMap(root: Y.Map<unknown>): Y.Map<Y.Map<unknown>> {
  let nodes = root.get("nodes");
  if (!(nodes instanceof Y.Map)) {
    nodes = new Y.Map<Y.Map<unknown>>();
    root.set("nodes", nodes);
  }
  return nodes as Y.Map<Y.Map<unknown>>;
}

function ensureEdgesMap(root: Y.Map<unknown>): Y.Map<Y.Map<unknown>> {
  let edges = root.get("edges");
  if (!(edges instanceof Y.Map)) {
    edges = new Y.Map<Y.Map<unknown>>();
    root.set("edges", edges);
  }
  return edges as Y.Map<Y.Map<unknown>>;
}

/**
 * Loads a `Graph` into `doc`'s graph Y.Map, keying nodes and edges by id
 * and updating only changed fields so concurrent component edits merge cleanly.
 */
export function loadGraph(doc: Y.Doc, graph: Graph): void {
  const parsed = Graph.parse(graph);
  doc.transact(() => {
    const root = graphMap(doc);
    if (root.get("version") !== 1) root.set("version", 1);
    // Waivers are people's decisions about the graph; they travel with it.
    if (parsed.security) {
      if (!sameJson(root.get("security"), parsed.security))
        root.set("security", cloneValue(parsed.security));
    } else if (root.has("security")) root.delete("security");

    let appMap = root.get("app");
    if (!(appMap instanceof Y.Map)) {
      appMap = new Y.Map<unknown>();
      root.set("app", appMap);
    }
    const app = appMap as Y.Map<unknown>;
    if (app.get("name") !== parsed.app.name) app.set("name", parsed.app.name);
    if (app.get("region") !== parsed.app.region) app.set("region", parsed.app.region);

    const nodes = ensureNodesMap(root);
    const nextNodeIds = new Set(parsed.nodes.map((n) => n.id));
    for (const id of Array.from(nodes.keys())) {
      if (!nextNodeIds.has(id)) nodes.delete(id);
    }
    for (const node of parsed.nodes) {
      let nodeMap = nodes.get(node.id);
      if (!(nodeMap instanceof Y.Map)) {
        nodeMap = new Y.Map<unknown>();
        nodes.set(node.id, nodeMap);
      }
      writeNodeToYMap(nodeMap, node);
    }

    const edges = ensureEdgesMap(root);
    const nextEdgeIds = new Set(parsed.edges.map((e) => e.id));
    for (const id of Array.from(edges.keys())) {
      if (!nextEdgeIds.has(id)) edges.delete(id);
    }
    for (const edge of parsed.edges) {
      let edgeMap = edges.get(edge.id);
      if (!(edgeMap instanceof Y.Map)) {
        edgeMap = new Y.Map<unknown>();
        edges.set(edge.id, edgeMap);
      }
      writeEdgeToYMap(edgeMap, edge);
    }
  });
}

/** Reads and validates a `Graph` from `doc`'s graph Y.Map. */
export function readGraph(doc: Y.Doc): Graph {
  const root = graphMap(doc);
  const appMap = root.get("app");
  const name =
    appMap instanceof Y.Map && typeof appMap.get("name") === "string"
      ? String(appMap.get("name"))
      : "my-app";
  const region =
    appMap instanceof Y.Map && typeof appMap.get("region") === "string"
      ? String(appMap.get("region"))
      : "eu-west-1";

  const nodes: Node[] = [];
  const nodesMap = root.get("nodes");
  if (nodesMap instanceof Y.Map) {
    for (const value of nodesMap.values()) {
      if (value instanceof Y.Map) {
        nodes.push(readNodeFromYMap(value));
      }
    }
  }

  const edges: Edge[] = [];
  const edgesMap = root.get("edges");
  if (edgesMap instanceof Y.Map) {
    for (const value of edgesMap.values()) {
      if (value instanceof Y.Map) {
        edges.push(readEdgeFromYMap(value));
      }
    }
  }

  return Graph.parse({
    version: 1,
    app: { name, region },
    nodes,
    edges,
    ...(root.get("security") ? { security: cloneValue(root.get("security")) } : {}),
  });
}

/** Moves a single node by id without touching any other fields or nodes. */
export function moveNode(doc: Y.Doc, nodeId: string, position: { x: number; y: number }): void {
  doc.transact(() => {
    const nodes = ensureNodesMap(graphMap(doc));
    const nodeMap = nodes.get(nodeId);
    if (!(nodeMap instanceof Y.Map)) {
      throw new Error(`Node not found: ${nodeId}`);
    }
    nodeMap.set("position", { x: position.x, y: position.y });
  });
}

/** Sets a single prop on a node by id without touching other props or nodes. */
export function setNodeProp(doc: Y.Doc, nodeId: string, prop: string, value: unknown): void {
  doc.transact(() => {
    const nodes = ensureNodesMap(graphMap(doc));
    const nodeMap = nodes.get(nodeId);
    if (!(nodeMap instanceof Y.Map)) {
      throw new Error(`Node not found: ${nodeId}`);
    }
    let propsMap = nodeMap.get("props");
    if (!(propsMap instanceof Y.Map)) {
      propsMap = new Y.Map<unknown>();
      nodeMap.set("props", propsMap);
    }
    if (value === undefined) {
      (propsMap as Y.Map<unknown>).delete(prop);
    } else {
      (propsMap as Y.Map<unknown>).set(prop, cloneValue(value));
    }
  });
}

/** Upserts a single node in the graph Y.Map. */
export function putNode(doc: Y.Doc, node: Node): void {
  doc.transact(() => {
    const nodes = ensureNodesMap(graphMap(doc));
    let nodeMap = nodes.get(node.id);
    if (!(nodeMap instanceof Y.Map)) {
      nodeMap = new Y.Map<unknown>();
      nodes.set(node.id, nodeMap);
    }
    writeNodeToYMap(nodeMap, node);
  });
}

/** Removes a node and any incident edges from the graph Y.Map. */
export function removeNode(doc: Y.Doc, nodeId: string): void {
  doc.transact(() => {
    const root = graphMap(doc);
    const nodes = ensureNodesMap(root);
    nodes.delete(nodeId);
    const edges = ensureEdgesMap(root);
    for (const [edgeId, edgeMap] of Array.from(edges.entries())) {
      if (
        edgeMap instanceof Y.Map &&
        (edgeMap.get("from") === nodeId || edgeMap.get("to") === nodeId)
      ) {
        edges.delete(edgeId);
      }
    }
  });
}

/** Upserts a single edge in the graph Y.Map. */
export function putEdge(doc: Y.Doc, edge: Edge): void {
  doc.transact(() => {
    const edges = ensureEdgesMap(graphMap(doc));
    let edgeMap = edges.get(edge.id);
    if (!(edgeMap instanceof Y.Map)) {
      edgeMap = new Y.Map<unknown>();
      edges.set(edge.id, edgeMap);
    }
    writeEdgeToYMap(edgeMap, edge);
  });
}

/** Removes a single edge by id from the graph Y.Map. */
export function removeEdge(doc: Y.Doc, edgeId: string): void {
  doc.transact(() => {
    const edges = ensureEdgesMap(graphMap(doc));
    edges.delete(edgeId);
  });
}

/** Gets or creates the collaborative `Y.Text` for a project file path. */
export function fileText(doc: Y.Doc, path: string): Y.Text {
  const files = filesMap(doc);
  let text = files.get(path);
  if (!(text instanceof Y.Text)) {
    text = new Y.Text();
    files.set(path, text);
  }
  return text;
}

/** Loads a `Files` map (`Record<string, string>`) into `doc`'s files `Y.Map<string, Y.Text>`. */
export function loadFiles(doc: Y.Doc, nextFiles: Files): void {
  doc.transact(() => {
    const files = filesMap(doc);
    for (const existingPath of Array.from(files.keys())) {
      if (!(existingPath in nextFiles)) {
        files.delete(existingPath);
      }
    }
    for (const [path, contents] of Object.entries(nextFiles)) {
      const existing = files.get(path);
      if (existing instanceof Y.Text) {
        const current = existing.toString();
        if (current !== contents) {
          existing.delete(0, existing.length);
          existing.insert(0, contents);
        }
      } else {
        files.set(path, new Y.Text(contents));
      }
    }
  });
}

/** Reads all project files out of `doc`'s files `Y.Map<string, Y.Text>`. */
export function readFiles(doc: Y.Doc): Files {
  const files = filesMap(doc);
  const out: Files = {};
  for (const [path, text] of files.entries()) {
    if (text instanceof Y.Text) {
      out[path] = text.toString();
    }
  }
  return out;
}
