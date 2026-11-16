import type { Graph } from "@ezzo-low/graph";
import { emitStatements } from "./emit";
import { parse } from "./parse";

const mentions = (text: string, ident: string) =>
  new RegExp(`(?<![\\w$.])${ident.replace(/\$/g, "\\$")}(?![\\w$])`).test(text);

/**
 * Applies a graph to existing code.
 * Managed statements are replaced, added or removed; everything else is kept byte-for-byte.
 */
export function patch(code: string, graph: Graph): string {
  const { segments } = parse(code, graph);
  const desired = emitStatements(graph);
  const desiredById = new Map(desired.map((d) => [d.id, d]));
  const existing = new Set(segments.filter((s) => s.type !== "other").map((s) => s.id));

  // Rebuild the file one top-level statement at a time.
  const parts: { text: string; managed: boolean }[] = [];
  for (const s of segments) {
    const trivia = code.slice(s.fullStart, s.start);
    if (s.type === "other") {
      parts.push({ text: code.slice(s.fullStart, s.end), managed: false });
      continue;
    }
    const d = s.id ? desiredById.get(s.id) : undefined;
    if (d) parts.push({ text: trivia + d.text, managed: true });
    // else: the node/edge was deleted on the canvas, so the statement goes.
  }
  const lastEnd = segments.at(-1)?.end ?? 0;
  const tail = code.slice(lastEnd);

  // New statements go before the first statement that uses them, otherwise at the end.
  const sep = parts.length ? "\n\n" : "";
  for (const d of desired) {
    if (existing.has(d.id)) continue;
    const at = d.varName ? parts.findIndex((p) => mentions(p.text, d.varName!)) : -1;
    if (at >= 0) {
      const lead = parts[at]!.text.match(/^\s*/)![0];
      parts[at]!.text = `${at === 0 ? "" : "\n\n"}${parts[at]!.text.slice(lead.length)}`;
      parts.splice(at, 0, { text: `${lead}${d.text}`, managed: true });
    } else {
      parts.push({ text: `${parts.length ? sep || "\n\n" : ""}${d.text}`, managed: true });
    }
  }

  const out = parts.map((p) => p.text).join("") + tail;
  return out.endsWith("\n") ? out : `${out}\n`;
}
