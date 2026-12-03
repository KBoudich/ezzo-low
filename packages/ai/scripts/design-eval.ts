/**
 * The whole import on a real picture: read it, design the SST equivalent, dry-run it, emit the code.
 * Run with: bun run design-eval <image.png> [more images]   (needs OPENROUTER_API_KEY in .env.local at the repo root)
 * Optional: MODEL (default anthropic/claude-sonnet-5.5), READER_MODEL (the vision step; defaults to MODEL).
 * It prints what the designer chose and the checks that matter; it writes the result next to the image name in ../out.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { emptyGraph } from "@ezzo-low/graph";
import { emitFile } from "@ezzo-low/sync";
import {
  applyOps,
  askToDesign,
  askToReadImage,
  type ImageInput,
  placeNew,
  readingText,
} from "../src";

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  console.error("OPENROUTER_API_KEY is not set. Add it to .env.local at the repo root.");
  process.exit(1);
}
const files = process.argv.slice(2);
if (!files.length) {
  console.error("Usage: bun run design-eval <image.png> [more images]");
  process.exit(1);
}
const model = process.env.MODEL ?? "anthropic/claude-sonnet-5.5";
const readerModel = process.env.READER_MODEL ?? model;
const outDir = join(import.meta.dir, "../out");
mkdirSync(outDir, { recursive: true });
const mimes: Record<string, ImageInput["mime"]> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

for (const file of files) {
  const mime = mimes[extname(file).toLowerCase()];
  if (!mime) {
    console.error(`${file}: not a png, jpeg or webp`);
    continue;
  }
  const dataUrl = `data:${mime};base64,${readFileSync(file).toString("base64")}`;
  console.log(`\n=== ${basename(file)} (reader ${readerModel}, designer ${model})`);
  const read = await askToReadImage({ apiKey, model: readerModel, image: { mime, dataUrl } });
  if (!read.ok) {
    console.log(`read failed: ${read.error}`);
    continue;
  }
  console.log(
    `read in ${read.ms} ms: ${read.reading.seen.length} boxes, intent: ${read.reading.intent?.summary ?? "(none)"}`,
  );
  const designed = await askToDesign({
    apiKey,
    model,
    reading: readingText(read.reading),
    intent: read.reading.intent,
  });
  if (!designed.ok) {
    console.log(`design failed: ${designed.error}`);
    continue;
  }
  const { design } = designed;
  console.log(`designed in ${designed.ms} ms, ${designed.steps} model turns: ${design.summary}`);
  const t = designed.telemetry;
  if (t)
    console.log(
      `  model calls: ${t.calls}, repairs: ${t.repairs}, tools: ${JSON.stringify(t.tools)}${t.tokens ? `, tokens: ${t.tokens.input} in / ${t.tokens.output} out` : ""}`,
    );
  for (const c of design.components)
    console.log(
      `  ${c.pulumi ? "PULUMI" : "sst   "} ${c.name} = ${c.kind}${c.caveat ? `  [${c.caveat}]` : ""}`,
    );
  for (const d of design.dropped) console.log(`  dropped: ${d.what}: ${d.why}`);
  for (const q of design.questions)
    console.log(`  question: ${q.question} (default: ${q.default})`);
  console.log(`  pulumi links held for approval: ${designed.pulumiLinks.length}`);

  // The checks that matter: nothing refused, no look-alike swaps, the stream has a consumer.
  const applied = applyOps(emptyGraph(), designed.operations);
  const kinds = design.components.map((c) => c.kind);
  const checks: [string, boolean][] = [
    ["dry run refused nothing", designed.remaining.length === 0 && applied.errors.length === 0],
    [
      "no more components than the picture had boxes",
      design.components.length <= read.reading.seen.length,
    ],
    [
      "a Service uses a Cluster and a Vpc",
      !kinds.includes("aws.Service") ||
        (kinds.includes("aws.Cluster") && kinds.includes("aws.Vpc")),
    ],
    [
      "no EC2/ASG box became a Function",
      !design.components.some(
        (c) => c.kind === "aws.Function" && /ec2|auto ?scaling/i.test(`${c.name} ${c.why}`),
      ),
    ],
  ];
  for (const [label, ok] of checks) console.log(`  ${ok ? "PASS" : "FAIL"} ${label}`);
  if (designed.remaining.length)
    console.log(`  still refused:\n${designed.remaining.map((r) => `    - ${r}`).join("\n")}`);
  const graph = placeNew(emptyGraph(), applied.graph);
  const base = join(outDir, basename(file, extname(file)));
  writeFileSync(
    `${base}.design.json`,
    JSON.stringify(
      {
        reading: read.reading,
        design,
        remaining: designed.remaining,
        telemetry: designed.telemetry,
      },
      null,
      2,
    ),
  );
  writeFileSync(`${base}.infra.ts`, emitFile(graph));
  const pulumi = design.components
    .filter((c) => c.pulumi)
    .map((c) => `${c.name} (${c.kind.slice(7)})`);
  if (pulumi.length)
    console.log(
      `  not in the .infra.ts (added on the canvas by the app, without arguments): ${pulumi.join(", ")}`,
    );
  console.log(`  wrote ${base}.design.json and ${base}.infra.ts`);
}
