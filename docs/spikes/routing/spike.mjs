import { AvoidLib } from "libavoid-js";
import { sample } from "/Users/kboudich/repos/ezzo-low/packages/graph/src/sample.ts";
import { tidyPositions } from "/Users/kboudich/repos/ezzo-low/packages/web/src/tidy.ts";

await AvoidLib.load();
const Avoid = AvoidLib.getInstance();
const W = 128, H = 104;

function layout(graph) {
  const p = tidyPositions(graph, new Map(), { w: W, h: H });
  return graph.nodes.map((n) => ({ id: n.id, ...p.get(n.id), w: W, h: H }));
}
// The connector we draw now: right-centre of the source, a vertical at the middle, left-centre of the target.
function smoothstepRoute(a, b) {
  const sx = a.x + a.w, sy = a.y + a.h / 2, tx = b.x, ty = b.y + b.h / 2, mx = (sx + tx) / 2;
  return [[sx, sy], [mx, sy], [mx, ty], [tx, ty]];
}
// The same connector, with each connection's vertical line moved a little so that connections from one component (and into
// one component) stop sharing a line: spread by rank among the edges that leave the same source or reach the same target.
function staggered(boxes, edges, step = 16) {
  const by = new Map(boxes.map((b) => [b.id, b]));
  const out = new Map();
  const bySource = new Map(), byTarget = new Map();
  for (const e of edges) { (bySource.get(e.from) ?? bySource.set(e.from, []).get(e.from)).push(e); (byTarget.get(e.to) ?? byTarget.set(e.to, []).get(e.to)).push(e); }
  const rank = (group, e, key) => { const g = [...group].sort((a, b) => by.get(a[key]).y - by.get(b[key]).y || a.id.localeCompare(b.id)); return [g.indexOf(e), g.length]; };
  for (const e of edges) {
    const a = by.get(e.from), b = by.get(e.to);
    const sx = a.x + a.w, sy = a.y + a.h / 2, tx = b.x, ty = b.y + b.h / 2;
    const [i, n] = rank(bySource.get(e.from), e, "to");
    const [j, m] = rank(byTarget.get(e.to), e, "from");
    // Outgoing from the same source: spread the trunk around the middle of the gap; into the same target: spread too.
    const mx = (sx + tx) / 2 + (i - (n - 1) / 2) * step + (j - (m - 1) / 2) * step;
    out.set(e.id, [[sx, sy], [mx, sy], [mx, ty], [tx, ty]]);
  }
  return out;
}
function libavoidRoute(boxes, edges, opts = {}) {
  const t0 = performance.now();
  const router = new Avoid.Router(Avoid.RouterFlag.OrthogonalRouting);
  router.setRoutingParameter(Avoid.RoutingParameter.shapeBufferDistance, opts.buffer ?? 12);
  router.setRoutingParameter(Avoid.RoutingParameter.idealNudgingDistance, opts.nudge ?? 14);
  const shapes = new Map();
  for (const b of boxes) {
    const s = router.addShape({ x: b.x, y: b.y, width: b.w, height: b.h });
    s.addPin({ classId: 1, x: 1, y: 0.5, directions: Avoid.ConnDirFlag.ConnDirRight }).setExclusive(false);
    s.addPin({ classId: 2, x: 0, y: 0.5, directions: Avoid.ConnDirFlag.ConnDirLeft }).setExclusive(false);
    shapes.set(b.id, s);
  }
  const routes = new Map();
  for (const e of edges) {
    const conn = router.addConnector({ shape: shapes.get(e.from), pin: 1 }, { shape: shapes.get(e.to), pin: 2 });
    conn.setCallback((c) => routes.set(e.id, c.displayRoute().map((p) => [p.x, p.y])));
  }
  router.processTransaction();
  const ms = performance.now() - t0;
  router.delete();
  return { routes, ms };
}
const segs = (r) => r.slice(1).map((p, i) => [r[i], p]);
const hits = (seg, b) => {
  const [[x1, y1], [x2, y2]] = seg;
  const minx = Math.min(x1, x2), maxx = Math.max(x1, x2), miny = Math.min(y1, y2), maxy = Math.max(y1, y2);
  return maxx > b.x && minx < b.x + b.w && maxy > b.y && miny < b.y + b.h;
};
function metrics(boxes, edges, routes) {
  let nodeCrossings = 0, bends = 0, shared = 0;
  const all = [];
  for (const e of edges) {
    const r = routes.get(e.id);
    if (!r) continue;
    bends += Math.max(0, r.length - 2);
    for (const s of segs(r)) {
      for (const b of boxes) if (b.id !== e.from && b.id !== e.to && hits(s, b)) nodeCrossings++;
      all.push({ id: e.id, s });
    }
  }
  // Two segments of different edges lying on the same line and overlapping (a shared trunk).
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    if (all[i].id === all[j].id) continue;
    const [[a1, a2], [b1, b2]] = [all[i].s, all[j].s];
    const vertA = a1[0] === a2[0], vertB = b1[0] === b2[0];
    if (vertA && vertB && Math.abs(a1[0] - b1[0]) < 1) {
      if (Math.min(Math.max(a1[1], a2[1]), Math.max(b1[1], b2[1])) - Math.max(Math.min(a1[1], a2[1]), Math.min(b1[1], b2[1])) > 1) shared++;
    } else if (!vertA && !vertB && Math.abs(a1[1] - b1[1]) < 1) {
      if (Math.min(Math.max(a1[0], a2[0]), Math.max(b1[0], b2[0])) - Math.max(Math.min(a1[0], a2[0]), Math.min(b1[0], b2[0])) > 1) shared++;
    }
  }
  return { edges: edges.length, nodeCrossings, bends, sharedTrunkOverlaps: shared };
}
function run(name, graph) {
  const boxes = layout(graph);
  const by = new Map(boxes.map((b) => [b.id, b]));
  const edges = graph.edges;
  const base = new Map(edges.map((e) => [e.id, smoothstepRoute(by.get(e.from), by.get(e.to))]));
  const lib = libavoidRoute(boxes, edges);
  console.log(`\n${name}: ${boxes.length} components, ${edges.length} connections`);
  console.log("  current right-angle connector:", JSON.stringify(metrics(boxes, edges, base)));
  console.log("  staggered right-angle        :", JSON.stringify(metrics(boxes, edges, staggered(boxes, edges))));
  console.log("  libavoid orthogonal          :", JSON.stringify(metrics(boxes, edges, lib.routes)), `${lib.ms.toFixed(1)} ms`);
}
run("orders sample", sample);
// A bigger one: 40 components in a layered DAG.
const big = { ...sample, nodes: [], edges: [] };
for (let i = 0; i < 40; i++) big.nodes.push({ id: `n${i}`, kind: "aws.Function", name: `n${i}`, managed: true, position: { x: 0, y: 0 }, props: {} });
for (let i = 1; i < 40; i++) big.edges.push({ id: `e${i}`, kind: "link", from: `n${Math.floor((i - 1) / 2)}`, to: `n${i}`, props: {} });
for (let i = 0; i < 12; i++) big.edges.push({ id: `x${i}`, kind: "link", from: `n${i}`, to: `n${20 + i}`, props: {} });
run("40 components", big);
