import { expect, test } from "bun:test";
import type { Design, DesignResult } from "@ezzo-low/ai";
import { diagramOf, emptyGraph } from "@ezzo-low/graph";
import { needsWork, proposalFromDesign } from "../src/importDiagram";

const c = (name: string, kind: string, props: Record<string, unknown> = {}) => ({
  name,
  kind,
  why: `why ${name}`,
  covers: [],
  props,
  pulumi: kind.startsWith("pulumi:"),
});

const design: Design = {
  summary: "Stream to a function and a table; Firehose is Pulumi.",
  variant: "serverless",
  components: [
    c("LocationStream", "aws.KinesisStream"),
    c("ProcessLocation", "aws.Function", { handler: "packages/functions/src/process.handler" }),
    c("RideData", "aws.Dynamo", {
      fields: { id: "string" },
      primaryIndex: { hashKey: "id" },
    }),
    c("LakeDelivery", "pulumi:aws.kinesis.FirehoseDeliveryStream"),
  ],
  connections: [
    { from: "LocationStream", to: "ProcessLocation", why: "consumes" },
    { from: "ProcessLocation", to: "RideData", why: "writes" },
    { from: "LocationStream", to: "LakeDelivery", why: "feeds Firehose" },
  ],
  dropped: [{ what: "DAX", why: "No equivalent.", loss: "Microsecond reads." }],
  questions: [{ question: "Cache?", default: "No", options: [] }],
  tradeoffs: ["Idle cost is near zero."],
  decisions: ["Auth: none"],
  cost: "Pay per use.",
  answer: "",
};
const result: Extract<DesignResult, { ok: true }> = {
  ok: true,
  design,
  operations: [],
  pulumiLinks: [],
  remaining: [],
  steps: 2,
  ms: 1,
};

test("a design becomes a proposal: SST parts connected, Pulumi added unlinked, links held for approval", () => {
  const { proposal, report } = proposalFromDesign(emptyGraph(), result, "Import x.png");
  expect(proposal).toBeDefined();
  const names = proposal!.graph.nodes.map((n) => n.name);
  expect(names).toEqual(["LocationStream", "ProcessLocation", "RideData", "LakeDelivery"]);
  const pulumi = proposal!.graph.nodes.find((n) => n.name === "LakeDelivery");
  expect(pulumi?.kind).toBe("pulumi:aws.kinesis.FirehoseDeliveryStream");
  // No edge touches the Pulumi resource.
  expect(proposal!.graph.edges.some((e) => e.from === pulumi?.id || e.to === pulumi?.id)).toBe(
    false,
  );
  expect(proposal!.graph.edges.length).toBe(2);
  expect(report.design?.pulumiLinks).toEqual([
    { from: "LocationStream", to: "LakeDelivery", why: "feeds Firehose" },
  ]);
  expect(proposal!.summary.join("\n")).toContain("Needs your approval");
  expect(diagramOf(proposal!.graph).shapes.filter((s) => s.type === "note").length).toBe(1);
  expect(report.design?.questions.length).toBe(1);
});

test("names are rebased on a populated canvas so nothing already there is touched", () => {
  const first = proposalFromDesign(emptyGraph(), result, "a").proposal!.graph;
  const again = proposalFromDesign(first, result, "b");
  const names = again.proposal!.graph.nodes.map((n) => n.name);
  expect(new Set(names).size).toBe(names.length);
  expect(names).toContain("LocationStream2");
  expect(again.report.refused).toEqual([]);
});

test("a Service drawn without its Cluster and Vpc gets them, with the reason shown", () => {
  const bare: Design = {
    ...design,
    components: [c("Fleet", "aws.Service")],
    connections: [],
    dropped: [],
  };
  const { proposal, report } = proposalFromDesign(emptyGraph(), { ...result, design: bare }, "x");
  const names = proposal!.graph.nodes.map((n) => n.name);
  expect(names).toEqual(expect.arrayContaining(["Fleet", "AppCluster", "AppVpc"]));
  expect(report.advice.join("\n")).toContain("Added for SST");
  // Nothing the canvas refused; only what the import cannot finish itself.
  expect(report.design?.remaining.some((r) => r.startsWith("incomplete"))).toBe(false);
  expect(report.design?.remaining.join(" ")).toContain("container image");
});

test("a note is short and sized to its text: one first sentence per item, never a wall that overflows its box", () => {
  const long = "DAX is not an SST component and Redis is not equivalent. ".repeat(12);
  const many: Design = {
    ...design,
    dropped: Array.from({ length: 6 }, (_, i) => ({ what: `Thing${i}`, why: long, loss: long })),
  };
  const { proposal } = proposalFromDesign(emptyGraph(), { ...result, design: many }, "x");
  const note = diagramOf(proposal!.graph).shapes.find((s) => s.type === "note")!;
  const lines = note.label.split("\n");
  expect(lines.slice(1).every((l) => l.length <= 190)).toBe(true);
  expect(lines.slice(1).every((l) => l.startsWith("• Thing"))).toBe(true);
  // Enough room for every line at about 52 characters per line and 18 px per line.
  const needed = lines.reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 52)), 0) * 18;
  expect(note.size.height).toBeGreaterThanOrEqual(Math.min(640, needed));
});

test("the import says plainly what it cannot finish: WebSocket routes, Pulumi arguments, an image for a Service", () => {
  const d: Design = {
    ...design,
    components: [
      c("Sock", "aws.ApiGatewayWebSocket"),
      c("Lake", "pulumi:aws.athena.Workgroup"),
      c("Fleet", "aws.Service"),
    ],
    connections: [],
    dropped: [],
  };
  const notes = needsWork(d).join("\n");
  expect(notes).toContain("Sock (WebSocket API) has no routes yet");
  expect(notes).toContain("Lake (aws.athena.Workgroup) is added without arguments");
  expect(notes).toContain("Fleet (Service) needs a container image");
});

test("a WebSocket API is only said to have no routes when nothing is connected to it", () => {
  const ws = {
    ...design,
    components: [
      c("Socket", "aws.ApiGatewayWebSocket"),
      c("OnMsg", "aws.Function", { handler: "packages/functions/src/m.handler" }),
    ],
  };
  const without = needsWork({ ...ws, connections: [] }).join("\n");
  expect(without).toContain("Socket (WebSocket API) has no routes yet");
  expect(without).not.toContain("the canvas cannot");
  const withRoute = needsWork({
    ...ws,
    connections: [{ from: "Socket", to: "OnMsg", why: "route $connect" }],
  }).join("\n");
  expect(withRoute).not.toContain("has no routes");
});

test("the summary and the note tell a replacement from something not built", () => {
  const d: Design = {
    ...design,
    dropped: [
      { what: "Redis cache", why: "Always on.", instead: "the table" },
      { what: "DAX", why: "No equivalent." },
    ],
  };
  const { proposal, report } = proposalFromDesign(
    emptyGraph(),
    { ok: true, design: d, operations: [], pulumiLinks: [], remaining: [], steps: 0, ms: 0 },
    "Import x",
  );
  expect(proposal?.summary).toContain("Replaced on purpose: Redis cache");
  expect(proposal?.summary).toContain("Note (not built): DAX");
  const notes = diagramOf(proposal!.graph)
    .shapes.filter((x) => x.type === "note")
    .map((x) => JSON.stringify(x));
  expect(notes.join(" ")).toContain("Replaced on purpose by the table");
  expect(report.design?.dropped[0]?.instead).toBe("the table");
});
