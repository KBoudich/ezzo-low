import type { ProviderControl } from "../src/provider-types";

/** First sentence of a doc comment, without markdown, short enough for a list. */
export function brief(text: string | undefined, max = 160): string {
  const plain = (text ?? "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`/g, "")
    .replace(/^>\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  const first = plain.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? plain;
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

/** Strips `pulumi.Input<...>` and `pulumi.Output<...>` wrappers. */
export function unwrap(type: string): string {
  let t = type.trim();
  for (;;) {
    const m = t.match(/^(?:pulumi\.)?(?:Input|Output)<([\s\S]*)>$/);
    if (!m) return t;
    t = m[1]!.trim();
  }
}

/** Splits a union on its top-level `|`. */
function unionParts(t: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  let quote: string | undefined;
  for (const ch of t) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if ("<({[".includes(ch)) depth++;
    if (">)}]".includes(ch)) depth--;
    if (ch === "|" && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  parts.push(cur.trim());
  return parts.filter(Boolean);
}

/** What kind of field an argument is: the plain ones get a form control, the rest are edited as JSON. */
export function controlOf(rawType: string): { control: ProviderControl; options?: string[] } {
  const t = unwrap(rawType);
  if (t === "string") return { control: "string" };
  if (t === "number") return { control: "number" };
  if (t === "boolean") return { control: "switch" };
  const parts = unionParts(t);
  if (parts.length > 1 && parts.every((p) => /^"[^"]*"$/.test(p)))
    return { control: "select", options: parts.map((p) => p.slice(1, -1)) };
  // `enums.s3.Foo` is a string at run time.
  if (/^enums\.[\w.]+$/.test(t)) return { control: "string" };
  if (/^(pulumi\.Input<)?string>?\[\]$/.test(t) || /^pulumi\.Input<string>\[\]$/.test(t))
    return { control: "stringList" };
  // Written over several lines in the type files, so it ends in `;` once the whitespace is folded.
  if (/^\{\s*\[key: string\]:\s*(pulumi\.Input<string>|string);?\s*\}$/.test(t))
    return { control: "stringMap" };
  return { control: "complex" };
}
