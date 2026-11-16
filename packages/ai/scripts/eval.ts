/**
 * Does a model, given the catalog and the canvas, produce valid operations?
 * Run with: bun run ai:eval   (needs OPENROUTER_API_KEY in .env.local at the repo root)
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emitFile } from "@ezzo-low/sync";
import { applyOps, askForOps, layout, userPrompt } from "../src";
import { cases } from "./cases";

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  console.error(
    "OPENROUTER_API_KEY is not set. Copy .env.example to .env.local at the repo root and add your key.",
  );
  process.exit(1);
}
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
      let feedback: string | undefined;
      let result = { graph: c.start, errors: ["no response"], applied: 0 };
      // One retry with the validation errors fed back, which is what the product would do.
      for (let attempt = 1; attempt <= 2; attempt++) {
        const r = await askForOps({
          apiKey,
          model,
          user: userPrompt(c.start, c.request),
          feedback,
        });
        row.attempts = attempt;
        row.ms += r.ms;
        row.tokens += (r.usage?.prompt_tokens ?? 0) + (r.usage?.completion_tokens ?? 0);
        result =
          r.operations === undefined
            ? { graph: c.start, errors: [`no tool call: ${r.raw}`], applied: 0 }
            : applyOps(c.start, r.operations);
        if (attempt === 1) row.firstTryClean = result.errors.length === 0;
        if (result.errors.length === 0) break;
        feedback = result.errors.join("\n");
      }
      row.clean = result.errors.length === 0;
      const intent = c.check(result.graph);
      row.intentOk = row.clean && intent.length === 0;
      row.problems = [...result.errors, ...intent];
      if (row.clean) {
        row.file = `${model.replace(/[^a-z0-9]+/gi, "-")}--${c.id}.ts`;
        writeFileSync(join(evalDir, row.file), emitFile(layout(result.graph)));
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
writeFileSync(join(outDir, "eval-results.json"), `${JSON.stringify(rows, null, 2)}\n`);
rmSync(evalDir, { recursive: true, force: true });
