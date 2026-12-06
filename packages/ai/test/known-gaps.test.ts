import { describe, expect, test } from "bun:test";
import {
  addPrerequisites,
  missingPrerequisites,
  needsVpcKind,
  requiredRefs,
} from "@ezzo-low/catalog";
import { emptyGraph } from "@ezzo-low/graph";
import { applyOps, visionSystemPrompt } from "../src";
import { describeKind } from "../src/prompt";

const node = (id: string, kind: string, name: string) => ({
  id,
  kind,
  name,
  props: {},
  position: { x: 0, y: 0 },
  managed: true,
});

describe("what a component cannot exist without is read from the catalog", () => {
  test("databases, file systems, clusters and load balancers get a Vpc; services and tasks get a cluster and its Vpc", () => {
    for (const [kind, ref] of [
      ["aws.Aurora", "vpc"],
      ["aws.Postgres", "vpc"],
      ["aws.Mysql", "vpc"],
      ["aws.Efs", "vpc"],
      ["aws.Redis", "vpc"],
      ["aws.Alb", "vpc"],
      ["aws.Cluster", "vpc"],
      ["aws.Service", "cluster"],
      ["aws.Task", "cluster"],
    ] as const)
      expect(requiredRefs(kind).map((r) => r.prop)).toContain(ref);
    const g = { ...emptyGraph("t"), nodes: [node("n1", "aws.Task", "Job")] };
    const kinds = addPrerequisites(g).nodes.map((n) => n.kind);
    expect(kinds).toContain("aws.Cluster");
    expect(kinds).toContain("aws.Vpc");
  });

  test("an Aurora database alone gets its Vpc, so the designer is not told to remove it", () => {
    const g = { ...emptyGraph("t"), nodes: [node("n1", "aws.Aurora", "Db")] };
    expect(
      missingPrerequisites(g)
        .map((a) => a.reason)
        .join(" "),
    ).toContain("aws.Vpc");
    expect(needsVpcKind("aws.Aurora")).toBe(true);
    expect(needsVpcKind("aws.Task")).toBe(true);
    expect(needsVpcKind("aws.Efs")).toBe(true);
  });

  test("things that need no Vpc are not said to", () => {
    for (const kind of ["aws.Function", "aws.Bucket", "aws.Queue", "aws.OpenSearch"])
      expect(needsVpcKind(kind)).toBe(false);
  });
});

describe("a bucket has one subscriber", () => {
  test("a second function replaces the first instead of writing code SST rejects at deploy", () => {
    const r = applyOps(emptyGraph("t"), [
      { op: "addNode", kind: "aws.Bucket", name: "Uploads" },
      {
        op: "addNode",
        kind: "aws.Function",
        name: "A",
        props: { handler: "packages/functions/src/a.handler" },
      },
      {
        op: "addNode",
        kind: "aws.Function",
        name: "B",
        props: { handler: "packages/functions/src/b.handler" },
      },
      { op: "connect", from: "Uploads", to: "A" },
      { op: "connect", from: "Uploads", to: "B" },
    ] as never);
    expect(r.graph.edges.filter((e) => e.kind === "subscribe")).toHaveLength(1);
  });
});

describe("the designer is told about the props its own rules rely on", () => {
  test("waf, issuer, image, scaling and nat are shown", () => {
    expect(describeKind("aws.Router")).toContain("waf");
    expect(describeKind("aws.Auth")).toContain("issuer");
    expect(describeKind("aws.Service")).toContain("image");
    expect(describeKind("aws.Service")).toContain("scaling");
    expect(describeKind("aws.Vpc")).toContain("nat");
  });
});

describe("the reader is not told a WAF is unsupported", () => {
  test("a WAF maps to the Router's waf option", () => {
    const prompt = visionSystemPrompt();
    expect(prompt).not.toMatch(/WAF, Firehose/);
    expect(prompt).toContain("waf option of an aws.Router");
  });
});

describe("a deprecated Cron is replaced by CronV2, which runs a function on a schedule", () => {
  test("CronV2 is wired to a function, offered to the designer, and Cron is not", async () => {
    const r = applyOps(emptyGraph("t"), [
      { op: "addNode", kind: "aws.CronV2", name: "Nightly", props: { schedule: "rate(1 day)" } },
      {
        op: "addNode",
        kind: "aws.Function",
        name: "Job",
        props: { handler: "packages/functions/src/job.handler" },
      },
      { op: "connect", from: "Nightly", to: "Job" },
    ] as never);
    expect(r.errors).toEqual([]);
    expect(r.graph.edges.map((e) => e.kind)).toEqual(["schedule"]);
    const { DESIGN_KINDS } = await import("../src/design");
    expect(DESIGN_KINDS).toContain("aws.CronV2");
    expect(DESIGN_KINDS).not.toContain("aws.Cron");
    expect(visionSystemPrompt()).not.toContain("aws.Cron:");
  });

  test("a refused prop that is really a reference names the component and says what to do", () => {
    const r = applyOps(emptyGraph("t"), [
      {
        op: "addNode",
        kind: "aws.Function",
        name: "Reader",
        props: { handler: "x.handler", vpc: true },
      },
    ] as never);
    expect(r.errors[0]).toContain('"Reader" (aws.Function)');
    expect(r.errors[0]).toContain("add a connection");
  });
});

describe("the designer can say a thing was replaced on purpose", () => {
  test("the design may carry `instead`, and the prompt explains when to use it", async () => {
    const { designSystemPrompt } = await import("../src/design");
    expect(designSystemPrompt()).toContain('set "instead"');
  });
});

describe("Cloudflare is offered to the designer only when it is in play", () => {
  test("an AWS stack and a picture that never names Cloudflare get AWS only", async () => {
    const { cloudsFor, designSystemPrompt } = await import("../src/design");
    expect(cloudsFor("aws", "ALB, EC2 workers, Kinesis, DynamoDB")).toEqual(["aws"]);
    const aws = designSystemPrompt();
    // Not offered as a kind or as guidance (an AWS site's connection list may still name a Worker as a target).
    expect(aws).not.toContain("- cloudflare.Worker:");
    expect(aws).not.toContain("CLOUDFLARE.");
  });

  test("a Cloudflare stack, or a picture that names Cloudflare services, gets both", async () => {
    const { cloudsFor, designSystemPrompt } = await import("../src/design");
    expect(cloudsFor("cloudflare", "anything")).toEqual(["aws", "cloudflare"]);
    expect(cloudsFor("aws", "A Cloudflare Worker in front of R2")).toEqual(["aws", "cloudflare"]);
    expect(cloudsFor("aws", "Durable Objects hold each chat room")).toEqual(["aws", "cloudflare"]);
    const both = designSystemPrompt(["aws", "cloudflare"]);
    expect(both).toContain("- cloudflare.Worker:");
    expect(both).toContain("- cloudflare.D1:");
    expect(both).toContain("CLOUDFLARE.");
    expect(both).toContain("aws.Function");
  });

  test("an ordinary word like worker does not switch Cloudflare on", async () => {
    const { cloudsFor } = await import("../src/design");
    expect(cloudsFor("aws", "SQS queue feeding EC2 worker groups and a Lambda worker")).toEqual([
      "aws",
    ]);
  });
});

describe("excluding a cloud removes its kinds from the assistant and designer prompts", () => {
  test("declared clouds govern cloudsFor, even when a picture mentions the excluded cloud", async () => {
    const { cloudsFor } = await import("../src/design");
    expect(cloudsFor("aws", "ALB and EC2", ["aws", "cloudflare"])).toEqual(["aws", "cloudflare"]);
    expect(cloudsFor("aws", "A Cloudflare Worker in front of R2", ["aws"])).toEqual(["aws"]);
    expect(cloudsFor("cloudflare", "ALB and DynamoDB", ["cloudflare"])).toEqual(["cloudflare"]);
  });

  test("the import designer omits Cloudflare kinds when Cloudflare is off, AWS kinds when AWS is off, and keeps prefer-one-cloud when both are on", async () => {
    const { checkDesign, designSystemPrompt } = await import("../src/design");
    const awsOnly = designSystemPrompt(["aws"]);
    expect(awsOnly).toContain("- aws.Function:");
    expect(awsOnly).not.toMatch(/\bcloudflare\.[A-Z]/);
    expect(awsOnly).not.toContain("CLOUDFLARE.");

    const cfOnly = designSystemPrompt(["cloudflare"]);
    expect(cfOnly).toContain("- cloudflare.Worker:");
    expect(cfOnly).toContain("- cloudflare.Kv:");
    expect(cfOnly).not.toMatch(/\baws\.[A-Z]/);

    const both = designSystemPrompt(["aws", "cloudflare"]);
    expect(both).toContain("- aws.Function:");
    expect(both).toContain("- cloudflare.Worker:");
    expect(both).toContain("prefer one cloud");

    expect(
      checkDesign(
        {
          summary: "edge",
          components: [
            {
              name: "Edge",
              kind: "cloudflare.Worker",
              why: "edge",
              covers: [],
              props: { handler: "packages/workers/src/api.ts" },
              pulumi: false,
            },
          ],
          connections: [],
          dropped: [],
          questions: [],
          tradeoffs: [],
          decisions: [],
          cost: "",
          answer: "",
        },
        undefined,
        ["aws"],
      ).join(" "),
    ).toContain("Cloudflare is turned off");
  });

  test("the canvas assistant omits Cloudflare kinds when Cloudflare is off and AWS kinds when AWS is off", async () => {
    const { canvasInstructions } = await import("../src/agent");
    const awsOnly = canvasInstructions(["aws"]);
    expect(awsOnly).toContain("- aws.Function:");
    expect(awsOnly).not.toMatch(/\bcloudflare\.[A-Z]/);

    const cfOnly = canvasInstructions(["cloudflare"]);
    expect(cfOnly).toContain("- cloudflare.Worker:");
    expect(cfOnly).toContain("- cloudflare.Kv:");
    expect(cfOnly).not.toMatch(/\baws\.[A-Z]/);

    const both = canvasInstructions(["aws", "cloudflare"]);
    expect(both).toContain("- aws.Function:");
    expect(both).toContain("- cloudflare.Worker:");
    expect(both).toContain("prefer one cloud");
  });
});
