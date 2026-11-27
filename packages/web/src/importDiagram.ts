import {
  applyOps,
  describeChange,
  placeNew,
  type Reading,
  readingToOperations,
} from "@ezzo-low/ai";
import { type DiagramShape, diagramOf, type Graph } from "@ezzo-low/graph";
import type { Proposal } from "./Chat";
import { classifyCell, type DrawioCell, type DrawioEdge } from "./import/drawio";

/** What an import understood, in the three buckets a person needs to judge it. */
export type ImportReport = {
  /** Things that become components (mapped, or mapped with a stated substitution). */
  mapped: { label: string; kind: string; note: string; caveat: boolean }[];
  /** Things ezzo-low cannot represent. They stay on the canvas as notes so the intent is not lost. */
  unsupported: { label: string; note: string }[];
  /** What could not be read, never guessed. */
  unreadable: string[];
  advice: string[];
  /** Operations the canvas refused (a name already used, a connection the rules do not allow). */
  refused: string[];
};

const firstLine = (label: string) => label.split(/\r?\n/)[0]?.trim() || label.trim();

/**
 * A draw.io file as the same "reading" a model gives for an image, so both go through one path: the same validation,
 * the same canvas rules, the same proposal. Boxes and groups are not imported; they are counted in the advice.
 */
export function readingFromDrawio(cells: DrawioCell[], edges: DrawioEdge[]): Reading {
  const reading: Reading = {
    seen: [],
    connections: [],
    unreadable: [],
    advice: [],
    compatibility: [],
  };
  let skipped = 0;
  for (const cell of cells) {
    const verdict = classifyCell(cell);
    if (verdict.status === "container" || verdict.status === "annotation") {
      skipped++;
      continue;
    }
    const label = firstLine(cell.label) || cell.id;
    if (verdict.status === "mapped" && verdict.kind) {
      reading.seen.push({ id: cell.id, label, guessedKind: verdict.kind });
      reading.compatibility.push({
        id: cell.id,
        status: "mapped",
        kind: verdict.kind,
        note: verdict.note,
      });
    } else {
      reading.seen.push({ id: cell.id, label });
      reading.compatibility.push({ id: cell.id, status: "unsupported", note: verdict.note });
    }
  }
  const ids = new Set(reading.seen.map((s) => s.id));
  for (const e of edges) {
    if (ids.has(e.source) && ids.has(e.target)) {
      reading.connections.push({
        from: e.source,
        to: e.target,
        ...(e.label ? { label: e.label } : {}),
      });
    }
  }
  if (skipped)
    reading.advice.push(
      `${skipped} group, box or text shape${skipped === 1 ? " was" : "es were"} not imported.`,
    );
  return reading;
}

/** A column of notes to the right of everything already drawn, one per thing that could not be mapped. */
function withUnsupportedNotes(graph: Graph, items: { label: string; note: string }[]): Graph {
  if (!items.length) return graph;
  const diagram = diagramOf(graph);
  const right = Math.max(
    0,
    ...graph.nodes.map((n) => n.position.x + 200),
    ...diagram.shapes.map((s) => s.position.x + s.size.width),
  );
  const taken = new Set(diagram.shapes.map((s) => s.id));
  const shapes: DiagramShape[] = [];
  let next = 1;
  for (const [i, it] of items.entries()) {
    while (taken.has(`s${next}`)) next++;
    const id = `s${next}`;
    taken.add(id);
    shapes.push({
      id,
      type: "note",
      label: `Not supported: ${it.label}. ${it.note}`.slice(0, 280),
      position: { x: right + 80, y: i * 110 },
      size: { width: 240, height: 90 },
    });
  }
  return { ...graph, diagram: { ...diagram, shapes: [...diagram.shapes, ...shapes] } };
}

/**
 * Turn a reading into a proposal on top of the current canvas. Nothing is applied: the person accepts or discards it
 * like any assistant proposal, and accepting keeps a point to go back to.
 */
export function proposalFromReading(
  graph: Graph,
  reading: Reading,
  request: string,
): { proposal?: Proposal; report: ImportReport } {
  const ops = readingToOperations(reading);
  const result = applyOps(graph, ops ?? []);
  const placed = placeNew(graph, result.graph);
  const unsupported = reading.compatibility
    .filter((c) => c.status === "unsupported")
    .map((c) => ({ label: reading.seen.find((s) => s.id === c.id)?.label ?? c.id, note: c.note }));
  const next = withUnsupportedNotes(placed, unsupported);
  const summary = [
    ...describeChange(graph, placed),
    ...unsupported.map((u) => `Note (not supported): ${u.label}`),
  ];
  const mapped = reading.compatibility
    .filter((c) => c.status !== "unsupported" && c.kind)
    .map((c) => ({
      label: reading.seen.find((s) => s.id === c.id)?.label ?? c.id,
      kind: c.kind as string,
      note: c.note,
      caveat: c.status === "caveat",
    }));
  const report: ImportReport = {
    mapped,
    unsupported,
    unreadable: reading.unreadable,
    advice: reading.advice,
    refused: result.errors,
  };
  if (!summary.length) return { report };
  return {
    report,
    proposal: {
      graph: next,
      summary,
      skipped: result.errors,
      incomplete: result.incomplete,
      request,
      base: graph,
    },
  };
}
