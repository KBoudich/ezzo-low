import { cloudsOf, type Graph, type Node } from "@ezzo-low/graph";
import { estimateStack, parseAcu, parseSizeGb } from "./estimate";
import type { FinOpsFinding, RateBundle, StackEstimate } from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function cloneWithNodeProp(graph: Graph, nodeId: string, patch: Record<string, unknown>): Graph {
  return {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.id === nodeId ? { ...n, props: { ...n.props, ...patch } } : n,
    ),
  };
}

/** Applies a deterministic FinOps optimization to a graph, returning a new graph or undefined if not auto-fixable. */
export function fixFinopsFinding(graph: Graph, finding: FinOpsFinding): Graph | undefined {
  if (!finding.autoFixable) return undefined;
  const node = graph.nodes.find((n) => n.id === finding.target);
  if (!node?.managed) return undefined;

  switch (finding.code) {
    case "arm64-graviton":
      return cloneWithNodeProp(graph, node.id, { architecture: "arm64" });
    case "vpc-nat-managed":
      return cloneWithNodeProp(graph, node.id, { nat: "ec2" });
    case "aurora-always-on-floor": {
      const existing = isObj(node.props.scaling) ? node.props.scaling : {};
      return cloneWithNodeProp(graph, node.id, {
        scaling: { ...existing, min: "0 ACU" },
      });
    }
    case "aurora-proxy-fixed-cost":
      return cloneWithNodeProp(graph, node.id, { proxy: false });
    case "fargate-spot-candidate":
      return cloneWithNodeProp(graph, node.id, { capacity: "spot" });
    case "missing-concurrency-cap": {
      const existing = isObj(node.props.concurrency) ? node.props.concurrency : {};
      return cloneWithNodeProp(graph, node.id, {
        concurrency: { ...existing, reserved: 20 },
      });
    }
    case "oversized-lambda-memory":
      return cloneWithNodeProp(graph, node.id, { memory: "512 MB" });
    default:
      return undefined;
  }
}

/**
 * Analyzes a stack and its active cost estimate to surface concrete right-sizing fixes,
 * cost guards, architecture crossover points, and budget alerts.
 */
export function finopsFindings(
  graph: Graph,
  estimate: StackEstimate,
  rates?: RateBundle,
): FinOpsFinding[] {
  const out: FinOpsFinding[] = [];
  const costById = new Map(estimate.nodes.map((n) => [n.nodeId, n]));
  const clouds = cloudsOf(graph);
  const lowScale = estimate.preset === "idle" || estimate.preset === "mvp";
  const highScale = estimate.preset === "growth" || estimate.preset === "scale";

  const savingsIf = (node: Node, patch: Record<string, unknown>): number => {
    const alt = cloneWithNodeProp(graph, node.id, patch);
    const altEst = estimateStack(alt, {
      rates,
      preset: estimate.preset,
      profile: estimate.profile,
      includeFreeTier: estimate.includeFreeTier,
    });
    return round2(Math.max(0, estimate.totalMonthlyUsd.expected - altEst.totalMonthlyUsd.expected));
  };

  // Budget overrun check
  if (
    graph.finops?.monthlyBudgetUsd !== undefined &&
    estimate.totalMonthlyUsd.expected > graph.finops.monthlyBudgetUsd
  ) {
    const over = round2(estimate.totalMonthlyUsd.expected - graph.finops.monthlyBudgetUsd);
    out.push({
      code: "budget-exceeded",
      target: "stack",
      name: graph.app.name,
      severity: "budget",
      message: `Estimated ${estimate.preset} spend ($${estimate.totalMonthlyUsd.expected.toFixed(2)}/mo) exceeds your $${graph.finops.monthlyBudgetUsd.toFixed(2)}/mo budget by $${over.toFixed(2)}/mo.`,
      autoFixable: false,
      assistantPrompt: `Reduce the estimated monthly cost of this stack at ${estimate.preset} scale to stay under $${graph.finops.monthlyBudgetUsd}/mo.`,
    });
  }

  for (const n of graph.nodes) {
    if (!n.managed) continue;
    const nc = costById.get(n.id);
    if (!nc) continue;

    // 1. Graviton ARM64 right-sizing for Lambda & Fargate
    if (
      (n.kind === "aws.Function" || n.kind === "aws.Service") &&
      n.props.architecture !== "arm64" &&
      nc.totalMonthlyUsd.expected >= 1
    ) {
      const saved = savingsIf(n, { architecture: "arm64" });
      if (saved >= 0.5) {
        out.push({
          code: "arm64-graviton",
          target: n.id,
          name: n.name,
          severity: "savings",
          message: `${n.name} runs on x86_64. Switching to arm64 (Graviton) lowers compute cost by ~$${saved.toFixed(2)}/mo.`,
          estimatedSavingsMonthlyUsd: saved,
          fixLabel: "Switch to arm64",
          autoFixable: true,
        });
      }
    }

    // 2. Managed NAT Gateway -> EC2 NAT
    if (
      n.kind === "aws.Vpc" &&
      (n.props.nat === "managed" ||
        n.props.nat === true ||
        (isObj(n.props.nat) && n.props.nat.type === "managed"))
    ) {
      const saved = savingsIf(n, { nat: "ec2" });
      out.push({
        code: "vpc-nat-managed",
        target: n.id,
        name: n.name,
        severity: "savings",
        message: `${n.name} uses a managed NAT Gateway (~$${nc.fixedMonthlyUsd.toFixed(2)}/mo fixed). Switching to EC2 NAT saves ~$${saved.toFixed(2)}/mo (or disable NAT if private subnets need no internet).`,
        estimatedSavingsMonthlyUsd: saved,
        fixLabel: "Use EC2 NAT",
        autoFixable: true,
      });
    }

    // 3. Fargate Spot candidate
    if (n.kind === "aws.Service" && n.props.capacity !== "spot" && nc.fixedMonthlyUsd >= 5) {
      const saved = savingsIf(n, { capacity: "spot" });
      if (saved >= 2) {
        out.push({
          code: "fargate-spot-candidate",
          target: n.id,
          name: n.name,
          severity: "savings",
          message: `${n.name} runs on regular Fargate. If it tolerates occasional interruption, Fargate Spot saves ~$${saved.toFixed(2)}/mo.`,
          estimatedSavingsMonthlyUsd: saved,
          fixLabel: "Use Fargate Spot",
          autoFixable: true,
        });
      }
    }

    // 3b. Aurora Serverless v2 non-zero ACU floor & RDS Proxy fixed billing caveats
    if (n.kind === "aws.Aurora") {
      const scaling = isObj(n.props.scaling) ? n.props.scaling : undefined;
      const minAcu = scaling && scaling.min !== undefined ? parseAcu(scaling.min, 0) : 0;
      if (minAcu > 0 && nc.fixedMonthlyUsd >= 5) {
        const saved = savingsIf(n, { scaling: { ...scaling, min: "0 ACU" } });
        out.push({
          code: "aurora-always-on-floor",
          target: n.id,
          name: n.name,
          severity: "savings",
          message: `${n.name} sets scaling.min to ${minAcu} ACU, keeping capacity warm 24/7 (~$${nc.fixedMonthlyUsd.toFixed(2)}/mo fixed even with zero traffic). Setting scaling.min to "0 ACU" auto-pauses when idle${saved > 0 ? ` (saves ~$${saved.toFixed(2)}/mo)` : ""} at the cost of a ~15s cold wake.`,
          ...(saved > 0 ? { estimatedSavingsMonthlyUsd: saved } : {}),
          fixLabel: "Scale to 0 ACU",
          autoFixable: true,
        });
      }
      if (n.props.proxy && lowScale) {
        const saved = savingsIf(n, { proxy: false });
        out.push({
          code: "aurora-proxy-fixed-cost",
          target: n.id,
          name: n.name,
          severity: "savings",
          message: `${n.name} enables RDS Proxy, which bills a 2 vCPU minimum 24/7 (~$${saved > 0 ? saved.toFixed(2) : "21.90"}/mo fixed) even when Aurora scales to 0 ACU. Disable it at ${estimate.preset} scale unless Lambda connection pooling is required.`,
          ...(saved > 0 ? { estimatedSavingsMonthlyUsd: saved } : {}),
          fixLabel: "Disable RDS Proxy",
          autoFixable: true,
        });
      }
    }

    // 4. Always-on DB at low scale -> Aurora Serverless v2 (min 0 ACU)
    if (
      (n.kind === "aws.Postgres" || n.kind === "aws.Mysql") &&
      lowScale &&
      nc.fixedMonthlyUsd >= 8
    ) {
      out.push({
        code: "db-idle-at-low-scale",
        target: n.id,
        name: n.name,
        severity: "crossover",
        message: `${n.name} (${n.kind}) bills ~$${nc.fixedMonthlyUsd.toFixed(2)}/mo even at ${estimate.preset} scale. Consider aws.Aurora with min 0 ACU to scale to zero when idle.`,
        autoFixable: false,
        assistantPrompt: `Replace ${n.name} (${n.kind}) with aws.Aurora configured with scaling min 0 ACU so it scales to zero when idle.`,
      });
    }

    // 4b. Always-on Redis/Valkey at low scale -> DynamoDB or Cloudflare KV
    if (n.kind === "aws.Redis" && lowScale && nc.fixedMonthlyUsd >= 8) {
      const alt = clouds.includes("cloudflare")
        ? "cloudflare.Kv or aws.Dynamo"
        : "aws.Dynamo (pay-per-request)";
      out.push({
        code: "redis-idle-at-low-scale",
        target: n.id,
        name: n.name,
        severity: "crossover",
        message: `${n.name} (ElastiCache) runs 24/7 and bills ~$${nc.fixedMonthlyUsd.toFixed(2)}/mo even with zero traffic. At ${estimate.preset} scale, ${alt} scales to $0 when idle.`,
        autoFixable: false,
        assistantPrompt: `Compare keeping ${n.name} (aws.Redis) vs replacing it with ${alt} to eliminate always-on idle cost at ${estimate.preset} scale.`,
      });
    }

    // 4c. Always-on OpenSearch at low scale
    if (n.kind === "aws.OpenSearch" && lowScale && nc.fixedMonthlyUsd >= 15) {
      out.push({
        code: "opensearch-idle-at-low-scale",
        target: n.id,
        name: n.name,
        severity: "crossover",
        message: `${n.name} (OpenSearch) runs 24/7 and bills ~$${nc.fixedMonthlyUsd.toFixed(2)}/mo even with zero queries. At ${estimate.preset} scale, Postgres full-text search (on aws.Aurora 0 ACU) avoids always-on search cluster costs.`,
        autoFixable: false,
        assistantPrompt: `Compare keeping ${n.name} (aws.OpenSearch) vs using Postgres full-text search on aws.Aurora (0 ACU) at ${estimate.preset} scale.`,
      });
    }

    // 5. Always-on Service at low scale -> Lambda
    if (n.kind === "aws.Service" && lowScale && nc.fixedMonthlyUsd >= 8) {
      out.push({
        code: "service-idle-at-low-scale",
        target: n.id,
        name: n.name,
        severity: "crossover",
        message: `${n.name} keeps container tasks running 24/7 (~$${nc.fixedMonthlyUsd.toFixed(2)}/mo idle). At ${estimate.preset} scale, aws.Function scales to zero.`,
        autoFixable: false,
        assistantPrompt: `Compare keeping ${n.name} as aws.Service vs moving it to aws.Function for ${estimate.preset} scale.`,
      });
    }

    // 6. Lambda -> Fargate crossover at Growth/Scale
    if (n.kind === "aws.Function" && highScale && nc.usageMonthlyUsd.expected >= 45) {
      out.push({
        code: "lambda-to-fargate-crossover",
        target: n.id,
        name: n.name,
        severity: "crossover",
        message: `${n.name} reaches ~$${nc.usageMonthlyUsd.expected.toFixed(2)}/mo at ${estimate.preset} scale. Sustained high-volume workloads can be cheaper on aws.Service (Fargate).`,
        autoFixable: false,
        assistantPrompt: `Compare ${n.name} as aws.Function vs aws.Service on Fargate at ${estimate.preset} scale.`,
      });
    }

    // 7. S3 / CloudFront high egress -> Cloudflare R2 crossover (when Cloudflare is enabled)
    if (
      (n.kind === "aws.Bucket" || n.kind === "aws.Router") &&
      clouds.includes("cloudflare") &&
      highScale &&
      nc.usageMonthlyUsd.expected >= 50
    ) {
      out.push({
        code: "egress-to-r2-crossover",
        target: n.id,
        name: n.name,
        severity: "crossover",
        message: `${n.name} egress costs ~$${nc.usageMonthlyUsd.expected.toFixed(2)}/mo at ${estimate.preset} scale. Cloudflare R2 (cloudflare.Bucket) charges $0 egress.`,
        autoFixable: false,
        assistantPrompt: `Compare serving media/assets from ${n.name} vs cloudflare.Bucket (R2) to eliminate egress costs at ${estimate.preset} scale.`,
      });
    }

    // 8. Oversized Lambda memory
    if (n.kind === "aws.Function") {
      const memGb = parseSizeGb(n.props.memory, 1);
      if (memGb > 1 && nc.usageMonthlyUsd.expected >= 5) {
        const saved = savingsIf(n, { memory: "512 MB" });
        if (saved >= 2) {
          out.push({
            code: "oversized-lambda-memory",
            target: n.id,
            name: n.name,
            severity: "savings",
            message: `${n.name} allocates ${Math.round(memGb * 1024)} MB memory. If CPU-light, lowering to 512 MB saves ~$${saved.toFixed(2)}/mo.`,
            estimatedSavingsMonthlyUsd: saved,
            fixLabel: "Lower to 512 MB",
            autoFixable: true,
          });
        }
      }
      // 9. Missing concurrency cap on internet-routed functions
      const isRouted = graph.edges.some((e) => e.kind === "route" && e.to === n.id);
      const hasReserved =
        isObj(n.props.concurrency) && typeof n.props.concurrency.reserved === "number";
      if (isRouted && !hasReserved) {
        out.push({
          code: "missing-concurrency-cap",
          target: n.id,
          name: n.name,
          severity: "guard",
          message: `${n.name} has no reserved concurrency ceiling. Setting a cap (no AWS fee) limits runaway bills during traffic spikes.`,
          fixLabel: "Set cap (20)",
          autoFixable: true,
        });
      }
    }
  }

  return out;
}
