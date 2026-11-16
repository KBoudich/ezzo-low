import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { type Graph, makeEdge, normalize } from "@ezzo-low/graph";
import { emitFile, parse, patch } from "@ezzo-low/sync";

const node = (id: string, kind: string, name: string, props: Record<string, unknown> = {}) => ({
  id,
  kind,
  name,
  props,
  position: { x: 0, y: 0 },
  managed: true,
});

const graph: Graph = {
  version: 1,
  app: { name: "cf", region: "eu-west-1", home: "cloudflare" },
  nodes: [
    node("queue", "cloudflare.Queue", "Jobs"),
    node("consumer", "cloudflare.Worker", "Consumer", {
      handler: "src/consumer.ts",
      compatibilityDate: "2026-01-01",
    }),
    node("db", "cloudflare.D1", "Db"),
    node("kv", "cloudflare.Kv", "Cache"),
    node("bucket", "cloudflare.Bucket", "Files"),
    node("cron", "cloudflare.Cron", "Tick", { schedules: ["* * * * *"] }),
    node("ticker", "cloudflare.Worker", "Ticker", { handler: "src/ticker.ts" }),
  ],
  edges: [
    makeEdge({ kind: "subscribe", from: "queue", to: "consumer", props: {} }),
    makeEdge({ kind: "link", from: "consumer", to: "db", props: {} }),
    makeEdge({ kind: "link", from: "consumer", to: "kv", props: {} }),
    makeEdge({ kind: "link", from: "consumer", to: "bucket", props: {} }),
    makeEdge({ kind: "schedule", from: "cron", to: "ticker", props: {} }),
  ],
};

test("Cloudflare workers, storage, queue and cron round trip", () => {
  const code = emitFile(graph);
  expect(code).toContain("jobs.subscribe({");
  expect(code).toContain("worker: {");
  expect(code).not.toContain('new sst.cloudflare.Worker("Consumer"');
  expect(normalize(parse(code, graph).graph)).toEqual(normalize(graph));
});

test("emitted Cloudflare infra is Biome stable and keeps the graph round trip", () => {
  const emitted = emitFile(graph);
  const formatted = execFileSync("bunx", ["biome", "format", "--stdin-file-path=infra/app.ts"], {
    input: emitted,
    encoding: "utf8",
  });
  expect(formatted).toBe(emitted);
  expect(normalize(parse(formatted, graph).graph)).toEqual(normalize(graph));
  expect(emitted).toMatch(/\n\s+\/\/ @low:inline-worker \{"id":"ticker"/);
});

test("patching a queue consumer preserves hand-written code byte-for-byte", () => {
  const handwritten = `${emitFile(graph)}\n// user-owned\nconst keep = "exact bytes";\n`;
  const changed = structuredClone(graph);
  changed.nodes.find((n) => n.id === "consumer")!.props.compatibilityDate = "2026-02-01";
  const output = patch(handwritten, changed);
  expect(output.endsWith('// user-owned\nconst keep = "exact bytes";\n')).toBe(true);
  expect(output).toContain('compatibilityDate: "2026-02-01"');
  const parsed = parse(output, changed).graph;
  expect(parsed.nodes.find((n) => n.id === "consumer")?.props.compatibilityDate).toBe("2026-02-01");
  expect(parsed.edges.map((edge) => edge.id)).toContain("subscribe:queue->consumer");
});

test("a queue consumer with dynamic props stays locked custom code", () => {
  const code = `const jobs = new sst.cloudflare.Queue("Jobs");
const handlerPath = "src/consumer.ts";
jobs.subscribe({ handler: handlerPath });
`;
  const parsed = parse(code, graph).graph;
  expect(parsed.nodes.some((n) => n.kind === "custom" && n.managed === false)).toBe(true);
  expect(parsed.edges).toHaveLength(0);
});
