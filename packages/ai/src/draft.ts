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
  let from = i + 1;
  let j = from;
  const unfinished = (upTo = s.length): Str => {
    out += s.slice(from, upTo);
    // Half of a surrogate pair is not a character yet.
    const last = out.charCodeAt(out.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
    return { value: out, next: s.length, closed: false };
  };
  while (j < s.length) {
    const ch = s.charCodeAt(j);
    if (ch === 0x22) return { value: out + s.slice(from, j), next: j + 1, closed: true };
    if (ch !== 0x5c) {
      j++;
      continue;
    }
    out += s.slice(from, j);
    from = j;
    const esc = s[j + 1];
    // An escape cut in half is not text yet.
    if (esc === undefined) return unfinished(j);
    if (esc === "u") {
      const hex = s.slice(j + 2, j + 6);
      if (hex.length < 4) return unfinished(j);
      out += String.fromCharCode(Number.parseInt(hex, 16) || 0);
      j += 6;
    } else {
      const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };
      out += map[esc] ?? esc;
      j += 2;
    }
    from = j;
  }
  return unfinished();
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

/** Where the items of the top-level `files` array start, or undefined if that has not arrived. */
function filesArray(s: string): number | undefined {
  let i = s.indexOf("{");
  if (i === -1) return undefined;
  i++;
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i]!)) i++;
    if (s[i] !== '"') return undefined;
    const key = readString(s, i);
    if (!key.closed) return undefined;
    i = key.next;
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (s[i] !== ":") return undefined;
    i++;
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (key.value === "files") return s[i] === "[" ? i + 1 : undefined;
    const end = skipValue(s, i);
    if (end === undefined) return undefined;
    i = end;
  }
  return undefined;
}

/** Every file object in `{"files":[...]}` as far as the text has arrived. */
function entries(s: string): Entry[] {
  let i = filesArray(s);
  if (i === undefined) return [];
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
    .filter((e) => e.done && e.path !== undefined && e.contents?.closed && !e.edits)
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
