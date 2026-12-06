/**
 * The import on real pictures with several models, side by side: read the picture, design the SST system, dry-run it,
 * and score what matters. Spends the OPENROUTER_API_KEY in .env.local, so it stops itself when a token budget is used up.
 *
 * Run: bun run compare-eval [--set hybrid] --models anthropic/claude-sonnet-5.5,openai/gpt-6-luna [--only whatsapp,tinder] [--budget 1500000]
 * Writes out/compare/<model>/<picture>.json and out/compare/summary.json. Every model reads and designs end to end,
 * as the app does when one model is chosen for both steps.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { components } from "@ezzo-low/catalog";
import { ALL_CLOUDS, type Cloud, emptyGraph } from "@ezzo-low/graph";
import { applyOps, askToDesign, askToReadImage, cloudsFor, readingText } from "../src";

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  console.error("OPENROUTER_API_KEY is not set. Add it to .env.local at the repo root.");
  process.exit(1);
}
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const models = (arg("models") ?? "anthropic/claude-sonnet-5.5").split(",");
const only = arg("only")?.split(",");
const set = arg("set") ?? "aws";
/** Enabled clouds on the target stack: both on by default, matching a fresh stack; pass --clouds aws or --clouds cloudflare to exclude one. */
const declaredClouds: Cloud[] = arg("clouds")
  ? ALL_CLOUDS.filter((c) => arg("clouds")!.split(",").includes(c))
  : [...ALL_CLOUDS];
const home = declaredClouds.includes("aws") ? "aws" : "cloudflare";
const budget = Number(arg("budget") ?? 1_500_000);
/** A hard dollar cap on this run, from the cost the provider reports. Small on purpose: raise it deliberately. */
const maxUsd = Number(arg("max-usd") ?? 0.5);
const root = join(import.meta.dir, "../../..");

/** What each picture must become. Each group is "one of these". Judged on the kinds, not the names. */
type Case = { file: string; must: string[][]; mustNot?: string[] };
const SQL = ["aws.Aurora", "aws.Postgres", "aws.Mysql"];
const cases: Case[] = [
  {
    file: "whatsapp-telegram-aws-architecture.png",
    must: [["aws.ApiGatewayWebSocket"], ["aws.Queue"], ["aws.Dynamo"]],
  },
  {
    file: "tinder-aws-architecture.png",
    must: [["aws.ApiGatewayWebSocket"], ["aws.Bucket"], ["aws.Function"], ["aws.Dynamo"]],
  },
  {
    file: "twitter-aws-architecture.png",
    must: [["aws.KinesisStream"], ["aws.Queue"], ["aws.Dynamo", "aws.Redis"]],
  },
  {
    file: "ticketmaster-fandango-aws-architecture.png",
    must: [["aws.Service", "aws.Function"], ["aws.Dynamo"], SQL, ["aws.Redis"]],
  },
  {
    file: "shopify-aws-architecture.png",
    must: [["aws.Service"], SQL, ["aws.Dynamo"], ["aws.KinesisStream"]],
  },
  {
    file: "url-shortener-aws-architecture.png",
    must: [["aws.Service", "aws.Function"], ["aws.Redis"], ["aws.Dynamo", ...SQL]],
  },
  {
    file: "amazon-flipkart-aws-architecture.png",
    must: [
      ["aws.ApiGatewayV2"],
      ["aws.Function"],
      ["aws.Queue"],
      ["aws.Dynamo"],
      SQL,
      ["aws.Bucket"],
    ],
  },
  {
    file: "youtube-netflix-aws-architecture.png",
    must: [["aws.Bucket"], ["aws.Function"], ["aws.Router", "aws.Cdn"]],
  },
];

const CF = (k: string) => `cloudflare.${k}`;
/** The hybrid set: Cloudflare at the edge, AWS for the core. A group is "one of these". */
const hybridCases: Case[] = [
  {
    file: "whatsapp-telegram-hybrid-cf-aws-architecture.png",
    must: [[CF("DurableObject")], [CF("Worker")], ["aws.Queue", CF("Queue")], ["aws.Dynamo"]],
  },
  {
    file: "youtube-netflix-hybrid-cf-aws-architecture.png",
    must: [
      [CF("Bucket")],
      [CF("Worker"), CF("StaticSiteV2")],
      ["aws.Bucket"],
      ["aws.StepFunctions", "aws.Function"],
      ["aws.OpenSearch"],
    ],
  },
  {
    file: "twitter-hybrid-cf-aws-architecture.png",
    must: [[CF("Worker")], [CF("Kv")], ["aws.KinesisStream"], ["aws.Queue"], ["aws.Dynamo"]],
  },
  {
    file: "tinder-hybrid-cf-aws-architecture.png",
    must: [
      [CF("DurableObject")],
      [CF("Worker")],
      [CF("Bucket")],
      ["aws.Function"],
      ["aws.OpenSearch"],
      ["aws.Dynamo"],
    ],
  },
  {
    file: "ticketmaster-fandango-hybrid-cf-aws-architecture.png",
    must: [[CF("Worker")], ["aws.Dynamo"], SQL],
  },
  {
    file: "shopify-hybrid-cf-aws-architecture.png",
    must: [[CF("Worker"), CF("Bucket")], ["aws.Service"], SQL, ["aws.Dynamo"]],
  },
  {
    file: "url-shortener-hybrid-cf-aws-architecture.png",
    must: [[CF("Worker")], [CF("Kv")], ["aws.Dynamo"], ["aws.Service", "aws.Function"]],
  },
  {
    file: "amazon-flipkart-hybrid-cf-aws-architecture.png",
    must: [
      [CF("Worker")],
      [CF("Bucket")],
      ["aws.Queue", CF("Queue")],
      ["aws.Function"],
      ["aws.Dynamo"],
      SQL,
    ],
  },
];
const selected = set === "hybrid" ? hybridCases : cases;
const suffix = set === "hybrid" ? "-hybrid-cf-aws-architecture.png" : "-aws-architecture.png";
const outName = set === "hybrid" ? "compare-hybrid" : "compare";

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** A dropped item whose name is exactly a catalog component or one of its props: the app can build it, so "not built" is wrong. */
const falselyDropped = (what: string) => {
  const w = words(what);
  for (const [kind, c] of components) {
    if (words(kind.split(".")[1] ?? "") === w) return kind;
    if (w.length > 2 && c.props.some((p) => words(p.name) === w)) return `${kind}.${what}`;
  }
  return undefined;
};

type Row = {
  model: string;
  picture: string;
  ok: boolean;
  error?: string;
  boxes?: number;
  components?: number;
  kinds?: string[];
  missing?: string[];
  falselyDropped?: string[];
  dropped?: string[];
  deprecatedUsed?: string[];
  unknownKinds?: string[];
  refused?: string[];
  serviceWithoutVpc?: boolean;
  bothClouds?: boolean;
  crossCloudConnections?: string[];
  cloudflareKinds?: number;
  calls?: number;
  repairs?: number;
  tools?: Record<string, number>;
  tokensIn?: number;
  tokensOut?: number;
  usd?: number;
  ms?: number;
};
const rows: Row[] = [];
let spent = 0;
let spentUsd = 0;

outer: for (const c of selected) {
  if (only && !only.some((o) => c.file.includes(o))) continue;
  const dataUrl = `data:image/png;base64,${readFileSync(join(root, c.file)).toString("base64")}`;
  for (const model of models) {
    if (spentUsd >= maxUsd) {
      console.log(
        `\nStopped: $${spentUsd.toFixed(2)} reached the cap of $${maxUsd.toFixed(2)} (--max-usd).`,
      );
      break outer;
    }
    if (spent >= budget) {
      console.log(`\nStopped: ${spent} input tokens reached the budget of ${budget}.`);
      break outer;
    }
    const picture = c.file.replace(suffix, "");
    console.log(`\n=== ${picture} / ${model}`);
    const row: Row = { model, picture, ok: false };
    rows.push(row);
    const read = await askToReadImage({
      apiKey,
      model,
      image: { mime: "image/png", dataUrl },
      clouds: declaredClouds,
    });
    if (!read.ok) {
      row.error = `read: ${read.error}`;
      console.log(row.error);
      continue;
    }
    row.boxes = read.reading.seen.length;
    spentUsd += read.cost ?? 0;
    const designed = await askToDesign({
      apiKey,
      model,
      reading: readingText(read.reading),
      intent: read.reading.intent,
      // Both clouds are enabled by default on a new stack; --clouds restricts it.
      clouds: cloudsFor(home, readingText(read.reading), declaredClouds),
    });
    if (!designed.ok) {
      row.error = `design: ${designed.error}`;
      console.log(row.error);
      continue;
    }
    const { design } = designed;
    const kinds = design.components.map((x) => x.kind);
    const applied = applyOps(emptyGraph(), designed.operations);
    row.ok = true;
    row.components = design.components.length;
    row.kinds = kinds;
    row.missing = c.must
      .filter((group) => !group.some((k) => kinds.includes(k)))
      .map((g) => g.join("|"));
    row.dropped = design.dropped.map((d) => d.what);
    row.falselyDropped = design.dropped.flatMap((d) => falselyDropped(d.what) ?? []);
    row.deprecatedUsed = kinds.filter((k) => components.get(k)?.deprecated === true);
    row.unknownKinds = kinds.filter((k) => !k.startsWith("pulumi:") && !components.has(k));
    row.refused = [...designed.remaining, ...applied.errors];
    const cloudOf = (name: string) =>
      design.components.find((x) => x.name === name)?.kind.split(".")[0];
    row.cloudflareKinds = kinds.filter((k) => k.startsWith("cloudflare.")).length;
    row.bothClouds = row.cloudflareKinds > 0 && kinds.some((k) => k.startsWith("aws."));
    row.crossCloudConnections = design.connections
      .filter((e) => {
        const a = cloudOf(e.from);
        const b = cloudOf(e.to);
        return (
          (a === "aws" || a === "cloudflare") && (b === "aws" || b === "cloudflare") && a !== b
        );
      })
      .map((e) => `${e.from} -> ${e.to}`);
    row.serviceWithoutVpc =
      kinds.includes("aws.Service") &&
      !(kinds.includes("aws.Cluster") && kinds.includes("aws.Vpc"));
    const t = designed.telemetry;
    row.calls = t?.calls;
    row.repairs = t?.repairs;
    row.tools = t?.tools;
    row.tokensIn = t?.tokens?.input;
    row.tokensOut = t?.tokens?.output;
    row.usd = (read.cost ?? 0) + (t?.cost ?? 0);
    spentUsd += t?.cost ?? 0;
    row.ms = designed.ms + read.ms;
    spent += row.tokensIn ?? 0;
    console.log(
      `  ${design.components.length} components from ${row.boxes} boxes | missing: ${row.missing.join(", ") || "none"} | falsely dropped: ${row.falselyDropped.join(", ") || "none"} | refused: ${row.refused.length} | cloudflare kinds: ${row.cloudflareKinds}, cross-cloud links: ${row.crossCloudConnections.length} | calls ${row.calls}, repairs ${row.repairs}, tools ${JSON.stringify(row.tools)} | cost $${(row.usd ?? 0).toFixed(3)} | tokens ${row.tokensIn ?? "?"} in / ${row.tokensOut ?? "?"} out (designer only) | ${Math.round((row.ms ?? 0) / 1000)} s`,
    );
    console.log(`  dropped: ${row.dropped.join("; ") || "none"}`);
    const dir = join(root, `packages/ai/out/${outName}`, model.replace(/[^a-z0-9.-]/gi, "_"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${picture}.json`),
      JSON.stringify(
        { row, reading: read.reading, design, remaining: designed.remaining },
        null,
        2,
      ),
    );
  }
}

mkdirSync(join(root, `packages/ai/out/${outName}`), { recursive: true });
writeFileSync(
  join(root, `packages/ai/out/${outName}/summary.json`),
  JSON.stringify({ models, spentInputTokens: spent, spentUsd, rows }, null, 2),
);
console.log("\n--- summary");
for (const model of models) {
  const mine = rows.filter((r) => r.model === model);
  const ok = mine.filter((r) => r.ok);
  const sum = (f: (r: Row) => number) => ok.reduce((a, r) => a + f(r), 0);
  console.log(
    `${model}: ${ok.length}/${mine.length} designed | missing required groups ${sum((r) => r.missing?.length ?? 0)} | both clouds used ${ok.filter((r) => r.bothClouds).length} | cross-cloud links ${sum((r) => r.crossCloudConnections?.length ?? 0)} | falsely dropped ${sum((r) => r.falselyDropped?.length ?? 0)} | deprecated used ${sum((r) => r.deprecatedUsed?.length ?? 0)} | unknown kinds ${sum((r) => r.unknownKinds?.length ?? 0)} | still refused ${sum((r) => r.refused?.length ?? 0)} | Service without Cluster+Vpc ${ok.filter((r) => r.serviceWithoutVpc).length} | model calls ${sum((r) => r.calls ?? 0)} | tool calls other than propose ${sum(
      (r) =>
        Object.entries(r.tools ?? {})
          .filter(([k]) => k !== "propose_design")
          .reduce((a, [, n]) => a + n, 0),
    )} | cost $${sum((r) => r.usd ?? 0).toFixed(2)} | designer tokens ${sum((r) => r.tokensIn ?? 0)} in / ${sum((r) => r.tokensOut ?? 0)} out`,
  );
}
