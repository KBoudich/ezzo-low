/** Typecheck generated samples against SST's extracted platform types; this never deploys. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Graph, makeEdge } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { createStarterGraph, REFERENCE_TEMPLATES } from "@ezzo-low/graph/templates";
import { projectFiles } from "../src";

const sstProject = join(import.meta.dir, "../../catalog/sst-project");
if (!existsSync(join(sstProject, ".sst/platform"))) {
  console.error("SST platform sources are missing. Run `bun run catalog:extract` first.");
  process.exit(1);
}
const position = { x: 0, y: 0 };
const node = (id: string, kind: string, name: string, props: Record<string, unknown> = {}) => ({
  id,
  kind,
  name,
  props,
  position,
  managed: true,
});
const cloudflareNodes = [
  node("d1", "cloudflare.D1", "Database"),
  node("kv", "cloudflare.Kv", "Cache"),
  node("bucket", "cloudflare.Bucket", "Files"),
  node("queue", "cloudflare.Queue", "Jobs"),
  node("consumer", "cloudflare.Worker", "Consumer", {
    handler: "packages/functions/src/consumer.ts",
  }),
  node("cron", "cloudflare.Cron", "Nightly", { schedules: ["0 0 * * *"] }),
  node("cronWorker", "cloudflare.Worker", "CronWorker", {
    handler: "packages/functions/src/cron.ts",
  }),
  node("api", "cloudflare.Worker", "Api", { handler: "packages/functions/src/api.ts" }),
];
const cloudflareEdges = [
  makeEdge({ kind: "link", from: "api", to: "d1", props: {} }),
  makeEdge({ kind: "link", from: "api", to: "kv", props: {} }),
  makeEdge({ kind: "link", from: "api", to: "bucket", props: {} }),
  makeEdge({ kind: "subscribe", from: "queue", to: "consumer", props: {} }),
  makeEdge({ kind: "link", from: "consumer", to: "d1", props: {} }),
  makeEdge({ kind: "schedule", from: "cron", to: "cronWorker", props: {} }),
];
const cloudflare: Graph = {
  version: 1,
  app: { name: "cloudflare-check", region: "eu-west-1", home: "cloudflare" },
  nodes: cloudflareNodes,
  edges: cloudflareEdges,
};
const mixed: Graph = {
  version: 1,
  app: { name: "mixed-check", region: "eu-west-1", home: "aws" },
  nodes: [
    node("awsFunction", "aws.Function", "AwsFunction", {
      handler: "packages/functions/src/aws.handler",
    }),
    ...cloudflareNodes,
  ],
  edges: cloudflareEdges,
};
const wide: Graph = {
  version: 1,
  app: { name: "wide", region: "eu-west-1", home: "aws" },
  nodes: [
    node("n1", "aws.Vpc", "Network"),
    node("n2", "aws.Postgres", "Db"),
    node("n3", "aws.SnsTopic", "Alerts"),
    node("n4", "aws.Function", "Notify", { handler: "packages/functions/src/notify.handler" }),
    node("n5", "aws.Bucket", "Uploads"),
    node("n6", "aws.Function", "OnUpload", { handler: "packages/functions/src/on-upload.handler" }),
    node("n7", "aws.Bus", "Events"),
    node("n8", "aws.Function", "Audit", { handler: "packages/functions/src/audit.handler" }),
  ],
  edges: [
    makeEdge({ kind: "ref", from: "n2", to: "n1", props: { prop: "vpc" } }),
    makeEdge({ kind: "subscribe", from: "n3", to: "n4", props: {} }),
    makeEdge({ kind: "subscribe", from: "n5", to: "n6", props: {} }),
    makeEdge({ kind: "subscribe", from: "n7", to: "n8", props: {} }),
  ],
};

const compilerOptions = {
  target: "ESNext",
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  noEmit: true,
  skipLibCheck: true,
};
const providerTypes = `import "../../../.sst/platform/src/global.d.ts";
import "../../../.sst/platform/types.generated";
import { AppInput, App, Config } from "../../../.sst/platform/src/config";
import * as _aws from "@pulumi/aws";
import * as _cloudflare from "@pulumi/cloudflare";
declare global {
  interface Providers {
    providers?: {
      aws?: (_aws.ProviderArgs & { package?: string; version?: string }) | string;
      cloudflare?: (_cloudflare.ProviderArgs & { package?: string; version?: string }) | string;
    };
  }
  export const $config: (input: Omit<Config, "app"> & {
    app(input: AppInput): Promise<Omit<App, "providers"> & Providers> | (Omit<App, "providers"> & Providers);
  }) => Config;
}`;
const generated = new Map<string, Graph>([
  ["generated-check", sample],
  ["generated-check-wide", wide],
  ["generated-check-cloudflare", cloudflare],
  ["generated-check-mixed", mixed],
  [
    "generated-check-cloudflare-home-aws",
    { ...structuredClone(sample), app: { ...sample.app, home: "cloudflare" } },
  ],
]);
const outputs = new Map<string, string>();
for (const [name, graph] of generated) {
  const dir = join(sstProject, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, ".sst/platform"), { recursive: true });
  writeFileSync(join(dir, ".sst/platform/config.d.ts"), providerTypes);
  for (const [path, contents] of Object.entries(projectFiles(graph))) {
    if (path !== "sst.config.ts" && !path.startsWith("infra/") && !path.startsWith("packages/"))
      continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions, include: ["sst.config.ts", "infra", "packages"] }),
  );
  let output = "";
  try {
    execFileSync("bunx", ["tsc", "-p", dir], { cwd: sstProject, encoding: "utf8", stdio: "pipe" });
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
  outputs.set(name, output);
}
const failures = [...outputs].flatMap(([name, output]) =>
  output.split("\n").filter((line) => line.includes(`${name}/`)),
);

// Typecheck sst.config.ts + infra/app.ts for all 16 reference architecture templates (plus hybrid starter) in one pass.
const templatesDirName = "generated-check-templates";
const templatesDir = join(sstProject, templatesDirName);
rmSync(templatesDir, { recursive: true, force: true });
mkdirSync(join(templatesDir, ".sst/platform"), { recursive: true });
writeFileSync(join(templatesDir, ".sst/platform/config.d.ts"), providerTypes);
const checkedTemplateIds = ["hybrid" as const, ...REFERENCE_TEMPLATES.map((t) => t.id)];
for (const id of checkedTemplateIds) {
  const subPlatform = join(templatesDir, id, ".sst/platform");
  mkdirSync(subPlatform, { recursive: true });
  writeFileSync(join(subPlatform, "config.d.ts"), 'import "../../../.sst/platform/config.d.ts";\n');
  const files = projectFiles(createStarterGraph(id, `tpl-${id}`));
  for (const rel of ["sst.config.ts", "infra/app.ts"] as const) {
    const target = join(templatesDir, id, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, files[rel]!);
  }
}
writeFileSync(
  join(templatesDir, "tsconfig.json"),
  JSON.stringify({
    compilerOptions,
    include: [".sst/platform/config.d.ts", "*/sst.config.ts", "*/infra/*.ts"],
  }),
);
try {
  execFileSync("bunx", ["tsc", "-p", templatesDir], {
    cwd: sstProject,
    encoding: "utf8",
    stdio: "pipe",
  });
} catch (err) {
  const e = err as { stdout?: string; stderr?: string };
  const tplOutput = `${e.stdout ?? ""}${e.stderr ?? ""}`;
  failures.push(...tplOutput.split("\n").filter((line) => line.includes(`${templatesDirName}/`)));
}

const cleanAll = () => {
  for (const name of [...generated.keys(), templatesDirName])
    rmSync(join(sstProject, name), { recursive: true, force: true });
};

if (failures.length) {
  console.error(failures.join("\n"));
  cleanAll();
  process.exit(1);
}

// A disposable negative fixture proves SST rejects an invalid Cloudflare component prop.
const negativeDir = join(sstProject, "generated-check-cloudflare");
const infraPath = join(negativeDir, "infra/app.ts");
const original = projectFiles(cloudflare)["infra/app.ts"]!;
writeFileSync(
  infraPath,
  `${original}\nnew sst.cloudflare.D1("Wrong", { definitelyNotAProp: true });\n`,
);
let negativeOutput = "";
try {
  execFileSync("bunx", ["tsc", "-p", negativeDir], {
    cwd: sstProject,
    encoding: "utf8",
    stdio: "pipe",
  });
} catch (err) {
  const e = err as { stdout?: string; stderr?: string };
  negativeOutput = `${e.stdout ?? ""}${e.stderr ?? ""}`;
}
if (
  !negativeOutput.includes("generated-check-cloudflare/infra/app.ts") ||
  !negativeOutput.includes("definitelyNotAProp")
) {
  console.error("Negative SST typecheck did not reject definitelyNotAProp:\n", negativeOutput);
  cleanAll();
  process.exit(1);
}
console.log(
  `generated Cloudflare-only, mixed AWS + Cloudflare, and all ${REFERENCE_TEMPLATES.length} reference architecture templates typecheck against SST`,
);
console.log(
  "negative check: `bunx tsc -p packages/catalog/sst-project/generated-check-cloudflare` rejected definitelyNotAProp",
);
console.log(
  negativeOutput
    .split("\n")
    .filter((line) => line.includes("definitelyNotAProp"))
    .join("\n"),
);
cleanAll();
