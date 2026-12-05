import {
  applyOps,
  type Design,
  type DesignResult,
  describeChange,
  designToOperations,
  placeNew,
  planReading,
  type Reading,
  rebaseDesign,
} from "@ezzo-low/ai";
import { addPrerequisites, idleCostWarnings, missingPrerequisites } from "@ezzo-low/catalog";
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
  /** Set when a designer produced the proposal: the system re-designed with SST, and why. */
  design?: {
    summary: string;
    variant?: Design["variant"];
    components: { name: string; kind: string; why: string; caveat?: string; pulumi: boolean }[];
    dropped: Design["dropped"];
    questions: Design["questions"];
    tradeoffs: string[];
    /** Links to or from a Pulumi resource. Held for the person to approve; never applied by an AI proposal. */
    pulumiLinks: { from: string; to: string; why: string }[];
    /** What a dry run still refused after the repair rounds. */
    remaining: string[];
    /** The designer's key choices and why: kept across the conversation about the design. */
    decisions: string[];
    /** The designer's one-line cost note (what drives the bill, assumptions; no prices). */
    cost: string;
    /** What in the design can bill while idle, from the catalog (not from the model). */
    idleCost: { name: string; kind: string; reason: string }[];
  };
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

type NoteItem = {
  label: string;
  note: string;
  group: "service" | "client" | "context";
  relatedTo?: string;
};

/**
 * Notes for what could not become a component, grouped so a long list does not become a wall: one note for cloud
 * services with no equivalent, one for clients and outside services. Boxes that only describe something (lanes,
 * captions, flow labels) are not notes at all. A note sits beside the component it belongs to when that is known.
 */
function withNotes(
  before: Graph,
  graph: Graph,
  items: NoteItem[],
  anchors: Map<string, string>,
): Graph {
  const wanted = items.filter((i) => i.group !== "context");
  if (!wanted.length) return graph;
  const diagram = diagramOf(graph);
  const right = Math.max(
    0,
    ...graph.nodes.map((n) => n.position.x + 200),
    ...diagram.shapes.map((s) => s.position.x + s.size.width),
  );
  const taken = new Set(diagram.shapes.map((s) => s.id));
  const shapes: DiagramShape[] = [];
  // A note is a sticky note, not a report: one short line per item (the first sentence), sized to what it holds.
  const short = (text: string, max = 150) => {
    const clean = text.replace(/\s+/g, " ").trim();
    const first = /^.*?[.!?](\s|$)/.exec(clean)?.[0].trim() ?? clean;
    return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
  };
  const text = (list: NoteItem[]) =>
    list
      .map((i) => {
        const near = i.relatedTo ? anchors.get(i.relatedTo) : undefined;
        return `• ${i.label}${near ? ` (beside ${near})` : ""}: ${short(i.note)}`;
      })
      .join("\n");
  const groups: [string, NoteItem[]][] = [
    ["Not built (no SST component)", wanted.filter((i) => i.group === "service")],
    ["Clients and outside services", wanted.filter((i) => i.group === "client")],
  ];
  const WIDTH = 360;
  const CHARS_PER_LINE = 52;
  let next = 1;
  let y = 0;
  for (const [title, list] of groups) {
    if (!list.length) continue;
    while (taken.has(`s${next}`)) next++;
    const id = `s${next}`;
    taken.add(id);
    const label = `${title}\n${text(list)}`;
    const lines = label
      .split("\n")
      .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / CHARS_PER_LINE)), 0);
    const height = Math.min(640, Math.max(90, lines * 18 + 28));
    shapes.push({
      id,
      type: "note",
      label,
      position: { x: right + 80, y },
      size: { width: WIDTH, height },
    });
    y += height + 24;
  }
  void before;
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
  const taken = graph.nodes.map((n) => n.name);
  const plan = planReading(reading, taken);
  const result = applyOps(graph, plan.operations);
  const placed = placeNew(graph, result.graph);
  const role = (id: string) => reading.seen.find((s) => s.id === id)?.role;
  const labelOf = (id: string) => reading.seen.find((s) => s.id === id)?.label ?? id;
  // Only boxes that stand for something become notes: a lane, a caption or a flow label is context, not a gap.
  const unsupported: NoteItem[] = reading.compatibility
    .filter((c) => c.status === "unsupported")
    .map((c) => {
      const r = role(c.id);
      const group: NoteItem["group"] =
        r === "group" || r === "annotation" || r === "flow_label"
          ? "context"
          : r === "actor" || r === "external"
            ? "client"
            : "service";
      return { label: labelOf(c.id), note: c.note, group, relatedTo: c.relatedTo };
    });
  // Where each imported component ended up, by its source id, so a note can say what it sits beside.
  const added = plan.operations.flatMap((o) => (o.op === "addNode" ? [o.name] : []));
  const anchors = new Map<string, string>();
  for (const c of reading.compatibility) {
    if (c.status === "unsupported" || !c.kind) continue;
    const name = added[anchors.size] ?? undefined;
    if (name) anchors.set(c.id, name);
  }
  const next = withNotes(graph, placed, unsupported, anchors);
  const shown = unsupported.filter((u) => u.group !== "context");
  const summary = [
    ...describeChange(graph, placed),
    ...shown.map((u) => `Note (not supported): ${u.label}`),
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
    unsupported: shown.map((u) => ({ label: u.label, note: u.note })),
    unreadable: reading.unreadable,
    advice: [...new Set([...reading.advice, ...plan.advice])],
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

/**
 * A designed system as a proposal on top of the current canvas. SST components and their connections go through the
 * same canvas rules as any proposal. Pulumi resources are added without links; the links are listed in the report for
 * the person to approve. What was dropped is one note, not one per box.
 */
export function proposalFromDesign(
  graph: Graph,
  result: Extract<DesignResult, { ok: true }>,
  request: string,
): { proposal?: Proposal; report: ImportReport } {
  const design = rebaseDesign(
    result.design,
    graph.nodes.map((n) => n.name),
  );
  const { operations, pulumiLinks } = designToOperations(design);
  const applied = applyOps(graph, operations);
  let next = applied.graph;
  // Pulumi resources are not catalog kinds, so applyOps does not add them; they are plain nodes without links.
  const pulumi = design.components.filter((c) => c.pulumi);
  if (pulumi.length) {
    let n = next.nodes.length + 1;
    const ids = new Set(next.nodes.map((x) => x.id));
    next = {
      ...next,
      nodes: [
        ...next.nodes,
        ...pulumi.map((c) => {
          while (ids.has(`n${n}`)) n++;
          const id = `n${n}`;
          ids.add(id);
          return {
            id,
            kind: c.kind,
            name: c.name,
            props: {},
            position: { x: 0, y: 0 },
            managed: true,
          };
        }),
      ],
    };
  }
  // What SST needs but the design did not draw (a Vpc for a Cluster) is added, with the reason shown.
  const added = missingPrerequisites(next);
  next = addPrerequisites(next);
  const stillIncomplete = applied.incomplete.filter((i) => {
    const name = String(i).split(" (")[0];
    return !added.some((a) => a.reason.startsWith(`${name} requires`));
  });
  const placed = placeNew(graph, next);
  const dropped = design.dropped;
  const withNote = dropped.length
    ? withNotes(
        graph,
        placed,
        dropped.map((d) => ({
          label: d.what,
          note: `${d.instead ? `Replaced on purpose by ${d.instead}. ` : ""}${d.why}${d.loss ? ` Lost: ${d.loss}` : ""}`,
          group: "service" as const,
        })),
        new Map(),
      )
    : placed;
  const summary = [
    ...describeChange(graph, placed),
    ...dropped.map((d) =>
      d.instead ? `Replaced on purpose: ${d.what}` : `Note (not built): ${d.what}`,
    ),
    ...pulumiLinks.map((l) => `Needs your approval: link ${l.from} and ${l.to} (Pulumi)`),
  ];
  const report: ImportReport = {
    mapped: design.components.map((c) => ({
      label: c.name,
      kind: c.kind,
      note: c.why,
      caveat: !!c.caveat,
    })),
    unsupported: dropped.map((d) => ({ label: d.what, note: d.why })),
    unreadable: [],
    advice: [...design.tradeoffs, ...added.map((a) => `Added for SST: ${a.reason}`)],
    refused: applied.errors,
    design: {
      summary: design.summary,
      variant: design.variant,
      components: design.components.map((c) => ({
        name: c.name,
        kind: c.kind,
        why: c.why,
        ...(c.caveat ? { caveat: c.caveat } : {}),
        pulumi: c.pulumi,
      })),
      dropped: design.dropped,
      questions: design.questions,
      tradeoffs: design.tradeoffs,
      pulumiLinks,
      decisions: design.decisions,
      cost: design.cost,
      idleCost: idleCostWarnings(
        design.components.filter((c) => !c.pulumi).map((c) => ({ kind: c.kind, name: c.name })),
      ),
      remaining: [
        ...result.remaining,
        ...stillIncomplete.map((i) => `incomplete: ${String(i)}`),
        ...needsWork(design),
      ],
    },
  };
  if (!summary.length) return { report };
  return {
    report,
    proposal: {
      graph: withNote,
      summary,
      skipped: applied.errors,
      incomplete: stillIncomplete,
      request,
      base: graph,
    },
  };
}

/**
 * A failed import step in plain words, saying what to do about it. `step` is which model failed: the one that reads the
 * image or the one that designs from what was read. The provider's own message stays at the end for diagnosis.
 */
export function explainImportError(step: "read" | "design", model: string, error: string): string {
  const what = step === "read" ? "read the image" : "design the system";
  const status = /answered (\d{3})/.exec(error)?.[1];
  const detail = error.replace(/^Model provider answered \d{3}:?\s*/, "").trim();
  const tail = detail ? ` (${detail})` : "";
  if (/Could not reach/.test(error)) return error;
  if (status === "401" || status === "403")
    return `The provider refused your key for ${model}. Check the key and that it may use this model.${tail}`;
  if (status === "429")
    return `${model} is rate limited right now. Wait a moment and try again, or pick another model.${tail}`;
  if (status === "404" || /no endpoints found|model .*not found|not a valid model/i.test(error))
    return `${model} was not found on this endpoint. Pick a model from the list.${tail}`;
  if (
    step === "read" &&
    /image|vision|multimodal|modalit|content.?type|unsupported.*(input|content)/i.test(error) &&
    !/tool_choice/.test(error)
  )
    return `${model} cannot read images. Choose a model marked "sees images" and try again.${tail}`;
  if (
    /Expected one diagram tool call|invalid diagram|did not produce a design|malformed/i.test(error)
  )
    return `${model} did not answer in the form needed to ${what}. Try a stronger model.${tail}`;
  if (status === "400" && /tool/i.test(error))
    return `${model} does not support tool calls, which this step needs to ${what}. Pick another model.${tail}`;
  return `${model} could not ${what}: ${error}`;
}

/** What the import cannot finish by itself, said plainly so a proposal is never mistaken for a deployable system. */
export function needsWork(design: Design): string[] {
  const out: string[] = [];
  const linked = new Set(design.connections.flatMap((e) => [e.from, e.to]));
  for (const c of design.components) {
    if (c.kind === "aws.ApiGatewayWebSocket" && !design.connections.some((e) => e.from === c.name))
      out.push(
        `${c.name} (WebSocket API) has no routes yet: connect it to a function with a route key such as $connect or $default.`,
      );
    if (c.pulumi)
      out.push(
        `${c.name} (${c.kind.slice("pulumi:".length)}) is added without arguments: fill in its required settings before deploying.`,
      );
    if (c.kind === "aws.Service")
      out.push(`${c.name} (Service) needs a container image or Dockerfile before it can run.`);
    if (!c.pulumi && !linked.has(c.name) && !["aws.Vpc", "aws.Cluster"].includes(c.kind))
      out.push(`${c.name} is not connected to anything: check that it is used.`);
  }
  return out;
}
