/**
 * Does a model, given the catalog and the canvas, produce valid operations?
 * Run with: bun run ai:eval   (needs OPENROUTER_API_KEY in .env.local at the repo root)
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { components } from "@ezzo-low/catalog";
import { emitFile } from "@ezzo-low/sync";
import {
  applyOps,
  askForOps,
  describeChange,
  layout,
  OFFERED,
  placeNew,
  type Turn,
  userPrompt,
  WIDE,
} from "../src";
import { cases } from "./cases";

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  console.error(
    "OPENROUTER_API_KEY is not set. Copy .env.example to .env.local at the repo root and add your key.",
  );
  process.exit(1);
}
// Palette: "small" (default), "wide" or "all". The cases that need more than the small one only run on the others.
const palette = process.env.PALETTE ?? "small";
const offered = palette === "all" ? [...components.keys()] : palette === "wide" ? WIDE : OFFERED;
const models = (
  process.env.SPIKE_MODELS ||
  "anthropic/claude-sonnet-5.5,anthropic/claude-haiku-5.5,openai/gpt-6-luna,deepseek/deepseek-v4.1-flash"
)
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

// Generated code is typechecked inside the sample project, which already has SST's types installed.
const project = join(import.meta.dir, "../../catalog/sst-project");
const evalDir = join(project, "ai-eval");
const canTypecheck = existsSync(join(project, ".sst/platform"));
rmSync(evalDir, { recursive: true, force: true });
mkdirSync(evalDir, { recursive: true });
const outDir = join(import.meta.dir, "../out");
mkdirSync(outDir, { recursive: true });

type Row = {
  model: string;
  case: string;
  firstTryClean: boolean;
  clean: boolean;
  intentOk: boolean;
  attempts: number;
  ms: number;
  tokens: number;
  problems: string[];
  file?: string;
  typecheck?: boolean;
};
const rows: Row[] = [];

for (const model of models) {
  for (const c of cases) {
    if (c.wide && palette === "small") continue;
    const row: Row = {
      model,
      case: c.id,
      firstTryClean: false,
      clean: false,
      intentOk: false,
      attempts: 0,
      ms: 0,
      tokens: 0,
      problems: [],
    };
    rows.push(row);
    try {
      // A case is one request, or a conversation of several on the result of the last.
      const requests = [c.request, ...(c.followUps ?? [])];
      let graph = c.start;
      const history: Turn[] = [];
      let allClean = true;
      let firstTry = true;
      const problems: string[] = [];
      for (const request of requests) {
        let feedback: string | undefined;
        let result = { graph, errors: ["no response"], applied: 0, incomplete: [] as string[] };
        // One retry with the problems fed back, which is what the product does.
        for (let attempt = 1; attempt <= 2; attempt++) {
          const r = await askForOps({
            apiKey,
            model,
            offered,
            user: userPrompt(graph, request, history),
            feedback,
          });
          row.attempts = Math.max(row.attempts, attempt);
          row.ms += r.ms;
          row.tokens += (r.usage?.prompt_tokens ?? 0) + (r.usage?.completion_tokens ?? 0);
          result =
            r.operations === undefined
              ? { graph, errors: [`no tool call: ${r.raw}`], applied: 0, incomplete: [] }
              : applyOps(graph, r.operations);
          const bad = [...result.errors, ...result.incomplete];
          if (attempt === 1 && bad.length) firstTry = false;
          if (bad.length === 0) break;
          feedback = bad.join("\n");
        }
        const bad = [...result.errors, ...result.incomplete];
        if (bad.length) {
          allClean = false;
          problems.push(...bad);
        }
        const next = placeNew(graph, result.graph);
        history.push({ request, summary: describeChange(graph, next) });
        graph = next;
      }
      row.firstTryClean = firstTry;
      row.clean = allClean;
      const intent = c.check(graph);
      row.intentOk = allClean && intent.length === 0;
      row.problems = [...problems, ...intent];
      if (allClean) {
        row.file = `${model.replace(/[^a-z0-9]+/gi, "-")}--${c.id}.ts`;
        writeFileSync(join(evalDir, row.file), emitFile(layout(graph)));
      }
    } catch (err) {
      row.problems = [String(err)];
    }
    console.log(
      `${row.intentOk ? "PASS" : row.clean ? "WRONG" : "INVALID"}  ${model}  ${c.id}  attempts=${row.attempts} ${row.ms}ms${row.problems.length ? `\n      ${row.problems.join("\n      ")}` : ""}`,
    );
  }
}

if (canTypecheck) {
  let output = "";
  try {
    writeFileSync(
      join(evalDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
        },
        include: ["../sst.config.ts", "."],
      }),
    );
    execFileSync("bunx", ["tsc", "-p", evalDir], { cwd: project, encoding: "utf8", stdio: "pipe" });
  } catch (err) {
    output = String((err as { stdout?: string }).stdout ?? err);
  }
  for (const r of rows) if (r.file) r.typecheck = !output.includes(`ai-eval/${r.file}`);
  // SST's own sources may report errors under our TypeScript version; only ours matter.
  const ours = output.split("\n").filter((l) => l.includes("ai-eval/"));
  if (ours.length) console.log(`\ntypecheck errors:\n${ours.slice(0, 20).join("\n")}`);
} else {
  console.log("\n(skipped typecheck: run `bun run catalog:extract` first)");
}

console.log(
  "\nmodel".padEnd(40),
  "valid 1st try",
  "valid",
  "does what was asked",
  "typechecks",
  "avg s",
  "avg tokens",
);
for (const model of models) {
  const mine = rows.filter((r) => r.model === model);
  const n = mine.length;
  const count = (f: (r: Row) => boolean | undefined) => `${mine.filter(f).length}/${n}`;
  console.log(
    model.padEnd(39),
    count((r) => r.firstTryClean).padEnd(13),
    count((r) => r.clean).padEnd(5),
    count((r) => r.intentOk).padEnd(19),
    count((r) => r.typecheck).padEnd(10),
    (mine.reduce((a, r) => a + r.ms, 0) / n / 1000).toFixed(1).padEnd(5),
    Math.round(mine.reduce((a, r) => a + r.tokens, 0) / n),
  );
}
writeFileSync(join(outDir, `eval-results-${palette}.json`), `${JSON.stringify(rows, null, 2)}\n`);
rmSync(evalDir, { recursive: true, force: true });
