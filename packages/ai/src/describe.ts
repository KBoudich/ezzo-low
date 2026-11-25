import { label } from "@ezzo-low/catalog";
import type { Graph } from "@ezzo-low/graph";

/** A proposed change in plain words, for the person deciding whether to accept it. */
export function describeChange(before: Graph, after: Graph): string[] {
  const lines: string[] = [];
  const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const afterNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const name = (id: string) => afterNodes.get(id)?.name ?? beforeNodes.get(id)?.name ?? id;

  for (const n of after.nodes) {
    const old = beforeNodes.get(n.id);
    if (!old) {
      lines.push(`Add ${label(n.kind)} "${n.name}"`);
      continue;
    }
    if (old.name !== n.name) lines.push(`Rename "${old.name}" to "${n.name}"`);
    if (JSON.stringify(old.link?.include) !== JSON.stringify(n.link?.include))
      lines.push(
        n.link?.include
          ? `${n.name}: let linked functions ${n.link.include.replace(/^\[|\]$/g, "")}`
          : `${n.name}: remove the permissions linked functions had`,
      );
    const keys = new Set([...Object.keys(old.props), ...Object.keys(n.props)]);
    for (const key of keys) {
      const a = JSON.stringify(old.props[key]);
      const b = JSON.stringify(n.props[key]);
      if (a === b) continue;
      if (b === undefined) lines.push(`${n.name}: remove ${key}`);
      else lines.push(`${n.name}: set ${key} to ${b}`);
    }
  }
  for (const n of before.nodes) if (!afterNodes.has(n.id)) lines.push(`Remove "${n.name}"`);

  const beforeEdges = new Set(before.edges.map((e) => e.id));
  const afterEdges = new Set(after.edges.map((e) => e.id));
  const phrase: Record<string, string> = {
    link: "can use",
    route: "routes to",
    subscribe: "is consumed by",
    schedule: "runs",
    url: "calls",
    ref: "is placed in",
  };
  for (const e of after.edges) {
    if (beforeEdges.has(e.id)) continue;
    const route = e.kind === "route" ? ` (${String(e.props.route)})` : "";
    lines.push(`Connect: ${name(e.from)} ${phrase[e.kind] ?? "to"} ${name(e.to)}${route}`);
  }
  for (const e of before.edges) {
    // An edge that disappears with its component is already covered by "Remove".
    if (afterEdges.has(e.id) || !afterNodes.has(e.from) || !afterNodes.has(e.to)) continue;
    lines.push(`Disconnect: ${name(e.from)} from ${name(e.to)}`);
  }
  return lines;
}
