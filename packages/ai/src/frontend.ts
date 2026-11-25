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

/** Keeps only writes the model is allowed to make for this template: no locked files, no path tricks. */
export function checkWrites(raw: unknown, t: Template): Writes {
  const files: Files = {};
  const rejected: string[] = [];
  if (!Array.isArray(raw)) return { files, rejected: ["files must be an array"] };
  for (const f of raw as { path?: unknown; contents?: unknown }[]) {
    if (typeof f?.path !== "string" || typeof f.contents !== "string") {
      rejected.push("a file without a path or contents");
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
    else files[path] = f.contents;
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
