import { expect, test } from "bun:test";
import { applyOps, planReading, type Reading } from "@ezzo-low/ai";
import { diagramOf, emptyGraph } from "@ezzo-low/graph";
import { proposalFromReading } from "../src/importDiagram";

// The shape of a real model answer for the Uber/Lyft diagram: step numbers in captions, actors, a third party,
// notes that belong beside a component, lanes, and a flow label sitting in the middle of a path.
const uber: Reading = {
  seen: [
    { id: "app", label: "1. Driver\nUber Driver App", role: "actor" },
    { id: "waf", label: "2. AWS WAF Verified users only" },
    {
      id: "alb",
      label: "3. Application Load Balancer Driver ingest TG – New York",
      name: "DriverIngestAlb",
      role: "component",
    },
    {
      id: "asg",
      label: "4. EC2 Auto Scaling Group Compute layer Alt: ECS or Lambda",
      name: "DriverIngestService",
      role: "component",
    },
    { id: "ks", label: "5. Amazon Kinesis Data Stream Async buffer", name: "LocationStream" },
    { id: "req", label: "Request ride A → B", role: "flow_label" },
    { id: "lane", label: "Supply Side – Drivers", role: "group" },
    { id: "maps", label: "Google Maps API", role: "external" },
    {
      id: "ddb",
      label: "Amazon DynamoDB Shared driver / ride data Partition key = S2 Cell ID",
      name: "RideData",
    },
  ],
  connections: [
    { from: "app", to: "waf" },
    { from: "waf", to: "alb" },
    { from: "alb", to: "asg" },
    { from: "asg", to: "ks" },
    { from: "asg", to: "req" },
    { from: "req", to: "ddb" },
  ],
  unreadable: [],
  advice: [],
  compatibility: [
    { id: "app", status: "unsupported", note: "A mobile app." },
    { id: "waf", status: "unsupported", note: "No WAF kind.", relatedTo: "alb" },
    { id: "alb", status: "mapped", kind: "aws.Alb", note: "Load balancer." },
    { id: "asg", status: "caveat", kind: "aws.Service", note: "A container service replaces EC2." },
    { id: "ks", status: "mapped", kind: "aws.KinesisStream", note: "Direct match." },
    { id: "req", status: "unsupported", note: "An action." },
    { id: "lane", status: "unsupported", note: "A lane." },
    { id: "maps", status: "unsupported", note: "Outside service." },
    { id: "ddb", status: "mapped", kind: "aws.Dynamo", note: "Direct match." },
  ],
};

test("names are short and role based, never the whole caption", () => {
  const { operations } = planReading(uber);
  const names = operations.flatMap((o) => (o.op === "addNode" ? [o.name] : []));
  expect(names).toEqual(["DriverIngestAlb", "DriverIngestService", "LocationStream", "RideData"]);
  expect(names.some((n) => n.startsWith("Component") || n.length > 30)).toBe(false);
});

test("a flow label in the middle of a path does not cut it", () => {
  const { operations } = planReading(uber);
  // asg -> label -> ddb became a direct connection attempt (Service -> Dynamo is a link)
  expect(
    operations
      .filter((o) => o.op === "connect")
      .some((o) => o.op === "connect" && o.to === "RideData"),
  ).toBe(true);
});

test("names are rebased against the existing canvas, so a collision cannot attach to the wrong node", () => {
  const first = applyOps(emptyGraph(), planReading(uber).operations).graph;
  const taken = first.nodes.map((n) => n.name);
  const { operations } = planReading(uber, taken);
  const names = operations.flatMap((o) => (o.op === "addNode" ? [o.name] : []));
  expect(names.every((n) => !taken.includes(n))).toBe(true);
  const again = applyOps(first, operations);
  expect(again.errors.filter((e) => e.includes("already exists"))).toEqual([]);
});

test("notes are grouped, and lanes and flow labels are not notes at all", () => {
  const { proposal, report } = proposalFromReading(emptyGraph(), uber, "import");
  expect(proposal).toBeDefined();
  const labels = report.unsupported.map((u) => u.label);
  expect(labels).toEqual(
    ["2. AWS WAF Verified users only", "1. Driver\nUber Driver App", "Google Maps API"].sort(
      (a, b) => labels.indexOf(a) - labels.indexOf(b),
    ),
  );
  expect(labels).not.toContain("Supply Side – Drivers");
  expect(labels).not.toContain("Request ride A → B");
  const notes = diagramOf(proposal!.graph).shapes.filter((s) => s.type === "note");
  expect(notes.length).toBe(2); // services without a kind, clients and outside services
  expect(notes.some((n) => n.label?.includes("beside DriverIngestAlb"))).toBe(true);
});
