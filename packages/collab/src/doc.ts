import {
  type Cloud,
  type Diagram,
  type DiagramShape,
  type Edge,
  type Files,
  type FinOpsConfig,
  Graph,
  type Node,
  type NodeUsageOverride,
  type ScalePreset,
  type UsageProfile,
} from "@ezzo-low/graph";
import * as Y from "yjs";

export const GRAPH_KEY = "graph";
export const FILES_KEY = "files";

/** Default transaction origin for local user edits, tracked by `createGraphUndoManager`. */
export const LOCAL_ORIGIN = Symbol("ezzo-collab-local");

/** Root Y.Map holding the shared graph (`app`, `nodes`, `edges`, `diagram`, `finops`, `security`). */
export function graphMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>(GRAPH_KEY);
}

/** Root Y.Map<string, Y.Text> holding project files keyed by relative path. */
export function filesMap(doc: Y.Doc): Y.Map<Y.Text> {
  return doc.getMap<Y.Text>(FILES_KEY);
}

/**
 * Creates a `Y.UndoManager` scoped to the local user's graph edits so `Cmd+Z` never undoes
 * concurrent edits made by remote peers.
 */
export function createGraphUndoManager(
  doc: Y.Doc,
  trackedOrigin: unknown = LOCAL_ORIGIN,
): Y.UndoManager {
  return new Y.UndoManager([graphMap(doc)], {
    trackedOrigins: new Set([trackedOrigin]),
  });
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

function ensureChildMap(parent: Y.Map<unknown>, key: string): Y.Map<unknown> {
  let child = parent.get(key);
  if (!(child instanceof Y.Map)) {
    child = new Y.Map<unknown>();
    parent.set(key, child);
  }
  return child as Y.Map<unknown>;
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

  const propsMap = ensureChildMap(nodeMap, "props");
  syncRecordToYMap(propsMap, node.props);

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

  if (node.link !== undefined) {
    if (!sameJson(nodeMap.get("link"), node.link)) {
      nodeMap.set("link", cloneValue(node.link));
    }
  } else if (nodeMap.has("link")) {
    nodeMap.delete("link");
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
  const link = nodeMap.get("link");
  if (link && typeof link === "object") {
    node.link = cloneValue(link as NonNullable<Node["link"]>);
  }
  return node;
}

function writeEdgeToYMap(edgeMap: Y.Map<unknown>, edge: Edge): void {
  if (edgeMap.get("id") !== edge.id) edgeMap.set("id", edge.id);
  if (edgeMap.get("from") !== edge.from) edgeMap.set("from", edge.from);
  if (edgeMap.get("to") !== edge.to) edgeMap.set("to", edge.to);
  if (edgeMap.get("kind") !== edge.kind) edgeMap.set("kind", edge.kind);

  const propsMap = ensureChildMap(edgeMap, "props");
  syncRecordToYMap(propsMap, edge.props);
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

function writeDiagramToYMap(root: Y.Map<unknown>, diagram: Diagram | undefined): void {
  if (!diagram) {
    if (root.has("diagram")) root.delete("diagram");
    return;
  }
  const diagMap = ensureChildMap(root, "diagram");

  const shapesMap = ensureChildMap(diagMap, "shapes");
  const nextShapeIds = new Set(diagram.shapes.map((s) => s.id));
  for (const id of Array.from(shapesMap.keys())) {
    if (!nextShapeIds.has(id)) shapesMap.delete(id);
  }
  for (const shape of diagram.shapes) {
    if (!shapesMap.has(shape.id) || !sameJson(shapesMap.get(shape.id), shape)) {
      shapesMap.set(shape.id, cloneValue(shape));
    }
  }

  const membersMap = ensureChildMap(diagMap, "members");
  syncRecordToYMap(membersMap, diagram.members);

  const stepsMap = ensureChildMap(diagMap, "steps");
  syncRecordToYMap(stepsMap, diagram.steps);

  if (diagram.title !== undefined) {
    if (diagMap.get("title") !== diagram.title) diagMap.set("title", diagram.title);
  } else if (diagMap.has("title")) {
    diagMap.delete("title");
  }
}

function readDiagramFromYMap(root: Y.Map<unknown>): Diagram | undefined {
  const diagMap = root.get("diagram");
  if (!(diagMap instanceof Y.Map)) return undefined;

  const shapes: DiagramShape[] = [];
  const shapesMap = diagMap.get("shapes");
  if (shapesMap instanceof Y.Map) {
    for (const val of shapesMap.values()) {
      if (val && typeof val === "object") shapes.push(cloneValue(val as DiagramShape));
    }
  }
  shapes.sort((a, b) => a.id.localeCompare(b.id));

  const members = readYMapToRecord(diagMap.get("members")) as Record<string, string>;
  const steps = readYMapToRecord(diagMap.get("steps")) as Record<string, number>;
  const title = diagMap.get("title");

  return {
    shapes,
    members,
    steps,
    ...(typeof title === "string" ? { title } : {}),
  };
}

function writeFinOpsToYMap(root: Y.Map<unknown>, finops: FinOpsConfig | undefined): void {
  if (!finops) {
    if (root.has("finops")) root.delete("finops");
    return;
  }
  const finopsMap = ensureChildMap(root, "finops");
  if (finopsMap.get("preset") !== finops.preset) finopsMap.set("preset", finops.preset);
  if (finopsMap.get("includeFreeTier") !== finops.includeFreeTier) {
    finopsMap.set("includeFreeTier", finops.includeFreeTier);
  }

  if (finops.custom !== undefined) {
    if (!sameJson(finopsMap.get("custom"), finops.custom)) {
      finopsMap.set("custom", cloneValue(finops.custom));
    }
  } else if (finopsMap.has("custom")) {
    finopsMap.delete("custom");
  }

  if (finops.monthlyBudgetUsd !== undefined) {
    if (finopsMap.get("monthlyBudgetUsd") !== finops.monthlyBudgetUsd) {
      finopsMap.set("monthlyBudgetUsd", finops.monthlyBudgetUsd);
    }
  } else if (finopsMap.has("monthlyBudgetUsd")) {
    finopsMap.delete("monthlyBudgetUsd");
  }

  const overridesMap = ensureChildMap(finopsMap, "overrides");
  syncRecordToYMap(overridesMap, finops.overrides);
}

function readFinOpsFromYMap(root: Y.Map<unknown>): FinOpsConfig | undefined {
  const finopsMap = root.get("finops");
  if (!(finopsMap instanceof Y.Map)) return undefined;

  const preset = (finopsMap.get("preset") as ScalePreset | undefined) ?? "startup";
  const includeFreeTier = Boolean(finopsMap.get("includeFreeTier"));
  const custom = finopsMap.get("custom") as UsageProfile | undefined;
  const monthlyBudgetUsd = finopsMap.get("monthlyBudgetUsd");
  const overrides = readYMapToRecord(finopsMap.get("overrides")) as Record<
    string,
    NodeUsageOverride
  >;

  return {
    preset,
    includeFreeTier,
    overrides,
    ...(custom && typeof custom === "object" ? { custom: cloneValue(custom) } : {}),
    ...(typeof monthlyBudgetUsd === "number" ? { monthlyBudgetUsd } : {}),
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
 * Loads a `Graph` into `doc`'s graph Y.Map, keying nodes, edges, diagram shapes, and FinOps overrides
 * by id and updating only changed fields so concurrent edits merge cleanly.
 */
export function loadGraph(doc: Y.Doc, graph: Graph, origin: unknown = LOCAL_ORIGIN): void {
  const parsed = Graph.parse(graph);
  doc.transact(() => {
    const root = graphMap(doc);
    if (root.get("version") !== 1) root.set("version", 1);

    // Waivers are people's decisions about the graph; they travel with it.
    if (parsed.security) {
      if (!sameJson(root.get("security"), parsed.security)) {
        root.set("security", cloneValue(parsed.security));
      }
    } else if (root.has("security")) {
      root.delete("security");
    }

    const app = ensureChildMap(root, "app");
    if (app.get("name") !== parsed.app.name) app.set("name", parsed.app.name);
    if (app.get("region") !== parsed.app.region) app.set("region", parsed.app.region);
    if (app.get("home") !== parsed.app.home) app.set("home", parsed.app.home);
    if (parsed.app.clouds !== undefined) {
      if (!sameJson(app.get("clouds"), parsed.app.clouds)) {
        app.set("clouds", cloneValue(parsed.app.clouds));
      }
    } else if (app.has("clouds")) {
      app.delete("clouds");
    }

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

    writeDiagramToYMap(root, parsed.diagram);
    writeFinOpsToYMap(root, parsed.finops);
  }, origin);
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
  const home =
    appMap instanceof Y.Map && (appMap.get("home") === "aws" || appMap.get("home") === "cloudflare")
      ? (appMap.get("home") as Cloud)
      : "aws";
  const rawClouds = appMap instanceof Y.Map ? appMap.get("clouds") : undefined;
  const clouds = Array.isArray(rawClouds) ? (cloneValue(rawClouds) as Cloud[]) : undefined;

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

  const diagram = readDiagramFromYMap(root);
  const finops = readFinOpsFromYMap(root);

  return Graph.parse({
    version: 1,
    app: {
      name,
      region,
      home,
      ...(clouds ? { clouds } : {}),
    },
    nodes,
    edges,
    ...(diagram ? { diagram } : {}),
    ...(root.get("security") ? { security: cloneValue(root.get("security")) } : {}),
    ...(finops ? { finops } : {}),
  });
}

/** Moves a single node by id without touching any other fields or nodes. */
export function moveNode(
  doc: Y.Doc,
  nodeId: string,
  position: { x: number; y: number },
  origin: unknown = LOCAL_ORIGIN,
): void {
  doc.transact(() => {
    const nodes = ensureNodesMap(graphMap(doc));
    const nodeMap = nodes.get(nodeId);
    if (!(nodeMap instanceof Y.Map)) {
      throw new Error(`Node not found: ${nodeId}`);
    }
    nodeMap.set("position", { x: position.x, y: position.y });
  }, origin);
}

/** Sets a single prop on a node by id without touching other props or nodes. */
export function setNodeProp(
  doc: Y.Doc,
  nodeId: string,
  prop: string,
  value: unknown,
  origin: unknown = LOCAL_ORIGIN,
): void {
  doc.transact(() => {
    const nodes = ensureNodesMap(graphMap(doc));
    const nodeMap = nodes.get(nodeId);
    if (!(nodeMap instanceof Y.Map)) {
      throw new Error(`Node not found: ${nodeId}`);
    }
    const propsMap = ensureChildMap(nodeMap, "props");
    if (value === undefined) {
      propsMap.delete(prop);
    } else {
      propsMap.set(prop, cloneValue(value));
    }
  }, origin);
}

/** Upserts a single node in the graph Y.Map. */
export function putNode(doc: Y.Doc, node: Node, origin: unknown = LOCAL_ORIGIN): void {
  doc.transact(() => {
    const nodes = ensureNodesMap(graphMap(doc));
    let nodeMap = nodes.get(node.id);
    if (!(nodeMap instanceof Y.Map)) {
      nodeMap = new Y.Map<unknown>();
      nodes.set(node.id, nodeMap);
    }
    writeNodeToYMap(nodeMap, node);
  }, origin);
}

/** Removes a node and any incident edges from the graph Y.Map. */
export function removeNode(doc: Y.Doc, nodeId: string, origin: unknown = LOCAL_ORIGIN): void {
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
  }, origin);
}

/** Upserts a single edge in the graph Y.Map. */
export function putEdge(doc: Y.Doc, edge: Edge, origin: unknown = LOCAL_ORIGIN): void {
  doc.transact(() => {
    const edges = ensureEdgesMap(graphMap(doc));
    let edgeMap = edges.get(edge.id);
    if (!(edgeMap instanceof Y.Map)) {
      edgeMap = new Y.Map<unknown>();
      edges.set(edge.id, edgeMap);
    }
    writeEdgeToYMap(edgeMap, edge);
  }, origin);
}

/** Removes a single edge by id from the graph Y.Map. */
export function removeEdge(doc: Y.Doc, edgeId: string, origin: unknown = LOCAL_ORIGIN): void {
  doc.transact(() => {
    const edges = ensureEdgesMap(graphMap(doc));
    edges.delete(edgeId);
  }, origin);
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

/**
 * Applies a minimal prefix/suffix splice to `text` so unchanged text before and after the edit
 * retains its CRDT item IDs and `Y.RelativePosition` anchors (cursors, code comments).
 */
export function patchYText(text: Y.Text, next: string): void {
  const current = text.toString();
  if (current === next) return;

  let prefix = 0;
  const minLen = Math.min(current.length, next.length);
  while (prefix < minLen && current.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    current.charCodeAt(current.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix++;
  }

  const deleteCount = current.length - prefix - suffix;
  const insertText = next.slice(prefix, next.length - suffix);
  if (deleteCount > 0) text.delete(prefix, deleteCount);
  if (insertText.length > 0) text.insert(prefix, insertText);
}

/** Loads a `Files` map (`Record<string, string>`) into `doc`'s files `Y.Map<string, Y.Text>`. */
export function loadFiles(doc: Y.Doc, nextFiles: Files, origin: unknown = LOCAL_ORIGIN): void {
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
        patchYText(existing, contents);
      } else {
        files.set(path, new Y.Text(contents));
      }
    }
  }, origin);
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
