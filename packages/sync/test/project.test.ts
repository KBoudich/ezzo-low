import { describe, expect, test } from "bun:test";
import { sstVersion } from "@ezzo-low/catalog";
import { makeEdge } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { Node, Project, SyntaxKind } from "ts-morph";
import { INFRA_FILE, projectFiles } from "../src";

test("a graph becomes a complete SST project pinned to the catalog's SST version", () => {
  const files = projectFiles(sample);
  expect(Object.keys(files).sort()).toEqual([
    ".gitignore",
    "infra/app.ts",
    "lowcode/app.graph.json",
    "package.json",
    "packages/functions/src/cleanup.ts",
    "packages/functions/src/create-order.ts",
    "packages/functions/src/fulfil.ts",
    "sst.config.ts",
    "tsconfig.json",
  ]);
  expect(JSON.parse(files["package.json"]!).dependencies.sst).toBe(sstVersion);
  expect(files["packages/functions/src/fulfil.ts"]).toContain("export async function handler");
});

test("files the user owns are never overwritten", () => {
  const mine = { "packages/functions/src/fulfil.ts": "// my code", [INFRA_FILE]: "// hand-edited" };
  const files = projectFiles(sample, mine);
  expect(files["packages/functions/src/fulfil.ts"]).toBe("// my code");
  expect(files[INFRA_FILE]).toBe("// hand-edited");
  expect(files["sst.config.ts"]).toContain("$config");
});

test("config declares only used providers and old graphs default home to aws", () => {
  const graph = structuredClone(sample);
  const awsConfig = projectFiles(graph)["sst.config.ts"]!;
  expect(awsConfig).toContain('home: "aws"');
  expect(awsConfig).toContain("aws: { region:");
  expect(awsConfig).not.toContain("cloudflare:");
  const oldGraph = { ...graph, app: { name: graph.app.name, region: graph.app.region } };
  expect(projectFiles(oldGraph as typeof graph)["sst.config.ts"]).toContain('home: "aws"');
  const cfGraph = structuredClone(graph);
  cfGraph.nodes = [
    {
      id: "w",
      kind: "cloudflare.Worker",
      name: "Worker",
      props: { handler: "src/worker.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
  ];
  cfGraph.edges = [];
  cfGraph.app.home = "cloudflare";
  const cfFiles = projectFiles(cfGraph);
  expect(cfFiles["sst.config.ts"]).toContain('home: "cloudflare"');
  expect(cfFiles["sst.config.ts"]).toContain("cloudflare: {}");
  expect(cfFiles["sst.config.ts"]).not.toContain("aws:");
  expect(cfFiles["src/worker.ts"]).toContain("async fetch(request: Request, env:");
  expect(cfFiles["src/worker.ts"]).toContain("Promise<Response>");
  cfGraph.nodes[0]!.props.handler = "src/jobs/worker.ts";
  const nestedFiles = projectFiles(cfGraph);
  expect(nestedFiles["src/jobs/worker.ts"]).toContain("export default {");
  expect(nestedFiles["src/jobs/worker.ts"]).not.toContain("\\n");
});

test("home cloudflare with AWS-only nodes keeps only the AWS provider", () => {
  const graph = structuredClone(sample);
  graph.app.home = "cloudflare";
  const config = projectFiles(graph)["sst.config.ts"]!;
  expect(config).toContain('home: "cloudflare"');
  expect(config).toContain("aws: { region:");
  expect(config).not.toContain("cloudflare:");
});

test("Cloudflare stubs register exactly the role handlers on the default export", () => {
  const graph = structuredClone(sample);
  graph.nodes = [
    {
      id: "queue",
      kind: "cloudflare.Queue",
      name: "Jobs",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "consumer",
      kind: "cloudflare.Worker",
      name: "Consumer",
      props: { handler: "src/consumer.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "cron",
      kind: "cloudflare.Cron",
      name: "Tick",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "scheduled",
      kind: "cloudflare.Worker",
      name: "Scheduled",
      props: { handler: "src/jobs/scheduled.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "fetch",
      kind: "cloudflare.Worker",
      name: "Fetch",
      props: { handler: "src/fetch.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "target",
      kind: "cloudflare.Worker",
      name: "Target",
      props: { handler: "src/nested/target.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "linkedConsumer",
      kind: "cloudflare.Worker",
      name: "LinkedConsumer",
      props: { handler: "src/linked-consumer.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
  ];
  graph.edges = [
    makeEdge({ kind: "subscribe", from: "queue", to: "consumer", props: {} }),
    makeEdge({ kind: "schedule", from: "cron", to: "scheduled", props: {} }),
    makeEdge({ kind: "link", from: "consumer", to: "target", props: {} }),
    makeEdge({ kind: "subscribe", from: "queue", to: "linkedConsumer", props: {} }),
    makeEdge({ kind: "link", from: "fetch", to: "linkedConsumer", props: {} }),
  ];
  const files = projectFiles(graph);

  const assertMethods = (path: string, expected: string[]) => {
    const project = new Project({ useInMemoryFileSystem: true });
    const source = project.createSourceFile(path, files[path]!);
    const defaults = source
      .getExportAssignments()
      .filter((assignment) => !assignment.isExportEquals());
    expect(defaults).toHaveLength(1);
    const expression = defaults[0]!.getExpression();
    expect(Node.isObjectLiteralExpression(expression)).toBe(true);
    if (!Node.isObjectLiteralExpression(expression))
      throw new Error(`${path} default export is not an object`);
    const names = expression.getProperties().map((property) => {
      expect(Node.isMethodDeclaration(property)).toBe(true);
      return Node.isMethodDeclaration(property) ? property.getName() : "<not-a-method>";
    });
    expect(names.sort()).toEqual([...expected].sort());
    const namedHandlers = source
      .getFunctions()
      .filter((fn) => fn.hasModifier(SyntaxKind.ExportKeyword))
      .map((fn) => fn.getName())
      .filter((name) => name === "fetch" || name === "queue" || name === "scheduled");
    expect(namedHandlers).toEqual([]);
  };

  assertMethods("src/consumer.ts", ["queue"]);
  assertMethods("src/jobs/scheduled.ts", ["scheduled"]);
  assertMethods("src/fetch.ts", ["fetch"]);
  assertMethods("src/nested/target.ts", ["fetch"]);
  assertMethods("src/linked-consumer.ts", ["fetch", "queue"]);
  expect(files["src/consumer.ts"]).not.toContain("type WorkerEnv");
  expect(files["src/jobs/scheduled.ts"]).not.toContain("type QueueBatch");
  expect(projectFiles(graph, { "src/consumer.ts": "// user version" })["src/consumer.ts"]).toBe(
    "// user version",
  );
});

test("a frontend node brings its starter project, wired to the API it is connected to", () => {
  const g = structuredClone(sample);
  g.nodes.push({
    id: "n9",
    kind: "aws.Astro",
    name: "Web",
    props: { path: "packages/web" },
    position: { x: 0, y: 0 },
    managed: true,
  });
  g.edges.push(makeEdge({ kind: "url", from: "n9", to: "n1", props: {} }));
  const files = projectFiles(g);
  expect(files["packages/web/astro.config.mjs"]).toContain("astro-sst");
  expect(files["packages/web/src/pages/index.astro"]).toBeDefined();
  expect(files["infra/app.ts"]).toContain("PUBLIC_API_URL: api.url");
  // The API client follows the canvas: it has a function per route of the connected API.
  expect(files["packages/web/src/lib/api.ts"]).toContain("postOrders<T = unknown>(body: unknown)");
  expect(files["packages/web/src/lib/api.ts"]).toContain("import.meta.env.PUBLIC_API_URL");
  // Edited later by the user or the assistant: never replaced.
  const again = projectFiles(g, { ...files, "packages/web/src/pages/index.astro": "mine" });
  expect(again["packages/web/src/pages/index.astro"]).toBe("mine");
});

test("the generated package.json includes the type packages a fresh typecheck needs", () => {
  const dev = JSON.parse(projectFiles(sample)["package.json"]!).devDependencies;
  expect(Object.keys(dev)).toEqual(
    expect.arrayContaining(["typescript", "@types/node", "@types/aws-lambda"]),
  );
});

test("the generated config returns the URL of every API and website so a deploy can show them", () => {
  const g = structuredClone(sample);
  g.nodes.push({
    id: "n9",
    kind: "aws.Astro",
    name: "Web",
    props: { path: "packages/web" },
    position: { x: 0, y: 0 },
    managed: true,
  });
  const config = projectFiles(g)["sst.config.ts"]!;
  expect(config).toContain('const app = await import("./infra/app");');
  expect(config).toContain("Api: app.api.url,");
  expect(config).toContain("Web: app.web.url,");
});

test("the generated config returns nothing when the stack has no API or website", () => {
  const g = structuredClone(sample);
  g.nodes = g.nodes.filter((n) => n.kind !== "aws.ApiGatewayV2");
  g.edges = g.edges.filter((e) => e.kind !== "route");
  const config = projectFiles(g)["sst.config.ts"]!;
  expect(config).toContain('await import("./infra/app");');
  expect(config).not.toContain("const app = await import");
});

describe("the permissions boundary on roles SST creates", () => {
  const cfg = (g = sample) => projectFiles(g)["sst.config.ts"] ?? "";

  test("an AWS stack applies the boundary the deploy workflow supplies, to every IAM role", () => {
    const text = cfg();
    expect(text).toContain("process.env.EZZO_PERMISSIONS_BOUNDARY");
    expect(text).toContain("$transform(aws.iam.Role");
    expect(text).toContain("args.permissionsBoundary = boundary");
    // Only a real ARN counts: "none" (full access) or an empty variable leaves roles as they are.
    expect(text).toContain('boundary?.startsWith("arn:")');
  });

  test("the transform is registered before any component is created, or the first roles would miss it", () => {
    const text = cfg();
    expect(text.indexOf("$transform(aws.iam.Role")).toBeLessThan(
      text.indexOf('import("./infra/app")'),
    );
  });

  test("a Cloudflare-only stack has no AWS transform", () => {
    const g = structuredClone(sample);
    g.nodes = g.nodes.map((n) => ({
      ...n,
      kind: n.kind.startsWith("aws.") ? "cloudflare.Worker" : n.kind,
    }));
    expect(cfg(g)).not.toContain("aws.iam.Role");
  });
});
