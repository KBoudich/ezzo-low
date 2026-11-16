/**
 * Typechecks the code generated for the sample graph against SST's real types.
 * Slower than unit tests and needs SST's platform sources (`bun run catalog:extract`
 * installs them), so it is a separate check.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Graph, makeEdge } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { projectFiles } from "../src";

const sstProject = join(import.meta.dir, "../../catalog/sst-project");
if (!existsSync(join(sstProject, ".sst/platform"))) {
  console.error("SST platform sources are missing. Run `bun run catalog:extract` first.");
  process.exit(1);
}
const dir = join(sstProject, "generated-check");
rmSync(dir, { recursive: true, force: true });
// The sample covers the common components; this one covers the less common connection types.
const wide: Graph = {
  version: 1,
  app: { name: "wide", region: "eu-west-1", home: "aws" },
  nodes: [
    {
      id: "n1",
      kind: "aws.Vpc",
      name: "Network",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "n2",
      kind: "aws.Postgres",
      name: "Db",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "n3",
      kind: "aws.SnsTopic",
      name: "Alerts",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "n4",
      kind: "aws.Function",
      name: "Notify",
      props: { handler: "packages/functions/src/notify.handler" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "n5",
      kind: "aws.Bucket",
      name: "Uploads",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "n6",
      kind: "aws.Function",
      name: "OnUpload",
      props: { handler: "packages/functions/src/on-upload.handler" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "n7",
      kind: "aws.Bus",
      name: "Events",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "n8",
      kind: "aws.Function",
      name: "Audit",
      props: { handler: "packages/functions/src/audit.handler" },
      position: { x: 0, y: 0 },
      managed: true,
    },
  ],
  edges: [
    makeEdge({ kind: "ref", from: "n2", to: "n1", props: { prop: "vpc" } }),
    makeEdge({ kind: "subscribe", from: "n3", to: "n4", props: {} }),
    makeEdge({ kind: "subscribe", from: "n5", to: "n6", props: {} }),
    makeEdge({ kind: "subscribe", from: "n7", to: "n8", props: {} }),
  ],
};
const files = { ...projectFiles(sample) };
files["infra/wide.ts"] = projectFiles(wide)["infra/app.ts"]!;
for (const [path, contents] of Object.entries(files)) {
  if (!path.startsWith("infra/") && !path.startsWith("packages/")) continue;
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), contents);
}
writeFileSync(
  join(dir, "tsconfig.json"),
  JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    },
    include: ["../sst.config.ts", "infra", "packages"],
  }),
);
// SST's own sources are pulled in through its type references and may not typecheck cleanly
// under our TypeScript version. Only errors in the generated files count.
let output = "";
try {
  execFileSync("bunx", ["tsc", "-p", dir], { cwd: sstProject, encoding: "utf8", stdio: "pipe" });
} catch (err) {
  output = String((err as { stdout?: string }).stdout ?? err);
}
rmSync(dir, { recursive: true, force: true });
const ours = output.split("\n").filter((line) => line.includes("generated-check/"));
if (ours.length) {
  console.error(ours.join("\n"));
  process.exit(1);
}
console.log("generated SST code typechecks");
