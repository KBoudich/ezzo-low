import type { ScalePreset, UsageProfile } from "@ezzo-low/graph";

export type RateSource = "live-api" | "bundled-snapshot" | "published-manifest";

export type RateCard = {
  provider: "aws" | "cloudflare";
  service: string;
  region: string;
  currency: "USD";
  fetchedAt: string;
  source: RateSource;
  sourceUrl: string;
  rates: Record<string, number>;
};

export type RateBundle = {
  region: string;
  currency: "USD";
  awsSource: RateSource;
  awsFetchedAt: string;
  cloudflareSource: RateSource;
  cloudflareVerifiedAt: string;
  /** Flattened SKU rates for O(1) lookup, e.g. "aws.lambda.gbSec.x86_64". */
  rates: Record<string, number>;
  cards: RateCard[];
};

export type CostBand = {
  low: number;
  expected: number;
  high: number;
};

export type LineItem = {
  label: string;
  kind: "fixed" | "usage";
  quantity: number;
  unit: string;
  unitPrice: number;
  monthlyUsd: number;
};

export type NodeCost = {
  nodeId: string;
  name: string;
  kind: string;
  cloud: "aws" | "cloudflare" | "other";
  status: "estimated" | "partial" | "unestimated";
  reason?: string;
  fixedMonthlyUsd: number;
  usageMonthlyUsd: CostBand;
  totalMonthlyUsd: CostBand;
  items: LineItem[];
  assumptions: string[];
};

export type StackEstimate = {
  region: string;
  preset: ScalePreset;
  profile: UsageProfile;
  includeFreeTier: boolean;
  fixedMonthlyUsd: number;
  usageMonthlyUsd: CostBand;
  totalMonthlyUsd: CostBand;
  nodes: NodeCost[];
  coverage: {
    estimated: number;
    partial: number;
    unestimated: number;
    total: number;
  };
  rateInfo: {
    awsSource: RateSource;
    awsFetchedAt: string;
    cloudflareSource: RateSource;
    cloudflareVerifiedAt: string;
  };
};

export type BuiltinScale = Exclude<ScalePreset, "custom">;

export type ScaleMatrix = {
  region: string;
  includeFreeTier: boolean;
  tiers: Record<BuiltinScale, StackEstimate>;
  active: StackEstimate;
};

export type CostDelta = {
  preset: ScalePreset;
  before: CostBand;
  after: CostBand;
  diffExpected: number;
  diffPercent: number | null;
  idleBefore: number;
  idleAfter: number;
  idleDiff: number;
};

export type FinOpsFindingSeverity = "savings" | "crossover" | "guard" | "budget";

export type FinOpsFindingCode =
  | "arm64-graviton"
  | "vpc-nat-managed"
  | "aurora-always-on-floor"
  | "aurora-proxy-fixed-cost"
  | "db-idle-at-low-scale"
  | "redis-idle-at-low-scale"
  | "opensearch-idle-at-low-scale"
  | "service-idle-at-low-scale"
  | "lambda-to-fargate-crossover"
  | "egress-to-r2-crossover"
  | "fargate-spot-candidate"
  | "missing-concurrency-cap"
  | "oversized-lambda-memory"
  | "budget-exceeded";

export type FinOpsFinding = {
  code: FinOpsFindingCode;
  /** Node id, or "stack" for stack-wide findings. */
  target: string;
  name: string;
  severity: FinOpsFindingSeverity;
  message: string;
  estimatedSavingsMonthlyUsd?: number;
  fixLabel?: string;
  /** True when `fixFinopsFinding` can mutate the graph directly into a safe proposal. */
  autoFixable: boolean;
  /** Prompt suggestion when the adaptation requires architectural rewiring via the AI assistant. */
  assistantPrompt?: string;
};

export type Preview24hEstimate = {
  region: string;
  estimated24hUsd: number;
  idleMonthlyUsd: number;
  alwaysOnNodes: { name: string; kind: string; hourlyUsd: number; dailyUsd: number }[];
};
