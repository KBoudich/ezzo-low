import type { Files } from "@ezzo-low/graph";
import type { Template } from "@ezzo-low/templates";
import { checkWrites } from "./frontend";

/** What a half-written `propose_file_changes` call shows so far. */
export type Draft = {
  /** Files whose text is finished: safe to run in the preview. */
  files: Files;
  /** The file being written right now and its text so far; for the editor only, never the preview. */
  writing?: { path: string; contents: string };
};

type Str = { value: string; next: number; closed: boolean };

/** Reads the JSON string that starts at `i` (a quote); an unfinished string gives what has arrived. */
function readString(s: string, i: number): Str {
  let out = "";
  let j = i + 1;
  while (j < s.length) {
    const ch = s[j]!;
    if (ch === '"') return { value: out, next: j + 1, closed: true };
    if (ch !== "\\") {
      out += ch;
      j++;
      continue;
    }
    const esc = s[j + 1];
    if (esc === undefined) break;
    if (esc === "u") {
      const hex = s.slice(j + 2, j + 6);
      if (hex.length < 4) break;
      out += String.fromCharCode(Number.parseInt(hex, 16) || 0);
      j += 6;
      continue;
    }
    const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };
    out += map[esc] ?? esc;
    j += 2;
  }
  return { value: out, next: s.length, closed: false };
}

/** The index after the JSON value at `i` that is an object, array or scalar; undefined when it is unfinished. */
function skipValue(s: string, i: number): number | undefined {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const ch = s[j]!;
    if (ch === '"') {
      const str = readString(s, j);
      if (!str.closed) return undefined;
      j = str.next - 1;
      if (depth === 0) return str.next;
    } else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return j + 1;
      if (depth < 0) return j;
    } else if (depth === 0 && (ch === "," || ch === "}" || ch === "]")) return j;
  }
  return undefined;
}

type Entry = { path?: string; contents?: Str; edits: boolean; done: boolean };

/** Every file object in `{"files":[...]}` as far as the text has arrived. */
function entries(s: string): Entry[] {
  const at = s.indexOf('"files"');
  if (at === -1) return [];
  let i = s.indexOf("[", at);
  if (i === -1) return [];
  i++;
  const found: Entry[] = [];
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i]!)) i++;
    if (s[i] !== "{") break;
    i++;
    const e: Entry = { edits: false, done: false };
    found.push(e);
    while (i < s.length) {
      while (i < s.length && /[\s,]/.test(s[i]!)) i++;
      if (s[i] === "}") {
        e.done = true;
        i++;
        break;
      }
      if (s[i] !== '"') return found;
      const key = readString(s, i);
      if (!key.closed) return found;
      i = key.next;
      while (i < s.length && /\s/.test(s[i]!)) i++;
      if (s[i] !== ":") return found;
      i++;
      while (i < s.length && /\s/.test(s[i]!)) i++;
      if (i >= s.length) return found;
      if (s[i] === '"') {
        const v = readString(s, i);
        if (key.value === "path" && v.closed) e.path = v.value;
        if (key.value === "contents") e.contents = v;
        i = v.next;
        if (!v.closed) return found;
      } else {
        if (key.value === "edits") e.edits = true;
        const end = skipValue(s, i);
        if (end === undefined) return found;
        i = end;
      }
    }
  }
  return found;
}

/**
 * The files a `propose_file_changes` call has written so far, from the JSON that is still arriving. A file counts as
 * finished once its text is closed, and only then does it reach the preview. Files given as `edits` are not shown early:
 * an edit cannot be applied until it is whole. Every path goes through `checkWrites`, so a draft never shows a locked file.
 */
export function partialDraft(json: string, template: Template): Draft {
  const list = entries(json);
  const finished = list
    .filter((e) => e.path !== undefined && e.contents?.closed && !e.edits)
    .map((e) => ({ path: e.path!, contents: e.contents!.value }));
  const files = checkWrites(finished, template).files;
  const open = list.find(
    (e) => e.path !== undefined && e.contents && !e.contents.closed && !e.edits,
  );
  const path = open?.path
    ? Object.keys(checkWrites([{ path: open.path, contents: "" }], template).files)[0]
    : undefined;
  const writing = open && path ? { path, contents: open.contents!.value } : undefined;
  return { files, ...(writing ? { writing } : {}) };
}
