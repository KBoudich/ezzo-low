import type { Graph } from "@ezzo-low/graph";
import { emitStatements } from "./emit";
import { parse } from "./parse";

const mentions = (text: string, ident: string) =>
  new RegExp(`(?<![\\w$.])${ident.replace(/\$/g, "\\$")}(?![\\w$])`).test(text);

/** The code of a statement without its string literals and comments, so a name inside text is not a use. */
const codeOf = (text: string) =>
  text
    .replace(/\/\/[^\n]*/g, "")
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');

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
  const parts: { text: string; managed: boolean; varName?: string; moved?: boolean }[] = [];
  for (const s of segments) {
    const trivia = code.slice(s.fullStart, s.start);
    if (s.type === "other") {
      parts.push({ text: code.slice(s.fullStart, s.end), managed: false });
      continue;
    }
    const d = s.id ? desiredById.get(s.id) : undefined;
    if (d) parts.push({ text: trivia + d.text, managed: true, varName: d.varName });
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
      parts.splice(at, 0, { text: `${lead}${d.text}`, managed: true, varName: d.varName });
    } else {
      parts.push({
        text: `${parts.length ? sep || "\n\n" : ""}${d.text}`,
        managed: true,
        varName: d.varName,
      });
    }
  }

  // Declarations before their users. A new statement is placed above its first user (see above), but an existing one
  // can start to use something declared further down: a function that now links a bucket added after it. Run in that
  // order the variable is not there yet, so the declaration moves up, above its first user (and so on up a chain).
  let moved = false;
  for (let pass = 0; pass < parts.length * parts.length; pass++) {
    let changed = false;
    for (let i = 0; i < parts.length && !changed; i++) {
      const user = parts[i]!;
      if (!user.managed) continue;
      const code = codeOf(user.text);
      for (let j = i + 1; j < parts.length; j++) {
        const dep = parts[j]!;
        if (!dep.managed || !dep.varName || !mentions(code, dep.varName)) continue;
        parts.splice(j, 1);
        parts.splice(i, 0, { ...dep, moved: true });
        changed = moved = true;
        break;
      }
    }
    if (!changed) break;
  }
  if (moved)
    parts.forEach((p, i) => {
      const lead = p.text.match(/^\s*/)![0];
      // The first statement starts the file; every other one needs a blank line before it.
      if (i === 0 && p.moved) p.text = p.text.slice(lead.length);
      else if (i > 0 && !lead.includes("\n")) p.text = `\n\n${p.text.slice(lead.length)}`;
      else if (i > 0 && p.moved && !lead.includes("\n\n"))
        p.text = `\n\n${p.text.slice(lead.length)}`;
    });

  const out = parts.map((p) => p.text).join("") + tail;
  return out.endsWith("\n") ? out : `${out}\n`;
}
