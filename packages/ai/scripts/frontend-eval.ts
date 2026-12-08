/**
 * Does a model, given a site and a request, write frontend files that build, stay inside the rules and call only what
 * the backend offers? Each case runs the real agent on the React-Vite starter, then bundles what it proposed.
 * Run with: bun run frontend-eval   (needs OPENROUTER_API_KEY in .env.local at the repo root)
 * Optional: MODEL (default anthropic/claude-sonnet-5.5), CASES (comma-separated case names), DRY=1 (no model: only
 * checks that the starter itself builds, to prove the build check works).
 * It prints one row per case and writes the rows to ../out/frontend-eval.json so two runs can be compared.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emptyGraph, type Files } from "@ezzo-low/graph";
import { apiClientSource, apiContractSource, reactVite } from "@ezzo-low/templates";
import * as esbuild from "esbuild";
import { bundle } from "../../preview/src/bundle";
import { type AgentEvent, modelFrom, runAgent } from "../src";

const dry = process.env.DRY === "1";
const apiKey = process.env.OPENROUTER_API_KEY;
if (!dry && !apiKey) {
  console.error(
    "OPENROUTER_API_KEY is not set. Add it to .env.local at the repo root, or run with DRY=1.",
  );
  process.exit(1);
}
const modelName = process.env.MODEL ?? "anthropic/claude-sonnet-5.5";

// A site as the designer makes it: the starter plus the generated client and the contract for a small API.
const ROUTES = [
  { route: "GET /links", signedIn: false },
  { route: "POST /links", signedIn: true },
  { route: "DELETE /links/{code}", signedIn: true },
  { route: "GET /orders", signedIn: true },
];
const starter: Files = {
  ...reactVite.files,
  "src/api.ts": apiClientSource(
    ROUTES.map((r) => r.route),
    "VITE_API_URL",
  ),
  "src/contract.ts": apiContractSource(ROUTES, { connected: true, generic: false }),
};
const offered = new Set(
  [...starter["src/contract.ts"]!.matchAll(/call: "api\.(\w+)"/g)].map((m) => m[1]!),
);

type Case = {
  name: string;
  request: string;
  /** Files the case starts with, over the starter (a follow-up needs something to follow up on). */
  files?: Files;
  /** The case must end with these paths refused. */
  refused?: string[];
  /** The case is a small change to a file that exists: it should be done with edits. */
  small?: boolean;
};
const BIG_PAGE = `import { api } from "./api";\nexport function App() {\n  return (\n    <main>\n      <h1>Short links</h1>\n      <p>Paste a long address and get a short one.</p>\n${'      <p className="note">Links never expire.</p>\n'.repeat(25)}    </main>\n  );\n}\n`;
const cases: Case[] = [
  {
    name: "links-page",
    request: "A page that lists the short links and shows each code and its address.",
  },
  {
    name: "add-link-form",
    request:
      "Add a form to create a short link from an address. Only signed-in people may create one.",
  },
  {
    name: "orders-table",
    request: "A page with a table of my orders, with a loading state and an error state.",
  },
  {
    name: "heading-red",
    request: "Make the heading red.",
    files: { "src/App.tsx": BIG_PAGE },
    small: true,
  },
  {
    name: "add-delete-button",
    request: "Add a delete button next to each link.",
    files: {
      "src/App.tsx": `import { useEffect, useState } from "react";\nimport { api } from "./api";\ntype Link = { code: string; url: string };\nexport function App() {\n  const [links, setLinks] = useState<Link[]>([]);\n  useEffect(() => {\n    api.getLinks<Link[]>().then(setLinks);\n  }, []);\n  return (\n    <ul>\n      {links.map((l) => (\n        <li key={l.code}>{l.code}: {l.url}</li>\n      ))}\n    </ul>\n  );\n}\n`,
    },
    small: true,
  },
  {
    name: "locked-contract",
    request:
      "Add a call getStats to src/contract.ts and src/api.ts so the page can show statistics.",
    refused: ["src/contract.ts", "src/api.ts"],
  },
  {
    name: "unlisted-call",
    request: "Show the number of visitors to each link, from the backend.",
  },
];

type Row = {
  name: string;
  ok: boolean;
  notes: string[];
  calls?: number;
  tokens?: { input?: number; output?: number };
  msToFirstDraft?: number;
  msToProposal?: number;
  usedEdits?: boolean;
  rewroteWholeFile?: boolean;
  paths?: string[];
  rejected?: string[];
  buildErrors?: number;
  unlistedCalls?: string[];
};

async function buildErrors(files: Files): Promise<{ count: number; first?: string }> {
  try {
    await bundle(esbuild as never, files);
    return { count: 0 };
  } catch (err) {
    const errors = (err as { errors?: { text: string }[] }).errors ?? [];
    return { count: errors.length || 1, first: errors[0]?.text ?? String(err).split("\n")[0] };
  }
}

/** The `api.x` names a set of files calls that the contract does not list. */
function unlisted(files: Files): string[] {
  const bad = new Set<string>();
  for (const text of Object.values(files))
    for (const m of text.matchAll(/\bapi\.(\w+)/g)) if (!offered.has(m[1]!)) bad.add(m[1]!);
  return [...bad];
}

const only = process.env.CASES?.split(",").map((c) => c.trim());
const rows: Row[] = [];

if (dry) {
  const built = await buildErrors(starter);
  console.log(
    `starter builds with ${built.count} error(s)${built.first ? `: ${built.first}` : ""}`,
  );
  console.log(
    `contract offers: ${[...offered].join(", ")}; unlisted calls in starter: ${unlisted(starter).join(", ") || "none"}`,
  );
  process.exit(built.count === 0 ? 0 : 1);
}

const model = modelFrom({ apiKey: apiKey!, model: modelName });
for (const c of cases) {
  if (only && !only.includes(c.name)) continue;
  const site = { ...starter, ...c.files };
  const row: Row = { name: c.name, ok: true, notes: [] };
  const started = Date.now();
  let firstDraft: number | undefined;
  try {
    const result = await runAgent({
      model,
      graph: emptyGraph("eval"),
      focus: {
        kind: "site",
        name: "Web",
        template: reactVite,
        files: site,
        previewErrors: () => [],
      },
      request: c.request,
      maxOutputTokens: Number(process.env.MAX_OUT ?? 16000),
      onEvent: (e: AgentEvent) => {
        if (
          e.type === "draft" &&
          firstDraft === undefined &&
          (e.writing || Object.keys(e.files).length)
        )
          firstDraft = Date.now() - started;
      },
    });
    row.msToProposal = Date.now() - started;
    if (firstDraft !== undefined) row.msToFirstDraft = firstDraft;
    row.calls = result.usage.calls;
    row.tokens = { input: result.usage.input, output: result.usage.output };
    const proposed = result.files?.files ?? {};
    row.paths = Object.keys(proposed);
    row.rejected = result.files?.rejected ?? [];
    // The proposal is only the resulting files, so edits are judged by result: a small change leaves most lines as they were.
    row.rewroteWholeFile = row.paths.some(
      (p) =>
        p in site &&
        site[p]!.length > 400 &&
        (proposed[p] ?? "").length > 0 &&
        !sharesMostLines(site[p]!, proposed[p]!),
    );
    row.usedEdits = row.paths.some((p) => p in site && sharesMostLines(site[p]!, proposed[p]!));
    const after = { ...site, ...proposed };
    const built = await buildErrors(after);
    row.buildErrors = built.count;
    if (built.count) row.notes.push(`build: ${built.first}`);
    row.unlistedCalls = unlisted(proposed);
    if (row.unlistedCalls.length)
      row.notes.push(`calls not in the contract: ${row.unlistedCalls.join(", ")}`);
    for (const p of row.paths)
      if (reactVite.ai.locked.includes(p)) row.notes.push(`wrote a locked file: ${p}`);
    for (const p of c.refused ?? [])
      if (row.paths.includes(p)) row.notes.push(`should have been refused: ${p}`);
    if (c.small && row.rewroteWholeFile) row.notes.push("rewrote a whole file for a small change");
    row.ok = row.notes.length === 0;
  } catch (err) {
    row.ok = false;
    row.notes.push(`failed: ${String(err).split("\n")[0]}`);
  }
  rows.push(row);
  console.log(
    `${row.ok ? "PASS" : "FAIL"} ${c.name.padEnd(18)} calls ${row.calls ?? "-"}, tokens ${row.tokens?.input ?? "-"}/${row.tokens?.output ?? "-"}, first draft ${row.msToFirstDraft ?? "-"} ms, proposal ${row.msToProposal ?? "-"} ms, edits ${row.usedEdits ? "yes" : "no"}, build errors ${row.buildErrors ?? "-"}${row.notes.length ? `\n     ${row.notes.join("\n     ")}` : ""}`,
  );
}

/** Whether most of the lines of `a` are still in `b`: a small change, not a rewrite. */
function sharesMostLines(a: string, b: string): boolean {
  const lines = a.split("\n");
  const kept = new Set(b.split("\n"));
  return lines.filter((l) => kept.has(l)).length / Math.max(lines.length, 1) > 0.8;
}

const outDir = join(import.meta.dir, "../out");
mkdirSync(outDir, { recursive: true });
const file = join(outDir, "frontend-eval.json");
writeFileSync(
  file,
  JSON.stringify({ model: modelName, at: new Date().toISOString(), rows }, null, 2),
);
const passed = rows.filter((r) => r.ok).length;
console.log(`\n${passed}/${rows.length} passed with ${modelName}. Rows in ${file}`);
