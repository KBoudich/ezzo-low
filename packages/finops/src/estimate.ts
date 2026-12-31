import {
  type Graph,
  type Node,
  nodeCloud,
  type ScalePreset,
  type UsageProfile,
} from "@ezzo-low/graph";
import { BUILTIN_SCALES, resolveProfile } from "./presets";
import { type NodeTraffic, propagateTraffic } from "./propagate";
import { defaultRateBundle } from "./rates";
import type {
  BuiltinScale,
  CostBand,
  CostDelta,
  LineItem,
  NodeCost,
  Preview24hEstimate,
  RateBundle,
  ScaleMatrix,
  StackEstimate,
} from "./types";

const HOURS_PER_MONTH = 730;
const DAYS_PER_MONTH = 30.4375;

const round2 = (n: number) => Math.round(n * 100) / 100;
const pos = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

/** Parses SST size strings like "1024 MB", "0.5 GB", "20 GB" into GB. */
export function parseSizeGb(raw: unknown, fallbackGb: number): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return fallbackGb;
  const m = /^(\d+(?:\.\d+)?)\s*(mb|gb|tb)$/i.exec(raw.trim());
  if (!m) return fallbackGb;
  const val = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  if (unit === "mb") return val / 1024;
  if (unit === "tb") return val * 1024;
  return val;
}

/** Parses SST CPU strings like "0.25 vCPU", "1 vCPU" into vCPU count. */
export function parseVcpu(raw: unknown, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return fallback;
  const m = /^(\d+(?:\.\d+)?)\s*v?cpu$/i.exec(raw.trim());
  return m ? Number(m[1]) : fallback;
}

/** Parses Aurora ACU values like "0 ACU", "0.5 ACU", 2 into a number. */
export function parseAcu(raw: unknown, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return fallback;
  const m = /^(\d+(?:\.\d+)?)\s*(?:acu)?$/i.exec(raw.trim());
  return m ? Number(m[1]) : fallback;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function r(rates: RateBundle, key: string, fallback = 0): number {
  return rates.rates[key] ?? fallback;
}

function bandFrom(fixed: number, usageExpected: number): { usage: CostBand; total: CostBand } {
  const usage: CostBand = {
    low: round2(usageExpected * 0.5),
    expected: round2(usageExpected),
    high: round2(usageExpected * 2.0),
  };
  return {
    usage,
    total: {
      low: round2(fixed + usage.low),
      expected: round2(fixed + usage.expected),
      high: round2(fixed + usage.high),
    },
  };
}

function makeNodeCost(
  node: Node,
  items: LineItem[],
  assumptions: string[],
  status: NodeCost["status"] = "estimated",
  reason?: string,
): NodeCost {
  const fixed = round2(
    items.filter((i) => i.kind === "fixed").reduce((s, i) => s + i.monthlyUsd, 0),
  );
  const usageExpected = items
    .filter((i) => i.kind === "usage")
    .reduce((s, i) => s + i.monthlyUsd, 0);
  const { usage, total } = bandFrom(fixed, usageExpected);
  const cloud = nodeCloud(node.kind) ?? "other";
  return {
    nodeId: node.id,
    name: node.name,
    kind: node.kind,
    cloud,
    status,
    ...(reason ? { reason } : {}),
    fixedMonthlyUsd: fixed,
    usageMonthlyUsd: usage,
    totalMonthlyUsd: total,
    items,
    assumptions,
  };
}

function priceNode(
  node: Node,
  traffic: NodeTraffic,
  profile: UsageProfile,
  rates: RateBundle,
  includeFreeTier: boolean,
  cfWorkersPaidAssigned: { used: boolean },
): NodeCost {
  const assumptions = [...traffic.notes];
  if (!node.managed) {
    return makeNodeCost(
      node,
      [],
      assumptions,
      "unestimated",
      "Hand-written custom code — resources are not statically priced.",
    );
  }

  const p = node.props;
  const items: LineItem[] = [];
  const add = (
    label: string,
    kind: "fixed" | "usage",
    quantity: number,
    unit: string,
    unitPrice: number,
  ) => {
    const monthlyUsd = round2(pos(quantity) * pos(unitPrice));
    if (quantity > 0 || monthlyUsd > 0) {
      items.push({ label, kind, quantity: round2(quantity), unit, unitPrice, monthlyUsd });
    }
  };

  switch (node.kind) {
    case "aws.Function": {
      const memGb = parseSizeGb(p.memory, 1); // SST default 1024 MB = 1 GB
      const arch = p.architecture === "arm64" ? "arm64" : "x86_64";
      const reqs = pos(traffic.requests);
      const billableReqs = includeFreeTier ? Math.max(0, reqs - 1_000_000) : reqs;
      const gbSec = reqs * (traffic.durationMs / 1000) * memGb;
      const billableGbSec = includeFreeTier ? Math.max(0, gbSec - 400_000) : gbSec;
      add(
        "Requests",
        "usage",
        billableReqs / 1_000_000,
        "1M req",
        r(rates, "aws.lambda.reqPerMillion"),
      );
      add(
        `Compute (${arch}, ${Math.round(memGb * 1024)} MB)`,
        "usage",
        billableGbSec,
        "GB-sec",
        r(rates, `aws.lambda.gbSec.${arch}`),
      );
      const storageGb = parseSizeGb(p.storage, 0.5);
      if (storageGb > 0.5) {
        add(
          "Extra ephemeral storage",
          "usage",
          reqs * (traffic.durationMs / 1000) * (storageGb - 0.5),
          "GB-sec",
          r(rates, "aws.lambda.ephemeralGbSec"),
        );
      }
      if (
        isObj(p.concurrency) &&
        typeof p.concurrency.provisioned === "number" &&
        p.concurrency.provisioned > 0
      ) {
        add(
          `Provisioned concurrency (${p.concurrency.provisioned})`,
          "fixed",
          p.concurrency.provisioned * memGb * HOURS_PER_MONTH,
          "GB-hr",
          r(rates, "aws.lambda.provisionedGbHr"),
        );
      }
      assumptions.push(`${Math.round(memGb * 1024)} MB · ${arch} · ${traffic.durationMs}ms avg`);
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Service": {
      const vcpu = parseVcpu(p.cpu, 0.25);
      const memGb = parseSizeGb(p.memory, 0.5);
      const arch = p.architecture === "arm64" ? "arm64" : "x86_64";
      const minTasks =
        isObj(p.scaling) && typeof p.scaling.min === "number" ? Math.max(0, p.scaling.min) : 1;
      const maxTasks =
        isObj(p.scaling) && typeof p.scaling.max === "number"
          ? Math.max(minTasks, p.scaling.max)
          : Math.max(minTasks, 1);
      const isSpot =
        p.capacity === "spot" ||
        (isObj(p.capacity) &&
          Object.keys(p.capacity).some((k) => k.toLowerCase().includes("spot")));
      const spotMult = isSpot ? r(rates, "aws.fargate.spotDiscount", 0.3) : 1;
      const vcpuRate = r(rates, `aws.fargate.vcpuHr.${arch}`) * spotMult;
      const memRate = r(rates, `aws.fargate.gbHr.${arch}`) * spotMult;

      // Fixed baseline: `minTasks` running 24/7
      if (minTasks > 0) {
        add(
          `Baseline vCPU (${minTasks}× ${vcpu} vCPU, ${arch}${isSpot ? " Spot" : ""})`,
          "fixed",
          minTasks * vcpu * HOURS_PER_MONTH,
          "vCPU-hr",
          vcpuRate,
        );
        add(
          `Baseline Memory (${minTasks}× ${memGb} GB)`,
          "fixed",
          minTasks * memGb * HOURS_PER_MONTH,
          "GB-hr",
          memRate,
        );
      }
      // Auto-scaled tasks above min based on request load or explicit override
      const estimatedNeeded =
        traffic.avgCapacity !== undefined
          ? traffic.avgCapacity
          : Math.min(maxTasks, Math.max(minTasks, Math.ceil(traffic.requests / 2_500_000)));
      const extraTasks = Math.max(0, estimatedNeeded - minTasks);
      if (extraTasks > 0) {
        add(
          `Auto-scaled compute (+${extraTasks} avg tasks)`,
          "usage",
          extraTasks * (vcpu * vcpuRate + memGb * memRate) * HOURS_PER_MONTH,
          "USD-eq",
          1,
        );
      }
      const storageGb = parseSizeGb(p.storage, 20);
      if (storageGb > 20) {
        add(
          "Extra ephemeral storage",
          "fixed",
          Math.max(1, minTasks) * (storageGb - 20) * HOURS_PER_MONTH,
          "GB-hr",
          r(rates, "aws.fargate.ephemeralGbHr"),
        );
      }
      // SST creates an ALB automatically when `public` or `loadBalancer` (without external instance) is set.
      const hasImplicitAlb =
        Boolean(p.public) || (isObj(p.loadBalancer) && !("instance" in p.loadBalancer));
      if (hasImplicitAlb) {
        add(
          "Service Load Balancer (ALB)",
          "fixed",
          HOURS_PER_MONTH,
          "hours",
          r(rates, "aws.alb.hourly"),
        );
      }
      assumptions.push(
        `Fargate ${arch}${isSpot ? " Spot" : ""} · ${vcpu} vCPU / ${memGb} GB · scaling ${minTasks}..${maxTasks}`,
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Vpc": {
      const az = typeof p.az === "number" && p.az > 0 ? p.az : 2;
      const nat = p.nat;
      if (nat === "managed" || nat === true || (isObj(nat) && nat.type === "managed")) {
        add(
          `Managed NAT Gateway (${az} AZs)`,
          "fixed",
          az * HOURS_PER_MONTH,
          "hours",
          r(rates, "aws.vpc.natHourly"),
        );
        if (profile.egressGb > 0) {
          add("NAT data processed", "usage", profile.egressGb, "GB", r(rates, "aws.vpc.natPerGb"));
        }
        assumptions.push(`Managed NAT enabled across ${az} AZs`);
      } else if (nat === "ec2" || (isObj(nat) && nat.type === "ec2")) {
        add(
          `EC2 NAT instances (${az}× t4g.nano)`,
          "fixed",
          az * HOURS_PER_MONTH,
          "hours",
          r(rates, "aws.ec2.t4g.nano.hr"),
        );
        assumptions.push(`EC2 NAT enabled across ${az} AZs`);
      } else {
        assumptions.push("NAT disabled ($0 VPC baseline)");
      }
      if (p.bastion) {
        add(
          "Bastion host (t4g.nano)",
          "fixed",
          HOURS_PER_MONTH,
          "hours",
          r(rates, "aws.ec2.t4g.nano.hr"),
        );
      }
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Postgres":
    case "aws.Mysql": {
      const instance = typeof p.instance === "string" ? p.instance : "t4g.micro";
      const rateKey = `aws.rds.${instance}.hr`;
      const hourly = r(rates, rateKey, r(rates, "aws.rds.t4g.micro.hr"));
      const multiAz = p.multiAz === true ? 2 : 1;
      const replicas = typeof p.replicas === "number" && p.replicas > 0 ? p.replicas : 0;
      const storageGb = Math.max(parseSizeGb(p.storage, 20), traffic.storageGb);
      add(
        `DB Instance (${instance}${multiAz === 2 ? " Multi-AZ" : ""})`,
        "fixed",
        multiAz * HOURS_PER_MONTH,
        "hours",
        hourly,
      );
      if (replicas > 0) {
        add(
          `Read replicas (${replicas}× ${instance})`,
          "fixed",
          replicas * HOURS_PER_MONTH,
          "hours",
          hourly,
        );
      }
      add("Storage (gp3)", "fixed", storageGb * multiAz, "GB-mo", r(rates, "aws.rds.storageGbMo"));
      if (p.proxy) {
        add(
          "RDS Proxy (2 vCPU min)",
          "fixed",
          2 * HOURS_PER_MONTH,
          "vCPU-hr",
          r(rates, "aws.rds.proxyVcpuHr"),
        );
      }
      assumptions.push(
        `${instance} · ${Math.round(storageGb)} GB${multiAz === 2 ? " · Multi-AZ" : ""}`,
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Aurora": {
      const scaling = isObj(p.scaling) ? p.scaling : undefined;
      // SST v4 sst.aws.Aurora defaults scaling to { min: "0 ACU", max: "4 ACU" } (auto-pause when idle).
      const minAcu = scaling && scaling.min !== undefined ? parseAcu(scaling.min, 0) : 0;
      const maxAcu = scaling ? parseAcu(scaling.max, 4) : 4;
      const replicas = typeof p.replicas === "number" && p.replicas > 0 ? p.replicas : 0;
      const acuRate = r(rates, "aws.aurora.acuHr");
      if (minAcu > 0) {
        add(
          `Minimum capacity (${minAcu} ACU)`,
          "fixed",
          minAcu * (1 + replicas) * HOURS_PER_MONTH,
          "ACU-hr",
          acuRate,
        );
      }
      const activeHours = profile.activeHoursPerDay * DAYS_PER_MONTH;
      const activeAcu =
        traffic.avgCapacity ??
        Math.min(
          maxAcu,
          Math.max(
            minAcu,
            minAcu === 0 && activeHours > 0 ? 0.5 : minAcu + traffic.requests / 5_000_000,
          ),
        );
      const burstAcu = Math.max(0, activeAcu - minAcu);
      if (burstAcu > 0 && activeHours > 0) {
        add(
          `Active scaling (~${activeAcu.toFixed(1)} ACU, ${profile.activeHoursPerDay}h/day)`,
          "usage",
          burstAcu * (1 + replicas) * activeHours,
          "ACU-hr",
          acuRate,
        );
      }
      const storageGb = Math.max(1, traffic.storageGb);
      add("Aurora storage", "usage", storageGb, "GB-mo", r(rates, "aws.aurora.storageGbMo"));
      if (traffic.requests > 0) {
        add(
          "I/O requests",
          "usage",
          (traffic.requests * 2) / 1_000_000,
          "1M I/O",
          r(rates, "aws.aurora.ioPerMillion"),
        );
      }
      if (p.proxy) {
        add(
          "RDS Proxy (2 vCPU min)",
          "fixed",
          2 * HOURS_PER_MONTH,
          "vCPU-hr",
          r(rates, "aws.rds.proxyVcpuHr"),
        );
      }
      assumptions.push(
        minAcu === 0
          ? `Aurora Serverless v2 (0–${maxAcu} ACU, scales to zero when idle · ${profile.activeHoursPerDay}h/day active)`
          : `Aurora Serverless v2 (${minAcu}–${maxAcu} ACU, always-on floor ~$${(minAcu * (1 + replicas) * HOURS_PER_MONTH * acuRate).toFixed(0)}/mo · ${profile.activeHoursPerDay}h/day active)`,
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Redis": {
      const instance = typeof p.instance === "string" ? p.instance : "t4g.micro";
      const nodes =
        isObj(p.cluster) && typeof p.cluster.nodes === "number"
          ? Math.max(1, p.cluster.nodes)
          : typeof p.nodes === "number"
            ? Math.max(1, p.nodes)
            : 1;
      const hourly = r(rates, `aws.redis.${instance}.hr`, r(rates, "aws.redis.t4g.micro.hr"));
      add(`Cache nodes (${nodes}× ${instance})`, "fixed", nodes * HOURS_PER_MONTH, "hours", hourly);
      assumptions.push(`${p.engine === "valkey" ? "Valkey" : "Redis"} ${instance} × ${nodes}`);
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.OpenSearch": {
      const instance = typeof p.instance === "string" ? p.instance : "t3.small";
      const storageGb = Math.max(parseSizeGb(p.storage, 10), traffic.storageGb);
      const hourly = r(
        rates,
        `aws.opensearch.${instance}.hr`,
        r(rates, "aws.opensearch.t3.small.hr"),
      );
      add(`Search node (${instance})`, "fixed", HOURS_PER_MONTH, "hours", hourly);
      add("EBS storage", "fixed", storageGb, "GB-mo", r(rates, "aws.opensearch.storageGbMo"));
      assumptions.push(`OpenSearch ${instance} · ${Math.round(storageGb)} GB`);
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Alb": {
      add("ALB baseline", "fixed", HOURS_PER_MONTH, "hours", r(rates, "aws.alb.hourly"));
      const lcu = Math.max(0, traffic.requests / 1_500_000);
      if (lcu > 0) {
        add(
          "ALB LCU capacity",
          "usage",
          lcu * HOURS_PER_MONTH,
          "LCU-hr",
          r(rates, "aws.alb.lcuHourly"),
        );
      }
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.ApiGatewayV2": {
      const billable = includeFreeTier
        ? Math.max(0, traffic.requests - 1_000_000)
        : traffic.requests;
      add(
        "HTTP API requests",
        "usage",
        billable / 1_000_000,
        "1M req",
        r(rates, "aws.apigw.httpPerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.ApiGatewayV1": {
      const billable = includeFreeTier
        ? Math.max(0, traffic.requests - 1_000_000)
        : traffic.requests;
      add(
        "REST API requests",
        "usage",
        billable / 1_000_000,
        "1M req",
        r(rates, "aws.apigw.restPerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.ApiGatewayWebSocket": {
      const msgs = traffic.requests * 4; // assume ~4 messages per session/request unit
      add(
        "WebSocket messages",
        "usage",
        msgs / 1_000_000,
        "1M msgs",
        r(rates, "aws.apigw.wsMsgPerMillion"),
      );
      add(
        "Connection minutes",
        "usage",
        (traffic.requests * 5) / 1_000_000,
        "1M conn-min",
        r(rates, "aws.apigw.wsConnMinPerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Router":
    case "aws.StaticSite":
    case "aws.Astro":
    case "aws.Nextjs": {
      const reqs = includeFreeTier ? Math.max(0, traffic.requests - 10_000_000) : traffic.requests;
      const egress = includeFreeTier ? Math.max(0, traffic.egressGb - 1_000) : traffic.egressGb;
      add(
        "CloudFront requests",
        "usage",
        reqs / 1_000_000,
        "1M req",
        r(rates, "aws.cloudfront.reqPerMillion"),
      );
      add("CloudFront egress", "usage", egress, "GB", r(rates, "aws.cloudfront.egressPerGb"));
      if (node.kind === "aws.Nextjs" || node.kind === "aws.Astro") {
        // SSR server function estimate (~30% dynamic requests)
        const ssrReqs = traffic.requests * 0.3;
        add(
          "SSR compute (Lambda)",
          "usage",
          ssrReqs * (traffic.durationMs / 1000) * 1,
          "GB-sec",
          r(rates, "aws.lambda.gbSec.x86_64"),
        );
      }
      if (node.kind === "aws.Router" && p.waf) {
        add(
          "WAF WebACL + 3 rules",
          "fixed",
          1,
          "ACL/mo",
          r(rates, "aws.waf.webAclMonthly") + 3 * r(rates, "aws.waf.ruleMonthly"),
        );
        add(
          "WAF inspected requests",
          "usage",
          traffic.requests / 1_000_000,
          "1M req",
          r(rates, "aws.waf.reqPerMillion"),
        );
      }
      if (node.kind === "aws.Router" && p.protection === "oac-with-edge-signing") {
        add(
          "Lambda@Edge signing",
          "usage",
          traffic.requests / 1_000_000,
          "1M req",
          r(rates, "aws.lambdaEdge.reqPerMillion"),
        );
      }
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Dynamo": {
      const writes = traffic.requests * traffic.writeRatio;
      const reads = traffic.requests * (1 - traffic.writeRatio);
      const storage = includeFreeTier ? Math.max(0, traffic.storageGb - 25) : traffic.storageGb;
      add(
        "On-Demand reads",
        "usage",
        reads / 1_000_000,
        "1M RRU",
        r(rates, "aws.dynamo.readPerMillion"),
      );
      add(
        "On-Demand writes",
        "usage",
        writes / 1_000_000,
        "1M WRU",
        r(rates, "aws.dynamo.writePerMillion"),
      );
      add("Table storage", "usage", storage, "GB-mo", r(rates, "aws.dynamo.storageGbMo"));
      if (p.stream) {
        add(
          "DynamoDB Streams",
          "usage",
          writes / 1_000_000,
          "1M reads",
          r(rates, "aws.dynamo.streamReadPerMillion"),
        );
      }
      assumptions.push(`On-Demand · ${Math.round(traffic.writeRatio * 100)}% writes`);
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Bucket": {
      const storage = includeFreeTier ? Math.max(0, traffic.storageGb - 5) : traffic.storageGb;
      const puts = traffic.requests * traffic.writeRatio;
      const gets = traffic.requests * (1 - traffic.writeRatio);
      add("S3 Standard storage", "usage", storage, "GB-mo", r(rates, "aws.s3.storageGbMo"));
      add("PUT/POST requests", "usage", puts / 1_000, "1k req", r(rates, "aws.s3.putPer1k"));
      add("GET requests", "usage", gets / 1_000, "1k req", r(rates, "aws.s3.getPer1k"));
      if (traffic.egressGb > 0) {
        const egress = includeFreeTier ? Math.max(0, traffic.egressGb - 100) : traffic.egressGb;
        add("S3 internet egress", "usage", egress, "GB", r(rates, "aws.s3.egressPerGb"));
      }
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Queue": {
      const billable = includeFreeTier
        ? Math.max(0, traffic.requests * 3 - 1_000_000)
        : traffic.requests * 3;
      add(
        "SQS requests (send+recv+del)",
        "usage",
        billable / 1_000_000,
        "1M req",
        r(rates, "aws.sqs.reqPerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.SnsTopic": {
      const billable = includeFreeTier
        ? Math.max(0, traffic.requests - 1_000_000)
        : traffic.requests;
      add(
        "SNS publishes",
        "usage",
        billable / 1_000_000,
        "1M pub",
        r(rates, "aws.sns.pubPerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Bus": {
      add(
        "EventBridge events",
        "usage",
        traffic.requests / 1_000_000,
        "1M events",
        r(rates, "aws.eventbridge.eventPerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.KinesisStream": {
      const shards = Math.max(1, Math.ceil(traffic.requests / 10_000_000));
      add(
        `Kinesis shards (${shards})`,
        "fixed",
        shards * HOURS_PER_MONTH,
        "shard-hr",
        r(rates, "aws.kinesis.shardHr"),
      );
      add(
        "PUT payload units",
        "usage",
        traffic.requests / 1_000_000,
        "1M units",
        r(rates, "aws.kinesis.putPerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.Auth": {
      // OpenAuth runs on Lambda + DynamoDB: ~5% of requests are auth/token exchanges.
      const authReqs = Math.max(0, traffic.requests * 0.05);
      add(
        "OpenAuth issuer (Lambda)",
        "usage",
        authReqs * 0.1 * 0.5,
        "GB-sec",
        r(rates, "aws.lambda.gbSec.x86_64"),
      );
      add(
        "Token store (DynamoDB)",
        "usage",
        authReqs / 1_000_000,
        "1M ops",
        r(rates, "aws.dynamo.writePerMillion"),
      );
      assumptions.push("Serverless OpenAuth (~5% of requests)");
      return makeNodeCost(node, items, assumptions);
    }

    case "aws.CronV2":
    case "aws.Cron":
    case "aws.Cluster":
    case "cloudflare.Cron": {
      assumptions.push("Control-plane / scheduler resource ($0 idle)");
      return makeNodeCost(node, [], assumptions);
    }

    // --- Cloudflare ---
    case "cloudflare.Worker":
    case "cloudflare.Astro":
    case "cloudflare.StaticSite":
    case "cloudflare.StaticSiteV2": {
      const isStaticOnly =
        node.kind === "cloudflare.StaticSite" || node.kind === "cloudflare.StaticSiteV2";
      if (
        !isStaticOnly &&
        !cfWorkersPaidAssigned.used &&
        (traffic.requests > 0 || !includeFreeTier)
      ) {
        cfWorkersPaidAssigned.used = true;
        add(
          "Workers Paid plan (account)",
          "fixed",
          1,
          "plan/mo",
          r(rates, "cf.workers.baseMonthly"),
        );
      }
      if (!isStaticOnly) {
        const extraReqs = Math.max(0, traffic.requests - r(rates, "cf.workers.includedReq"));
        const cpuMs = traffic.requests * Math.min(traffic.durationMs, 10); // Workers bill CPU time, not wall wait
        const extraCpu = Math.max(0, cpuMs - r(rates, "cf.workers.includedCpuMs"));
        add(
          "Additional requests",
          "usage",
          extraReqs / 1_000_000,
          "1M req",
          r(rates, "cf.workers.reqPerMillion"),
        );
        add(
          "Additional CPU time (~10ms CPU/req)",
          "usage",
          extraCpu / 1_000_000,
          "1M CPU-ms",
          r(rates, "cf.workers.cpuMsPerMillion"),
        );
      } else {
        assumptions.push("Static assets on Cloudflare edge ($0 egress)");
      }
      return makeNodeCost(node, items, assumptions);
    }

    case "cloudflare.Bucket": {
      const storage = Math.max(0, traffic.storageGb - r(rates, "cf.r2.includedStorageGb"));
      const classA = Math.max(
        0,
        traffic.requests * traffic.writeRatio - r(rates, "cf.r2.includedClassA"),
      );
      const classB = Math.max(
        0,
        traffic.requests * (1 - traffic.writeRatio) - r(rates, "cf.r2.includedClassB"),
      );
      add("R2 Storage", "usage", storage, "GB-mo", r(rates, "cf.r2.storageGbMo"));
      add(
        "Class A ops (writes)",
        "usage",
        classA / 1_000_000,
        "1M ops",
        r(rates, "cf.r2.classAPerMillion"),
      );
      add(
        "Class B ops (reads)",
        "usage",
        classB / 1_000_000,
        "1M ops",
        r(rates, "cf.r2.classBPerMillion"),
      );
      assumptions.push("Zero egress fees ($0/GB)");
      return makeNodeCost(node, items, assumptions);
    }

    case "cloudflare.D1": {
      const storage = Math.max(0, traffic.storageGb - r(rates, "cf.d1.includedStorageGb"));
      const reads = Math.max(0, traffic.requests * 10 - r(rates, "cf.d1.includedReads"));
      const writes = Math.max(
        0,
        traffic.requests * traffic.writeRatio - r(rates, "cf.d1.includedWrites"),
      );
      add("D1 Storage", "usage", storage, "GB-mo", r(rates, "cf.d1.storageGbMo"));
      add("Rows read", "usage", reads / 1_000_000_000, "1B rows", r(rates, "cf.d1.readPerBillion"));
      add(
        "Rows written",
        "usage",
        writes / 1_000_000,
        "1M rows",
        r(rates, "cf.d1.writePerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "cloudflare.Kv": {
      const storage = Math.max(0, traffic.storageGb - r(rates, "cf.kv.includedStorageGb"));
      const reads = Math.max(
        0,
        traffic.requests * (1 - traffic.writeRatio) - r(rates, "cf.kv.includedReads"),
      );
      const writes = Math.max(
        0,
        traffic.requests * traffic.writeRatio - r(rates, "cf.kv.includedWrites"),
      );
      add("KV Storage", "usage", storage, "GB-mo", r(rates, "cf.kv.storageGbMo"));
      add("KV Reads", "usage", reads / 1_000_000, "1M reads", r(rates, "cf.kv.readPerMillion"));
      add("KV Writes", "usage", writes / 1_000_000, "1M writes", r(rates, "cf.kv.writePerMillion"));
      return makeNodeCost(node, items, assumptions);
    }

    case "cloudflare.Queue": {
      const ops = Math.max(0, traffic.requests * 3 - r(rates, "cf.queues.includedOps"));
      add(
        "Queue operations",
        "usage",
        ops / 1_000_000,
        "1M ops",
        r(rates, "cf.queues.opPerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "cloudflare.DurableObject": {
      const reqs = Math.max(0, traffic.requests - r(rates, "cf.do.includedReq"));
      const gbSec = Math.max(0, traffic.requests * 0.1 * 0.128 - r(rates, "cf.do.includedGbSec"));
      add("DO Requests", "usage", reqs / 1_000_000, "1M req", r(rates, "cf.do.reqPerMillion"));
      add(
        "DO Duration",
        "usage",
        gbSec / 1_000_000,
        "1M GB-sec",
        r(rates, "cf.do.gbSecPerMillion"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    case "cloudflare.Ai": {
      const neurons = (traffic.requests * 50) / 1_000;
      add(
        "Workers AI neurons (~50/req)",
        "usage",
        neurons,
        "1k neurons",
        r(rates, "cf.ai.neuronPer1k"),
      );
      return makeNodeCost(node, items, assumptions);
    }

    default: {
      return makeNodeCost(
        node,
        [],
        assumptions,
        "unestimated",
        `No automated cost model yet for ${node.kind}.`,
      );
    }
  }
}

export type EstimateOptions = {
  rates?: RateBundle;
  preset?: ScalePreset;
  profile?: UsageProfile;
  includeFreeTier?: boolean;
};

/** Deterministic monthly cost estimate for a stack at one usage profile. */
export function estimateStack(graph: Graph, opts: EstimateOptions = {}): StackEstimate {
  const region = graph.app.region || "eu-west-1";
  const rates = opts.rates ?? defaultRateBundle(region);
  const resolved = opts.profile
    ? { preset: opts.preset ?? ("custom" as ScalePreset), profile: opts.profile }
    : resolveProfile(graph.finops, opts.preset);
  const includeFreeTier = opts.includeFreeTier ?? graph.finops?.includeFreeTier ?? false;
  const trafficMap = propagateTraffic(graph, resolved.profile, graph.finops?.overrides ?? {});
  const cfWorkersPaidAssigned = { used: false };

  const nodes = graph.nodes.map((n) =>
    priceNode(
      n,
      trafficMap.get(n.id)!,
      resolved.profile,
      rates,
      includeFreeTier,
      cfWorkersPaidAssigned,
    ),
  );

  const fixedMonthlyUsd = round2(nodes.reduce((s, n) => s + n.fixedMonthlyUsd, 0));
  const usageMonthlyUsd: CostBand = {
    low: round2(nodes.reduce((s, n) => s + n.usageMonthlyUsd.low, 0)),
    expected: round2(nodes.reduce((s, n) => s + n.usageMonthlyUsd.expected, 0)),
    high: round2(nodes.reduce((s, n) => s + n.usageMonthlyUsd.high, 0)),
  };
  const totalMonthlyUsd: CostBand = {
    low: round2(fixedMonthlyUsd + usageMonthlyUsd.low),
    expected: round2(fixedMonthlyUsd + usageMonthlyUsd.expected),
    high: round2(fixedMonthlyUsd + usageMonthlyUsd.high),
  };

  return {
    region,
    preset: resolved.preset,
    profile: resolved.profile,
    includeFreeTier,
    fixedMonthlyUsd,
    usageMonthlyUsd,
    totalMonthlyUsd,
    nodes,
    coverage: {
      estimated: nodes.filter((n) => n.status === "estimated").length,
      partial: nodes.filter((n) => n.status === "partial").length,
      unestimated: nodes.filter((n) => n.status === "unestimated").length,
      total: nodes.length,
    },
    rateInfo: {
      awsSource: rates.awsSource,
      awsFetchedAt: rates.awsFetchedAt,
      cloudflareSource: rates.cloudflareSource,
      cloudflareVerifiedAt: rates.cloudflareVerifiedAt,
    },
  };
}

/** Evaluates a stack across all 5 built-in scale tiers plus the active profile. */
export function estimateScaleMatrix(
  graph: Graph,
  opts: Omit<EstimateOptions, "profile"> = {},
): ScaleMatrix {
  const region = graph.app.region || "eu-west-1";
  const rates = opts.rates ?? defaultRateBundle(region);
  const includeFreeTier = opts.includeFreeTier ?? graph.finops?.includeFreeTier ?? false;
  const tiers = {} as Record<BuiltinScale, StackEstimate>;
  for (const scale of BUILTIN_SCALES) {
    tiers[scale] = estimateStack(graph, { rates, preset: scale, includeFreeTier });
  }
  const activePreset = opts.preset ?? graph.finops?.preset ?? "startup";
  const active =
    activePreset === "custom"
      ? estimateStack(graph, { rates, preset: "custom", includeFreeTier })
      : tiers[activePreset];
  return { region, includeFreeTier, tiers, active };
}

/** Estimates what a 24-hour cloud preview stage will cost while idle. */
export function estimatePreview24h(graph: Graph, rates?: RateBundle): Preview24hEstimate {
  const idle = estimateStack(graph, { rates, preset: "idle", includeFreeTier: false });
  const alwaysOnNodes = idle.nodes
    .filter((n) => n.fixedMonthlyUsd > 0)
    .map((n) => {
      const hourlyUsd = n.fixedMonthlyUsd / HOURS_PER_MONTH;
      return {
        name: n.name,
        kind: n.kind,
        hourlyUsd: round2(hourlyUsd * 100) / 100,
        dailyUsd: round2(hourlyUsd * 24),
      };
    });
  return {
    region: idle.region,
    estimated24hUsd: round2((idle.fixedMonthlyUsd / HOURS_PER_MONTH) * 24),
    idleMonthlyUsd: idle.fixedMonthlyUsd,
    alwaysOnNodes,
  };
}

/** Compares cost before vs after a proposed graph change at the active scale. */
export function costDelta(
  before: Graph,
  after: Graph,
  opts: Omit<EstimateOptions, "profile"> = {},
): CostDelta {
  const b = estimateStack(before, opts);
  const a = estimateStack(after, { ...opts, preset: b.preset, includeFreeTier: b.includeFreeTier });
  const bIdle = estimateStack(before, { ...opts, preset: "idle", includeFreeTier: false });
  const aIdle = estimateStack(after, { ...opts, preset: "idle", includeFreeTier: false });
  const diffExpected = round2(a.totalMonthlyUsd.expected - b.totalMonthlyUsd.expected);
  const diffPercent =
    b.totalMonthlyUsd.expected > 0
      ? Math.round((diffExpected / b.totalMonthlyUsd.expected) * 100)
      : null;
  return {
    preset: b.preset,
    before: b.totalMonthlyUsd,
    after: a.totalMonthlyUsd,
    diffExpected,
    diffPercent,
    idleBefore: bIdle.fixedMonthlyUsd,
    idleAfter: aIdle.fixedMonthlyUsd,
    idleDiff: round2(aIdle.fixedMonthlyUsd - bIdle.fixedMonthlyUsd),
  };
}
