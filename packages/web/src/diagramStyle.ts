import { isPulumiKind, pulumiCtorOf } from "@ezzo-low/catalog";

/**
 * How a component and a connection are drawn: a category (which colours and which icon), and a line style per kind of
 * connection. Pure, so it can be tested without a browser; the icons themselves are in Glyph.tsx.
 */

export type Category =
  | "compute"
  | "storage"
  | "database"
  | "network"
  | "api"
  | "messaging"
  | "security"
  | "web"
  | "other"
  | "custom";

/** What the category is called in the legend and in a screen reader's label. */
export const CATEGORY_LABEL: Record<Category, string> = {
  compute: "Compute",
  storage: "Storage",
  database: "Database",
  network: "Network",
  api: "API",
  messaging: "Messaging",
  security: "Security",
  web: "Website",
  other: "Other",
  custom: "Custom code",
};

/** SST components by name (the part after `aws.` or `cloudflare.`). */
const BY_NAME: Record<string, Category> = {
  Function: "compute",
  Service: "compute",
  Task: "compute",
  Cluster: "compute",
  Workflow: "compute",
  StepFunctions: "compute",
  Worker: "compute",
  DurableObject: "compute",
  Ai: "compute",
  Cron: "compute",
  CronV2: "compute",
  Bucket: "storage",
  Efs: "storage",
  Dynamo: "database",
  Aurora: "database",
  Mysql: "database",
  Postgres: "database",
  Redis: "database",
  Dsql: "database",
  OpenSearch: "database",
  Vector: "database",
  D1: "database",
  Hyperdrive: "database",
  Kv: "database",
  Vpc: "network",
  Alb: "network",
  Router: "network",
  Cdn: "network",
  DnsValidatedCertificate: "network",
  ApiGatewayV1: "api",
  ApiGatewayV2: "api",
  ApiGatewayWebSocket: "api",
  AppSync: "api",
  Queue: "messaging",
  SnsTopic: "messaging",
  Bus: "messaging",
  KinesisStream: "messaging",
  Realtime: "messaging",
  Email: "messaging",
  Auth: "security",
  CognitoUserPool: "security",
  CognitoIdentityPool: "security",
  RateLimit: "security",
  OpenControl: "security",
  Analog: "web",
  Astro: "web",
  Nextjs: "web",
  Nuxt: "web",
  React: "web",
  ReactRouter: "web",
  Remix: "web",
  SolidStart: "web",
  StaticSite: "web",
  StaticSiteV2: "web",
  SvelteKit: "web",
  TanStackStart: "web",
};

/** The first match wins: a provider module (`aws.dynamodb`) says what a Pulumi resource is for. */
const PULUMI_MODULES: [RegExp, Category][] = [
  [/^aws\.(s3|s3control|s3tables|efs|fsx|backup|glacier|ebs)\b/, "storage"],
  [
    /^aws\.(dynamodb|rds|elasticache|memorydb|redshift|docdb|neptune|opensearch|timestream|dsql|keyspaces)\b/,
    "database",
  ],
  [
    /^aws\.(sqs|sns|kinesis|cloudwatch\.EventRule|cloudwatch\.EventBus|scheduler|mq|msk|ses|sesv2|pipes)\b/,
    "messaging",
  ],
  [/^aws\.(lambda|ecs|eks|batch|sfn|apprunner|lightsail|ecr)\b/, "compute"],
  [/^aws\.(apigateway|apigatewayv2|appsync)\b/, "api"],
  [
    /^aws\.(iam|kms|cognito|secretsmanager|ssm|wafv2|waf|acm|guardduty|inspector2|securityhub)\b/,
    "security",
  ],
  [
    /^aws\.(ec2|vpc|lb|alb|elb|cloudfront|route53|apigateway|networkfirewall|directconnect|globalaccelerator)\b/,
    "network",
  ],
  [/^cloudflare\./, "network"],
];

/** What a component is, for its colour and icon. Custom code is its own thing; an unknown kind is "other". */
export function categoryOf(kind: string, managed = true): Category {
  if (!managed || kind === "custom") return "custom";
  if (isPulumiKind(kind)) {
    const ctor = pulumiCtorOf(kind) ?? "";
    return PULUMI_MODULES.find(([re]) => re.test(ctor))?.[1] ?? "other";
  }
  const name = kind.split(".")[1] ?? "";
  return BY_NAME[name] ?? "other";
}

/** The names of the icon drawings in Glyph.tsx. */
export type GlyphName =
  | "function"
  | "clock"
  | "chip"
  | "bucket"
  | "table"
  | "database"
  | "queue"
  | "network"
  | "api"
  | "shield"
  | "globe"
  | "code"
  | "box";

const CATEGORY_GLYPH: Record<Category, GlyphName> = {
  compute: "chip",
  storage: "bucket",
  database: "database",
  network: "network",
  api: "api",
  messaging: "queue",
  security: "shield",
  web: "globe",
  other: "box",
  custom: "code",
};

/** A few components are better known by a drawing of their own than by their category's. */
const GLYPH_BY_NAME: Record<string, GlyphName> = {
  Function: "function",
  Cron: "clock",
  CronV2: "clock",
  Dynamo: "table",
  D1: "table",
};

export function glyphOf(kind: string, managed = true): GlyphName {
  const category = categoryOf(kind, managed);
  if (category === "custom" || isPulumiKind(kind)) return CATEGORY_GLYPH[category];
  return GLYPH_BY_NAME[kind.split(".")[1] ?? ""] ?? CATEGORY_GLYPH[category];
}

/** How a connection is drawn, by its kind. The words on it stay as they are. */
export type EdgeLook = {
  /** A class on the edge, styled in the stylesheet (line width, dashes). */
  className: string;
  /** What the line means, for a legend and for a screen reader. */
  meaning: string;
};

const EDGE_LOOKS: Record<string, EdgeLook> = {
  route: { className: "edge-route", meaning: "route: a request goes through" },
  link: { className: "edge-link", meaning: "link: the source may use the target" },
  subscribe: { className: "edge-subscribe", meaning: "subscribe: runs on each message" },
  schedule: { className: "edge-schedule", meaning: "schedule: runs on a timer" },
  url: { className: "edge-url", meaning: "url: knows the target's address" },
  ref: { className: "edge-ref", meaning: "ref: set as a property of the source" },
};

export function edgeLook(kind: string): EdgeLook {
  return EDGE_LOOKS[kind] ?? { className: "edge-other", meaning: kind };
}

/** For the legend: every kind drawn, in a stable order. */
export const EDGE_KINDS = Object.keys(EDGE_LOOKS);
