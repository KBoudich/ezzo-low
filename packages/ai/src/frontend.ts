import type { Files } from "@ezzo-low/graph";
import { OPENROUTER } from "./model";

export const frontendSystemPrompt = `You build React frontends by writing files. Call the tool write_files exactly once.

Project: React 18 + Vite + Tailwind CSS 3, TypeScript. Entry is src/main.tsx, which renders <App /> from src/App.tsx.
Rules:
- Write complete file contents, never fragments or diffs.
- Use only react, react-dom and Tailwind utility classes. Do not add npm packages.
- Call the backend only through the existing client in src/api.ts. Do not change src/api.ts, package.json or config files.
- You may add files under src/. Keep src/App.tsx exporting a component named App.`;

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

/** Files the model may read but never write: generated from the canvas or project configuration. */
export const LOCKED_FRONTEND_FILES = new Set([
  "src/api.ts",
  "package.json",
  "vite.config.ts",
  "postcss.config.js",
  "tailwind.config.js",
  "index.html",
]);

export type Writes = { files: Files; rejected: string[] };

/** Keeps only writes the model is allowed to make: inside src/, not locked, no path tricks. */
export function checkWrites(raw: unknown): Writes {
  const files: Files = {};
  const rejected: string[] = [];
  if (!Array.isArray(raw)) return { files, rejected: ["files must be an array"] };
  for (const f of raw as { path?: unknown; contents?: unknown }[]) {
    if (typeof f?.path !== "string" || typeof f.contents !== "string") {
      rejected.push("a file without a path or contents");
      continue;
    }
    const path = f.path.replace(/^\.?\//, "");
    if (LOCKED_FRONTEND_FILES.has(path)) rejected.push(`${path} is locked`);
    else if (!path.startsWith("src/") || path.split("/").includes(".."))
      rejected.push(`${path} is outside src/`);
    else files[path] = f.contents;
  }
  return { files, rejected };
}

/** One model call that must answer with files for the frontend. */
export async function askForFiles(opts: {
  apiKey: string;
  model: string;
  /** Files shown to the model as context. */
  context: Files;
  request: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}): Promise<Writes & { ms: number; tokens?: number }> {
  const started = Date.now();
  const shown = Object.entries(opts.context)
    .map(([path, contents]) => `--- ${path}\n${contents}`)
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
          { role: "system", content: frontendSystemPrompt },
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
    ...checkWrites(parsed.files),
    ms: Date.now() - started,
    tokens: body.usage?.total_tokens,
  };
}
