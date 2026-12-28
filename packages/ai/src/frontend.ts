import type { Files } from "@ezzo-low/graph";
import type { Template } from "@ezzo-low/templates";
import { OPENROUTER } from "./model";

/** What the model is told about the project it is writing for. */
export function frontendSystemPrompt(t: Template): string {
  return `You build web frontends by writing files. Call the tool write_files exactly once.

Project: ${t.ai.summary}
Rules:
- Write complete file contents, never fragments or diffs.
${t.ai.rules.map((r) => `- ${r}`).join("\n")}
- Call the backend only through the existing client in ${t.ai.apiClient}. Do not change it, package.json or config files.
- ${t.ai.contract} lists what the backend offers (calls, methods, paths, which need sign-in). It is generated and locked. Call only what it lists. It says nothing about request or response bodies, so do not assume their shapes.
- You may only write files under: ${t.ai.writable.join(", ")}`;
}

const writeFilesTool = {
  type: "function",
  function: {
    name: "write_files",
    description: "Create or replace project files.",
    parameters: {
      type: "object",
      required: ["files"],
      properties: {
        files: {
          type: "array",
          items: {
            type: "object",
            required: ["path", "contents"],
            properties: { path: { type: "string" }, contents: { type: "string" } },
          },
        },
      },
    },
  },
} as const;

export type Writes = { files: Files; rejected: string[] };

/**
 * One spelling per file: `src/./api.ts`, `src//api.ts` and `./src/api.ts` are all `src/api.ts`, so the locked
 * and writable checks cannot be dodged. Anything that leaves the folder, is absolute, uses backslashes or
 * control characters, or is empty is refused (undefined).
 */
export function canonicalPath(raw: string): string | undefined {
  if (raw.length === 0 || raw.length > 300 || raw.includes("\\")) return undefined;
  // No control characters (newlines, NUL and the like) in a file name.
  if ([...raw].some((ch) => ch.charCodeAt(0) < 32)) return undefined;
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return undefined;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return undefined;
    parts.push(part);
  }
  return parts.length ? parts.join("/") : undefined;
}

/**
 * Whether a path is one of the template's locked files. Case does not matter: on a case-insensitive disk (macOS,
 * Windows) `src/Contract.ts` is the same file as `src/contract.ts`.
 */
export function isLocked(t: Template, path: string): boolean {
  const lower = path.toLowerCase();
  return t.ai.locked.some((l) => l.toLowerCase() === lower);
}

/**
 * Applies search-and-replace edits to a file's text. Every `search` must be in the text exactly once, so an edit
 * that is ambiguous or stale is refused instead of landing in the wrong place; edits apply in order.
 */
export function applyEdits(text: string, edits: unknown): { text: string } | { error: string } {
  if (!Array.isArray(edits) || edits.length === 0) return { error: "edits must be a list" };
  // Models write line breaks as \n. A file that uses \r\n is matched as if it used \n, and keeps \r\n afterwards.
  const crlf = text.includes("\r\n");
  const lf = (s: string) => (crlf ? s.replace(/\r\n/g, "\n") : s);
  let current = lf(text);
  for (const [i, e] of (edits as { search?: unknown; replace?: unknown }[]).entries()) {
    if (typeof e?.search !== "string" || typeof e.replace !== "string")
      return { error: `edit ${i + 1} needs search and replace text` };
    if (e.search.length === 0) return { error: `edit ${i + 1} has an empty search` };
    const search = lf(e.search);
    const first = current.indexOf(search);
    if (first === -1) return { error: `edit ${i + 1}: the search text is not in the file` };
    if (current.indexOf(search, first + 1) !== -1)
      return {
        error: `edit ${i + 1}: the search text is in the file more than once; add surrounding lines`,
      };
    current = current.slice(0, first) + lf(e.replace) + current.slice(first + search.length);
  }
  return { text: crlf ? current.replace(/\n/g, "\r\n") : current };
}

/** Code that sends data out, runs text as code or leaves the page: a site reaches its backend only through the generated client. */
const DANGEROUS: [string, RegExp][] = [
  [
    "a direct network call (fetch, XMLHttpRequest, sendBeacon)",
    /\b(?:fetch|sendBeacon)\s*\(|\bXMLHttpRequest\b/g,
  ],
  ["a WebSocket or EventSource", /\b(?:WebSocket|EventSource)\s*\(/g],
  ["eval or new Function", /\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(\s*["'`]/g],
  [
    "a script, frame or form that points to another site",
    /<(?:script|iframe|form)\b[^>]*\b(?:src|action)\s*=\s*["'{`]?\s*(?:https?:)?\/\//gi,
  ],
  ["an import from a URL", /\b(?:from|import)\s*\(?\s*["'`]\s*(?:https?:)?\/\//g],
  ["a javascript: URL", /javascript\s*:/gi],
  [
    "moving the page to another address",
    /\b(?:window\.|document\.|self\.|top\.)?location(?:\.href)?\s*=[^=]|\blocation\.(?:assign|replace)\s*\(/g,
  ],
];

/** The text without comments, so a comment that mentions fetch( is not a call. A rough strip: it is a guard, not a parser. */
const withoutComments = (t: string) =>
  t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[\s;{}(,])\/\/[^\n]*/g, "$1");

/**
 * What this write adds that the site must not do. Counted against the version before, so a file that already had
 * such a line (planted or not) can still be edited elsewhere; only more of it is refused.
 * Honest limit: text built at run time ("fe" + "tch", globalThis[name]) is not caught; the preview sandbox and
 * the person's Accept are the other layers.
 */
export function dangerousAdditions(before: string | undefined, after: string): string[] {
  const a = withoutComments(after);
  const b = before === undefined ? "" : withoutComments(before);
  const count = (t: string, re: RegExp) => (t.match(re) ?? []).length;
  return DANGEROUS.filter(([, re]) => count(a, re) > count(b, re)).map(([what]) => what);
}

const unsafe = (path: string, what: string[]) =>
  `${path} would add ${what.join(" and ")}; a site reaches its backend only through the generated client, and the person did not ask for code like this`;

type Entry = { path?: unknown; contents?: unknown; edits?: unknown };

/**
 * Seen from DeepSeek: one file sent as two entries, the path in one and the contents (or edits) in the next. That
 * exact pair is joined back into one entry; everything else is left as sent, and the joined entry is checked like any.
 */
function mergeSplitEntries(raw: Entry[]): Entry[] {
  const out: Entry[] = [];
  for (let i = 0; i < raw.length; i++) {
    const f = raw[i];
    const next = raw[i + 1];
    const pathOnly =
      typeof f?.path === "string" && f.contents === undefined && f.edits === undefined;
    const bodyOnly =
      next && next.path === undefined && (next.contents !== undefined || next.edits !== undefined);
    if (pathOnly && bodyOnly) {
      out.push({ ...next, path: f.path });
      i++;
    } else out.push(f as Entry);
  }
  return out;
}

/**
 * Keeps only writes the model is allowed to make for this template: no locked files, no path tricks. A file is given
 * whole (`contents`) or as `edits` to the version in `base` (what the site has now, plus anything already proposed).
 */
export function checkWrites(raw: unknown, t: Template, base: Files = {}): Writes {
  const files: Files = {};
  const rejected: string[] = [];
  if (!Array.isArray(raw)) return { files, rejected: ["files must be an array"] };
  for (const f of mergeSplitEntries(raw as Entry[])) {
    if (typeof f?.path !== "string") {
      rejected.push("a file without a path");
      continue;
    }
    // Seen from cheap models: the path alone, sent again and again. Say exactly what is missing.
    if (typeof f.contents !== "string" && f.edits === undefined) {
      rejected.push(
        `${f.path.slice(0, 120)} came with neither contents nor edits: send the complete file text as "contents", or "edits" as a list of { search, replace }`,
      );
      continue;
    }
    if (typeof f.contents === "string" && f.edits !== undefined) {
      rejected.push(`${f.path.slice(0, 120)} has both contents and edits; send one of them`);
      continue;
    }
    const path = canonicalPath(f.path);
    if (path === undefined) {
      rejected.push(`${f.path.slice(0, 120)} is not a plain project path`);
      continue;
    }
    const inside = t.ai.writable.some((prefix) => path.startsWith(prefix));
    if (isLocked(t, path)) rejected.push(`${path} is locked`);
    else if (!inside) rejected.push(`${path} is outside ${t.ai.writable.join(", ")}`);
    else if (typeof f.contents === "string") {
      const bad = dangerousAdditions(base[path], f.contents);
      if (bad.length) rejected.push(unsafe(path, bad));
      else files[path] = f.contents;
    } else {
      // An earlier entry for the same path in this call is what a later edit applies to.
      const before = Object.hasOwn(files, path) ? files[path] : base[path];
      if (before === undefined) {
        rejected.push(`${path} has no current version to edit; send its whole contents`);
        continue;
      }
      const edited = applyEdits(before, f.edits);
      if ("error" in edited) rejected.push(`${path}: ${edited.error}`);
      else {
        const bad = dangerousAdditions(before, edited.text);
        if (bad.length) rejected.push(unsafe(path, bad));
        else files[path] = edited.text;
      }
    }
  }
  return { files, rejected };
}

const CANVAS_MANAGED_FILES = new Set(["infra/app.ts", "sst.config.ts", "lowcode/app.graph.json"]);
const CANVAS_WRITABLE_EXACT = new Set(["package.json", "tsconfig.json", "Dockerfile"]);
const CANVAS_WRITABLE_PREFIXES = ["packages/", "src/", "apps/"];

/**
 * Whether a canonical project path may be edited by the Canvas Assistant's file tools.
 * Blocks managed infra/graph files (owned by canvas graph tools), CI workflows, secrets, and VCS dirs.
 */
export function isCanvasProjectFileWritable(path: string): boolean {
  const lower = path.toLowerCase();
  if (CANVAS_MANAGED_FILES.has(lower)) return false;
  if (
    lower.startsWith(".git") ||
    lower.startsWith(".sst/") ||
    lower.startsWith("node_modules/") ||
    lower.startsWith(".env") ||
    lower.includes("/.env")
  ) {
    return false;
  }
  if (CANVAS_WRITABLE_EXACT.has(path)) return true;
  return CANVAS_WRITABLE_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Validates file proposals from the Canvas Assistant (handlers, Workers, Durable Objects, package.json, Dockerfile).
 * Enforces canonical paths, blocks managed infra/CI/env files, and applies exact search/replace edits.
 */
export function checkProjectWrites(raw: unknown, base: Files = {}): Writes {
  const files: Files = {};
  const rejected: string[] = [];
  if (!Array.isArray(raw)) return { files, rejected: ["files must be an array"] };
  for (const f of mergeSplitEntries(raw as Entry[])) {
    if (typeof f?.path !== "string") {
      rejected.push("a file without a path");
      continue;
    }
    if (typeof f.contents !== "string" && f.edits === undefined) {
      rejected.push(
        `${f.path.slice(0, 120)} came with neither contents nor edits: send the complete file text as "contents", or "edits" as a list of { search, replace }`,
      );
      continue;
    }
    if (typeof f.contents === "string" && f.edits !== undefined) {
      rejected.push(`${f.path.slice(0, 120)} has both contents and edits; send one of them`);
      continue;
    }
    const path = canonicalPath(f.path);
    if (path === undefined) {
      rejected.push(`${f.path.slice(0, 120)} is not a plain project path`);
      continue;
    }
    if (!isCanvasProjectFileWritable(path)) {
      rejected.push(
        `${path} is locked or managed by the canvas (edit infrastructure via propose_canvas_changes)`,
      );
      continue;
    }
    if (typeof f.contents === "string") {
      files[path] = f.contents;
    } else {
      const before = Object.hasOwn(files, path) ? files[path] : base[path];
      if (before === undefined) {
        rejected.push(`${path} has no current version to edit; send its whole contents`);
        continue;
      }
      const edited = applyEdits(before, f.edits);
      if ("error" in edited) rejected.push(`${path}: ${edited.error}`);
      else files[path] = edited.text;
    }
  }
  return { files, rejected };
}

/** One model call that must answer with files for the frontend. */
export async function askForFiles(opts: {
  apiKey: string;
  model: string;
  template: Template;
  /** The site's current files, relative to its folder. Defaults to the template's starter. */
  files?: Files;
  request: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}): Promise<Writes & { ms: number; tokens?: number }> {
  const started = Date.now();
  const current = opts.files ?? opts.template.files;
  const shown = opts.template.ai.context
    .filter((path) => path in current)
    .map((path) => `--- ${path}\n${current[path]}`)
    .join("\n");
  const send = (toolChoice: unknown) =>
    (opts.fetch ?? fetch)(`${opts.baseUrl ?? OPENROUTER}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        "Content-Type": "application/json",
        "X-Title": "ezzo-low",
      },
      body: JSON.stringify({
        model: opts.model,
        temperature: 0,
        messages: [
          { role: "system", content: frontendSystemPrompt(opts.template) },
          { role: "user", content: `Existing files:\n${shown}\nRequest: ${opts.request}` },
        ],
        tools: [writeFilesTool],
        tool_choice: toolChoice,
      }),
    });
  let res = await send({ type: "function", function: { name: "write_files" } });
  let text = await res.text();
  // Some models refuse a forced tool call; let those choose.
  if (res.status === 400 && text.includes("tool_choice")) {
    res = await send("auto");
    text = await res.text();
  }
  if (!res.ok) throw new Error(`Model provider answered ${res.status}: ${text.slice(0, 300)}`);
  const body = JSON.parse(text);
  const args = body.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
  if (!args) throw new Error("The model did not call write_files.");
  const parsed = typeof args === "string" ? JSON.parse(args) : args;
  return {
    ...checkWrites(parsed.files, opts.template),
    ms: Date.now() - started,
    tokens: body.usage?.total_tokens,
  };
}
