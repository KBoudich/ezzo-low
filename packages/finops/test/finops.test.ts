import { describe, expect, test } from "bun:test";
import { emptyGraph, type Graph, makeEdge } from "@ezzo-low/graph";
import {
  costDelta,
  defaultRateBundle,
  estimatePreview24h,
  estimateScaleMatrix,
  estimateStack,
  finopsFindings,
  fixFinopsFinding,
  mergeRateCards,
  parseScheduleMonthlyRuns,
} from "../src";

function serverlessStack(): Graph {
  const g = emptyGraph("orders-app", "eu-west-1");
  g.nodes = [
    {
      id: "n1",
      kind: "aws.ApiGatewayV2",
      name: "Api",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "n2",
      kind: "aws.Function",
      name: "CreateOrder",
      props: { handler: "packages/functions/src/create.handler", memory: "1024 MB" },
      position: { x: 260, y: 0 },
      managed: true,
    },
    {
      id: "n3",
      kind: "aws.Dynamo",
      name: "Orders",
      props: { fields: { id: "string" }, primaryIndex: { hashKey: "id" } },
      position: { x: 520, y: 0 },
      managed: true,
    },
    {
      id: "n4",
      kind: "aws.CronV2",
      name: "DailyCleanup",
      props: { schedule: "rate(1 hour)" },
      position: { x: 0, y: 120 },
      managed: true,
    },
  ];
  g.edges = [
    makeEdge({ from: "n1", to: "n2", kind: "route", props: { route: "POST /orders" } }),
    makeEdge({ from: "n2", to: "n3", kind: "link", props: {} }),
    makeEdge({ from: "n4", to: "n2", kind: "schedule", props: {} }),
  ];
  return g;
}

describe("@ezzo-low/finops", () => {
  test("parses rate and cron schedules into monthly runs", () => {
    expect(parseScheduleMonthlyRuns("rate(5 minutes)")).toBe(8760);
    expect(parseScheduleMonthlyRuns("rate(1 hour)")).toBe(730);
    expect(parseScheduleMonthlyRuns("rate(1 day)")).toBe(30);
    expect(parseScheduleMonthlyRuns("cron(0 3 * * ? *)")).toBe(30);
    expect(parseScheduleMonthlyRuns("0 * * * *")).toBe(730);
  });

  test("pure serverless stack costs $0 fixed while idle and scales smoothly across tiers", () => {
    const g = serverlessStack();
    const matrix = estimateScaleMatrix(g);
    expect(matrix.tiers.idle.fixedMonthlyUsd).toBe(0);
    expect(matrix.tiers.mvp.totalMonthlyUsd.expected).toBeLessThan(
      matrix.tiers.startup.totalMonthlyUsd.expected,
    );
    expect(matrix.tiers.startup.totalMonthlyUsd.expected).toBeLessThan(
      matrix.tiers.growth.totalMonthlyUsd.expected,
    );
    expect(matrix.tiers.growth.totalMonthlyUsd.expected).toBeLessThan(
      matrix.tiers.scale.totalMonthlyUsd.expected,
    );
    expect(matrix.active.coverage.estimated).toBe(4);
    expect(matrix.active.coverage.unestimated).toBe(0);
  });

  test("free tier toggle reduces startup/mvp bill compared to gross list price", () => {
    const g = serverlessStack();
    const gross = estimateStack(g, { preset: "mvp", includeFreeTier: false });
    const withFree = estimateStack(g, { preset: "mvp", includeFreeTier: true });
    expect(withFree.totalMonthlyUsd.expected).toBeLessThanOrEqual(gross.totalMonthlyUsd.expected);
  });

  test("VPC with NAT disabled bills $0 fixed; managed NAT bills hourly across AZs", () => {
    const g = emptyGraph("vpc-test", "us-east-1");
    g.nodes = [
      {
        id: "n1",
        kind: "aws.Vpc",
        name: "Net",
        props: { az: 2 },
        position: { x: 0, y: 0 },
        managed: true,
      },
    ];
    expect(estimateStack(g, { preset: "idle" }).fixedMonthlyUsd).toBe(0);

    const withNat: Graph = {
      ...g,
      nodes: [{ ...g.nodes[0]!, props: { az: 2, nat: "managed" } }],
    };
    const est = estimateStack(withNat, { preset: "idle" });
    expect(est.fixedMonthlyUsd).toBeGreaterThan(50);

    const preview = estimatePreview24h(withNat);
    expect(preview.estimated24hUsd).toBeGreaterThan(1.5);
    expect(preview.alwaysOnNodes).toHaveLength(1);
  });

  test("arm64 and NAT findings produce auto-fixable proposals that lower cost", () => {
    const g = serverlessStack();
    g.nodes.push({
      id: "n5",
      kind: "aws.Vpc",
      name: "Net",
      props: { az: 2, nat: "managed" },
      position: { x: 0, y: 240 },
      managed: true,
    });
    const est = estimateStack(g, { preset: "startup" });
    const findings = finopsFindings(g, est);
    const arm = findings.find((f) => f.code === "arm64-graviton");
    const nat = findings.find((f) => f.code === "vpc-nat-managed");
    expect(arm?.autoFixable).toBe(true);
    expect(nat?.autoFixable).toBe(true);

    const fixed = fixFinopsFinding(g, nat!)!;
    const delta = costDelta(g, fixed, { preset: "startup" });
    expect(delta.diffExpected).toBeLessThan(0);
    expect(delta.idleDiff).toBeLessThan(0);
  });

  test("unmanaged custom nodes are explicitly counted as unestimated", () => {
    const g = serverlessStack();
    g.nodes.push({
      id: "n9",
      kind: "custom",
      name: "CustomThing",
      props: {},
      position: { x: 0, y: 300 },
      managed: false,
      source: "new Custom()",
    });
    const est = estimateStack(g);
    expect(est.coverage.unestimated).toBe(1);
    expect(est.nodes.find((n) => n.nodeId === "n9")?.status).toBe("unestimated");
  });

  test("mergeRateCards overrides baseline snapshot with live API rates", () => {
    const base = defaultRateBundle("us-east-1");
    expect(base.awsSource).toBe("bundled-snapshot");
    const merged = mergeRateCards(base, [
      {
        provider: "aws",
        service: "AWSLambda",
        region: "us-east-1",
        currency: "USD",
        fetchedAt: "2026-12-13T12:00:00Z",
        source: "live-api",
        sourceUrl:
          "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/current/us-east-1/index.json",
        rates: { "aws.lambda.reqPerMillion": 0.25 },
      },
    ]);
    expect(merged.awsSource).toBe("live-api");
    expect(merged.rates["aws.lambda.reqPerMillion"]).toBe(0.25);
  });

  test("surfaces scale-to-zero caveats for Aurora floor/proxy, Redis, and OpenSearch", () => {
    const g = emptyGraph("caveats", "us-east-1");
    g.nodes = [
      {
        id: "a1",
        kind: "aws.Aurora",
        name: "OrdersDb",
        props: { engine: "postgres", scaling: { min: "0.5 ACU", max: "4 ACU" }, proxy: true },
        position: { x: 0, y: 0 },
        managed: true,
      },
      {
        id: "r1",
        kind: "aws.Redis",
        name: "SessionCache",
        props: { instance: "t4g.micro" },
        position: { x: 200, y: 0 },
        managed: true,
      },
      {
        id: "o1",
        kind: "aws.OpenSearch",
        name: "CatalogSearch",
        props: { instance: "t3.small" },
        position: { x: 400, y: 0 },
        managed: true,
      },
    ];
    const est = estimateStack(g, { preset: "mvp" });
    const findings = finopsFindings(g, est);
    const codes = findings.map((f) => f.code);
    expect(codes).toContain("aurora-always-on-floor");
    expect(codes).toContain("aurora-proxy-fixed-cost");
    expect(codes).toContain("redis-idle-at-low-scale");
    expect(codes).toContain("opensearch-idle-at-low-scale");

    const floorFix = findings.find((f) => f.code === "aurora-always-on-floor")!;
    const fixedFloor = fixFinopsFinding(g, floorFix)!;
    expect((fixedFloor.nodes[0]!.props.scaling as { min: string }).min).toBe("0 ACU");

    const proxyFix = findings.find((f) => f.code === "aurora-proxy-fixed-cost")!;
    const fixedProxy = fixFinopsFinding(fixedFloor, proxyFix)!;
    expect(fixedProxy.nodes[0]!.props.proxy).toBe(false);
    expect(estimateStack(fixedProxy, { preset: "idle" }).nodes[0]!.fixedMonthlyUsd).toBe(0);
  });
});
