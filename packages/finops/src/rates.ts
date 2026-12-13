import type { RateBundle, RateCard } from "./types";

/**
 * Dated baseline rate snapshot used ONLY when live AWS Price List cards have not yet been fetched
 * (offline mode or unit tests). In normal local operation, `packages/server` fetches live regional
 * rates from the public AWS Price List Bulk API and merges them via `mergeRateCards`.
 */
export const SNAPSHOT_DATE = "2026-12-13";
export const AWS_PRICING_DOCS =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/index.json";
export const CLOUDFLARE_PRICING_DOCS =
  "https://developers.cloudflare.com/workers/platform/pricing/";

/** Approximate regional multiplier vs us-east-1 used only for offline snapshot fallback. */
const REGION_FACTOR: Readonly<Record<string, number>> = {
  "us-east-1": 1.0,
  "us-east-2": 1.0,
  "us-west-1": 1.12,
  "us-west-2": 1.0,
  "eu-west-1": 1.08,
  "eu-west-2": 1.1,
  "eu-west-3": 1.1,
  "eu-central-1": 1.12,
  "eu-north-1": 1.05,
  "ap-southeast-1": 1.12,
  "ap-southeast-2": 1.15,
  "ap-northeast-1": 1.15,
  "ap-south-1": 1.02,
  "ca-central-1": 1.06,
  "sa-east-1": 1.28,
};

/** Baseline us-east-1 AWS SKU rates (USD). Live API cards override these per service. */
const AWS_BASE_RATES: Readonly<Record<string, number>> = {
  // Lambda
  "aws.lambda.reqPerMillion": 0.2,
  "aws.lambda.gbSec.x86_64": 0.0000166667,
  "aws.lambda.gbSec.arm64": 0.0000133334,
  "aws.lambda.ephemeralGbSec": 0.0000000309,
  "aws.lambda.provisionedGbHr": 0.015,
  // ECS Fargate
  "aws.fargate.vcpuHr.x86_64": 0.04048,
  "aws.fargate.gbHr.x86_64": 0.004445,
  "aws.fargate.vcpuHr.arm64": 0.03238,
  "aws.fargate.gbHr.arm64": 0.00356,
  "aws.fargate.spotDiscount": 0.3, // Spot ~30% of on-demand (70% discount)
  "aws.fargate.ephemeralGbHr": 0.000111,
  // VPC / Networking
  "aws.vpc.natHourly": 0.045,
  "aws.vpc.natPerGb": 0.045,
  "aws.ec2.t4g.nano.hr": 0.0042,
  // ALB
  "aws.alb.hourly": 0.0225,
  "aws.alb.lcuHourly": 0.008,
  // API Gateway
  "aws.apigw.httpPerMillion": 1.0,
  "aws.apigw.restPerMillion": 3.5,
  "aws.apigw.wsMsgPerMillion": 1.0,
  "aws.apigw.wsConnMinPerMillion": 0.25,
  // CloudFront / Router / WAF
  "aws.cloudfront.reqPerMillion": 1.0,
  "aws.cloudfront.egressPerGb": 0.085,
  "aws.waf.webAclMonthly": 5.0,
  "aws.waf.ruleMonthly": 1.0,
  "aws.waf.reqPerMillion": 0.6,
  "aws.lambdaEdge.reqPerMillion": 0.6,
  // DynamoDB (On-Demand)
  "aws.dynamo.readPerMillion": 0.125,
  "aws.dynamo.writePerMillion": 0.625,
  "aws.dynamo.storageGbMo": 0.25,
  "aws.dynamo.streamReadPerMillion": 0.02,
  // S3
  "aws.s3.storageGbMo": 0.023,
  "aws.s3.putPer1k": 0.005,
  "aws.s3.getPer1k": 0.0004,
  "aws.s3.egressPerGb": 0.09,
  // RDS Postgres / MySQL (hourly on-demand, single-AZ)
  "aws.rds.t4g.micro.hr": 0.016,
  "aws.rds.t4g.small.hr": 0.032,
  "aws.rds.t4g.medium.hr": 0.065,
  "aws.rds.t4g.large.hr": 0.129,
  "aws.rds.m7g.large.hr": 0.165,
  "aws.rds.m7g.xlarge.hr": 0.33,
  "aws.rds.r7g.large.hr": 0.228,
  "aws.rds.r7g.xlarge.hr": 0.456,
  "aws.rds.storageGbMo": 0.115,
  "aws.rds.proxyVcpuHr": 0.015,
  // Aurora Serverless v2
  "aws.aurora.acuHr": 0.12,
  "aws.aurora.storageGbMo": 0.1,
  "aws.aurora.ioPerMillion": 0.2,
  // ElastiCache Redis / Valkey (hourly)
  "aws.redis.t4g.micro.hr": 0.016,
  "aws.redis.t4g.small.hr": 0.032,
  "aws.redis.t4g.medium.hr": 0.065,
  "aws.redis.r7g.large.hr": 0.214,
  "aws.redis.r7g.xlarge.hr": 0.428,
  // OpenSearch
  "aws.opensearch.t3.small.hr": 0.036,
  "aws.opensearch.t3.medium.hr": 0.073,
  "aws.opensearch.m6g.large.hr": 0.128,
  "aws.opensearch.r6g.large.hr": 0.167,
  "aws.opensearch.storageGbMo": 0.135,
  // Messaging & Streams
  "aws.sqs.reqPerMillion": 0.4,
  "aws.sns.pubPerMillion": 0.5,
  "aws.eventbridge.eventPerMillion": 1.0,
  "aws.kinesis.shardHr": 0.015,
  "aws.kinesis.putPerMillion": 0.014,
  // CloudWatch Logs
  "aws.logs.ingestGb": 0.5,
  "aws.logs.storageGbMo": 0.03,
};

/** Published Cloudflare Workers / R2 / D1 / KV / Queues / DO rates (USD). */
export const CLOUDFLARE_RATES: Readonly<Record<string, number>> = {
  "cf.workers.baseMonthly": 5.0,
  "cf.workers.includedReq": 10_000_000,
  "cf.workers.reqPerMillion": 0.3,
  "cf.workers.includedCpuMs": 30_000_000,
  "cf.workers.cpuMsPerMillion": 0.02,
  "cf.r2.includedStorageGb": 10,
  "cf.r2.storageGbMo": 0.015,
  "cf.r2.includedClassA": 1_000_000,
  "cf.r2.classAPerMillion": 4.5,
  "cf.r2.includedClassB": 10_000_000,
  "cf.r2.classBPerMillion": 0.36,
  "cf.r2.egressPerGb": 0.0,
  "cf.d1.includedStorageGb": 5,
  "cf.d1.storageGbMo": 0.75,
  "cf.d1.includedReads": 25_000_000_000,
  "cf.d1.readPerBillion": 0.001,
  "cf.d1.includedWrites": 50_000_000,
  "cf.d1.writePerMillion": 1.0,
  "cf.kv.includedStorageGb": 1,
  "cf.kv.storageGbMo": 0.5,
  "cf.kv.includedReads": 10_000_000,
  "cf.kv.readPerMillion": 0.5,
  "cf.kv.includedWrites": 1_000_000,
  "cf.kv.writePerMillion": 5.0,
  "cf.queues.includedOps": 1_000_000,
  "cf.queues.opPerMillion": 0.4,
  "cf.do.includedReq": 1_000_000,
  "cf.do.reqPerMillion": 0.15,
  "cf.do.includedGbSec": 400_000,
  "cf.do.gbSecPerMillion": 12.5,
  "cf.ai.neuronPer1k": 0.011,
};

/** Returns a complete offline-capable rate bundle for `region`, optionally merged with live cards. */
export function defaultRateBundle(region = "eu-west-1"): RateBundle {
  const factor = REGION_FACTOR[region] ?? 1.08;
  const scaledAws: Record<string, number> = {};
  for (const [k, v] of Object.entries(AWS_BASE_RATES)) {
    // Ratios/discounts and global CloudFront/WAF fees stay unscaled; regional SKUs scale by factor.
    const isUnscaled =
      k.endsWith("Discount") || k.startsWith("aws.cloudfront.") || k.startsWith("aws.waf.");
    scaledAws[k] = isUnscaled ? v : Number((v * factor).toPrecision(6));
  }
  const awsCard: RateCard = {
    provider: "aws",
    service: "snapshot",
    region,
    currency: "USD",
    fetchedAt: SNAPSHOT_DATE,
    source: "bundled-snapshot",
    sourceUrl: AWS_PRICING_DOCS,
    rates: scaledAws,
  };
  const cfCard: RateCard = {
    provider: "cloudflare",
    service: "platform",
    region: "global",
    currency: "USD",
    fetchedAt: SNAPSHOT_DATE,
    source: "published-manifest",
    sourceUrl: CLOUDFLARE_PRICING_DOCS,
    rates: { ...CLOUDFLARE_RATES },
  };
  return {
    region,
    currency: "USD",
    awsSource: "bundled-snapshot",
    awsFetchedAt: SNAPSHOT_DATE,
    cloudflareSource: "published-manifest",
    cloudflareVerifiedAt: SNAPSHOT_DATE,
    rates: { ...scaledAws, ...CLOUDFLARE_RATES },
    cards: [awsCard, cfCard],
  };
}

/** Merges live-fetched regional `RateCard`s over the baseline bundle. */
export function mergeRateCards(base: RateBundle, cards: readonly RateCard[]): RateBundle {
  if (cards.length === 0) return base;
  const rates = { ...base.rates };
  let awsSource = base.awsSource;
  let awsFetchedAt = base.awsFetchedAt;
  let cfSource = base.cloudflareSource;
  let cfVerifiedAt = base.cloudflareVerifiedAt;
  for (const card of cards) {
    Object.assign(rates, card.rates);
    if (card.provider === "aws" && card.source === "live-api") {
      awsSource = "live-api";
      if (card.fetchedAt > awsFetchedAt || base.awsSource !== "live-api") {
        awsFetchedAt = card.fetchedAt;
      }
    }
    if (card.provider === "cloudflare") {
      cfSource = card.source;
      cfVerifiedAt = card.fetchedAt;
    }
  }
  return {
    ...base,
    awsSource,
    awsFetchedAt,
    cloudflareSource: cfSource,
    cloudflareVerifiedAt: cfVerifiedAt,
    rates,
    cards: [...base.cards, ...cards],
  };
}
