import type { askToDesign } from "@ezzo-low/ai";
import type { Graph } from "@ezzo-low/graph";
import type { ImportReport } from "./importDiagram";

type DesignArgs = Parameters<typeof askToDesign>[0];

/**
 * What an imported diagram keeps so the discussion about it can go on: what the designer was given, what it decided,
 * and the canvas the proposal was made from. It is saved with the conversation, so it survives Accept and reloads.
 */
export type DesignSession = {
  reading: string;
  intent: DesignArgs["intent"];
  design: NonNullable<DesignArgs["previous"]>;
  /** The canvas before the import; every revision is made from it, so a revised proposal replaces the whole import. */
  base: Graph;
  name: string;
  history: { role: "user" | "architect"; text: string }[];
  /** The canvas right after the proposal was accepted. While the canvas still matches, challenges keep revising the import. */
  acceptedShape?: string;
  /** The design that was accepted (as JSON). A later design that differs is a proposal still waiting for a yes. */
  appliedDesign?: string;
};

/** The session as the conversation stores it: opaque to the server. */
export const sessionRecord = (s: DesignSession) => s as unknown as Record<string, unknown>;

/** Reads a stored session back, refusing anything that is not the shape written above. */
export function readSession(raw: Record<string, unknown> | undefined): DesignSession | undefined {
  if (!raw) return undefined;
  const ok =
    typeof raw.reading === "string" &&
    typeof raw.name === "string" &&
    typeof raw.design === "object" &&
    raw.design !== null &&
    typeof raw.base === "object" &&
    raw.base !== null &&
    Array.isArray((raw.base as Graph).nodes) &&
    Array.isArray(raw.history);
  return ok ? (raw as unknown as DesignSession) : undefined;
}

/** The design report stored in a message, or nothing if it is not one. */
export function readDesignReport(raw: Record<string, unknown> | undefined) {
  return raw && typeof raw.summary === "string" && Array.isArray(raw.components)
    ? (raw as unknown as NonNullable<ImportReport["design"]>)
    : undefined;
}

/** A report in a few lines of plain text, so the assistant that answers later questions knows what was decided. */
export function designDigest(raw: Record<string, unknown> | undefined): string {
  const d = readDesignReport(raw);
  if (!d) return "";
  return [
    d.cost && `Cost: ${d.cost}`,
    d.decisions.length && `Decisions: ${d.decisions.join("; ")}`,
    d.components.length &&
      `Components: ${d.components.map((c) => `${c.name} (${c.kind})`).join(", ")}`,
    d.dropped.length && `Not built: ${d.dropped.map((x) => x.what).join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Whether a message in the conversation is a challenge to the imported design: while its proposal is waiting, and
 * after Accept for as long as the canvas is still what the import made.
 */
export function discussionOpen(
  session: DesignSession | undefined,
  pendingFromImport: boolean,
  canvasShape: string,
): boolean {
  if (!session) return false;
  if (pendingFromImport) return true;
  return session.acceptedShape !== undefined && session.acceptedShape === canvasShape;
}

/** The lines the chat shows for an import with no designer: draw.io files and the literal reading of a picture. */
export function plainReportLines(report: ImportReport): string[] {
  return [
    ...report.mapped.map((m) => `${m.label} becomes ${m.kind}${m.caveat ? ` (${m.note})` : ""}`),
    ...report.unsupported.map((u) => `Kept as a note: ${u.label}. ${u.note}`),
    ...report.unreadable.map((u) => `Could not be read: ${u}`),
    ...report.refused.map((r) => `Refused by the canvas rules: ${r}`),
    ...report.advice,
  ];
}

const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, x]) => [k, sorted(x)]),
        )
      : v;

/**
 * What the canvas is, for telling whether it is still what an import made. Positions are left out and key order does
 * not matter, because the canvas comes back from the code after a reload with its keys in another order.
 */
export const canvasShape = (g: Graph): string =>
  JSON.stringify(sorted([g.nodes.map(({ position: _p, ...n }) => n), g.edges]));
