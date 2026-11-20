/**
 * A deploy role that can only do what this app needs, instead of AdministratorAccess.
 *
 * Based on SST's own IAM guide (https://sst.dev/docs/iam-credentials), which gives scoped statements for
 * what SST bootstraps (the state and asset buckets, the ECR repository, the SSM parameters) and leaves
 * "Deployments" as a placeholder to fill in for the app. We fill it in from the components in the stack:
 *
 * 1. SST's bootstrap statements, as documented.
 * 2. The AWS services the stack's components use, limited to this app and stage's names where AWS names
 *    allow it (`<app>-<stage>-...`), and to the stack's region where the service is regional.
 * 3. IAM, where privilege escalation happens: only roles named for this app and stage, and only when each
 *    carries a permissions boundary that caps it to the same services. Nothing the role creates can then do
 *    more than the app's own services, and the boundary cannot be changed or removed by the deploy role.
 *
 * Resource names are limited by the `<app>-<stage>-` prefix SST gives them. That is a convention, so the
 * first real deploy may find an action or a name it did not predict; the panel reports the exact denied
 * action. It is still far narrower than AdministratorAccess.
 */
import { namesThatLoseTheStage, StageLostInNamesError } from "./sst-naming";

export type PolicyStatement = {
  Sid: string;
  Effect: "Allow" | "Deny";
  Action: string[];
  Resource: string[];
  Condition?: Record<string, Record<string, string | string[]>>;
};
export type PolicyDocument = { Version: "2012-10-17"; Statement: PolicyStatement[] };

export type ScopedPolicyInput = {
  /** The 12-digit AWS account id. */
  account: string;
  region: string;
  /** The SST app name. */
  app: string;
  /** The stage the role may deploy to. Other stages are refused by the resource names. */
  stage: string;
  /** Component kinds in the stack, such as `aws.Function`. Kinds of other providers are ignored. */
  kinds: readonly string[];
  /**
   * The components' names and kinds. When given, a stack whose resource names SST would shorten until the stage is
   * gone is refused (see `sst-naming.ts`), because the policy finds a stage's resources by the stage in their names.
   */
  components?: readonly { name: string; kind: string }[];
  /** True when any component has a custom domain, which needs certificates and DNS. Off for a preview. */
  customDomain?: boolean;
  /**
   * True when the account already has SST's bootstrap in the stack's region. The role then does not get the
   * permissions that only the first deploy needs (creating the state and asset buckets and their policies).
   * Unknown means false: the first deploy is allowed to bootstrap.
   */
  bootstrapped?: boolean;
};

export type ScopedPolicies = {
  /** Services the stack uses, in the order of this table. */
  services: string[];
  deployPolicy: PolicyDocument;
  boundaryPolicy: PolicyDocument;
  boundaryName: string;
  boundaryArn: string;
};

/** A component kind this module has no permissions for. Choosing full access is the only way to deploy it for now. */
export class UnsupportedKindError extends Error {
  constructor(readonly kinds: string[]) {
    super(`No scoped permissions are defined for: ${kinds.join(", ")}`);
    this.name = "UnsupportedKindError";
  }
}

/**
 * `prefixes` are how SST names things for this stage. It usually names a resource `<app>-<stage>-<name>`, but it
 * shortens the app part, or drops it, when a name would be too long (a Lambda name is limited to 64 characters).
 * What it always keeps is the stage, so resources are matched by `*-<stage>-*` and `<stage>-*`.
 */
type Ctx = { region: string; account: string; stage: string; prefixes: string[] };
type Service = {
  /** IAM service prefix, e.g. `lambda`. */
  id: string;
  /** Global services (no region in their ARNs, or fixed to us-east-1) are not limited to the stack's region. */
  global?: boolean;
  /** Narrower than `<service>:*` when the service has actions that must not be granted whole. */
  actions?: string[];
  /** True when the resources can be limited to names containing the stage. */
  named: boolean;
  /** Where the deploy role may act. `*` where AWS ids are not names we choose. */
  resources: (c: Ctx) => string[];
  /** Extra read-only listing calls AWS only allows on `*`. */
  listing?: string[];
};

const SERVICES: Record<string, Service> = {
  lambda: {
    named: true,
    id: "lambda",
    resources: (c) =>
      c.prefixes.flatMap((p) => [
        `arn:aws:lambda:${c.region}:${c.account}:function:${p}*`,
        `arn:aws:lambda:${c.region}:${c.account}:event-source-mapping:*`,
        `arn:aws:lambda:${c.region}:${c.account}:layer:${p}*`,
      ]),
    listing: ["lambda:List*", "lambda:GetAccountSettings"],
  },
  dynamodb: {
    named: true,
    id: "dynamodb",
    resources: (c) =>
      c.prefixes.flatMap((p) => [
        `arn:aws:dynamodb:${c.region}:${c.account}:table/${p}*`,
        `arn:aws:dynamodb:${c.region}:${c.account}:table/${p}*/*`,
      ]),
    listing: ["dynamodb:ListTables", "dynamodb:DescribeLimits"],
  },
  s3: {
    named: true,
    id: "s3",
    global: true,
    resources: (c) => c.prefixes.flatMap((p) => [`arn:aws:s3:::${p}*`]),
    listing: ["s3:ListAllMyBuckets", "s3:GetBucketLocation"],
  },
  logs: {
    named: true,
    id: "logs",
    resources: (c) =>
      c.prefixes.flatMap((p) => [
        `arn:aws:logs:${c.region}:${c.account}:log-group:/aws/lambda/${p}*`,
        `arn:aws:logs:${c.region}:${c.account}:log-group:/aws/vendedlogs/*${p}*`,
        `arn:aws:logs:${c.region}:${c.account}:log-group:/aws/apigateway/*${p}*`,
        `arn:aws:logs:${c.region}:${c.account}:log-group:/aws/states/${p}*`,
        `arn:aws:logs:${c.region}:${c.account}:log-group:/sst/cluster/${p}*`,
      ]),
    listing: ["logs:DescribeLogGroups", "logs:DescribeResourcePolicies"],
  },
  apigateway: {
    named: false,
    id: "apigateway",
    resources: (c) => [`arn:aws:apigateway:${c.region}::/*`],
  },
  cloudfront: {
    named: false,
    id: "cloudfront",
    global: true,
    resources: () => ["*"],
  },
  "cloudfront-keyvaluestore": {
    named: false,
    id: "cloudfront-keyvaluestore",
    global: true,
    resources: () => ["*"],
  },
  sqs: {
    named: true,
    id: "sqs",
    resources: (c) => c.prefixes.flatMap((p) => [`arn:aws:sqs:${c.region}:${c.account}:${p}*`]),
    listing: ["sqs:ListQueues"],
  },
  sns: {
    named: true,
    id: "sns",
    resources: (c) => c.prefixes.flatMap((p) => [`arn:aws:sns:${c.region}:${c.account}:${p}*`]),
    listing: ["sns:ListTopics"],
  },
  events: {
    named: true,
    id: "events",
    resources: (c) =>
      c.prefixes.flatMap((p) => [
        `arn:aws:events:${c.region}:${c.account}:rule/${p}*`,
        `arn:aws:events:${c.region}:${c.account}:rule/*/${p}*`,
        `arn:aws:events:${c.region}:${c.account}:event-bus/${p}*`,
      ]),
    listing: ["events:List*", "events:DescribeEventBus"],
  },
  scheduler: {
    named: true,
    id: "scheduler",
    resources: (c) =>
      c.prefixes.flatMap((p) => [
        `arn:aws:scheduler:${c.region}:${c.account}:schedule/*/${p}*`,
        `arn:aws:scheduler:${c.region}:${c.account}:schedule-group/${p}*`,
      ]),
  },
  states: {
    named: true,
    id: "states",
    resources: (c) =>
      c.prefixes.flatMap((p) => [
        `arn:aws:states:${c.region}:${c.account}:stateMachine:${p}*`,
        `arn:aws:states:${c.region}:${c.account}:execution:${p}*:*`,
      ]),
  },
  kinesis: {
    named: true,
    id: "kinesis",
    resources: (c) =>
      c.prefixes.flatMap((p) => [`arn:aws:kinesis:${c.region}:${c.account}:stream/${p}*`]),
    listing: ["kinesis:ListStreams"],
  },
  "cognito-idp": {
    named: false,
    id: "cognito-idp",
    resources: (c) => [`arn:aws:cognito-idp:${c.region}:${c.account}:userpool/*`],
  },
  "cognito-identity": {
    named: false,
    id: "cognito-identity",
    resources: (c) => [`arn:aws:cognito-identity:${c.region}:${c.account}:identitypool/*`],
  },
  ses: {
    named: false,
    id: "ses",
    resources: () => ["*"],
  },
  appsync: {
    named: false,
    id: "appsync",
    resources: (c) => [`arn:aws:appsync:${c.region}:${c.account}:apis/*`],
  },
  acm: {
    named: false,
    id: "acm",
    global: true,
    resources: () => ["*"],
  },
  route53: {
    named: false,
    id: "route53",
    global: true,
    resources: () => ["*"],
  },
  ec2: {
    named: false,
    id: "ec2",
    resources: () => ["*"],
  },
  ecs: {
    named: false,
    id: "ecs",
    resources: () => ["*"],
  },
  elasticloadbalancing: {
    named: false,
    id: "elasticloadbalancing",
    resources: () => ["*"],
  },
  elasticfilesystem: {
    named: false,
    id: "elasticfilesystem",
    resources: () => ["*"],
  },
  rds: {
    named: false,
    id: "rds",
    resources: () => ["*"],
  },
  elasticache: {
    named: false,
    id: "elasticache",
    resources: () => ["*"],
  },
  es: { id: "es", named: false, resources: () => ["*"] },
  dsql: {
    named: false,
    id: "dsql",
    resources: () => ["*"],
  },
  iot: {
    named: false,
    id: "iot",
    resources: () => ["*"],
  },
  ecr: {
    id: "ecr",
    named: true,
    // Pushing and pulling SST's images. Not ecr:* : that includes SetRepositoryPolicy and DeleteRepository on a
    // repository every SST app in the account shares.
    actions: [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:CompleteLayerUpload",
      "ecr:DescribeImages",
      "ecr:GetDownloadUrlForLayer",
      "ecr:InitiateLayerUpload",
      "ecr:ListImages",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
    ],
    resources: (c) => [`arn:aws:ecr:${c.region}:${c.account}:repository/sst-asset*`],
    listing: ["ecr:GetAuthorizationToken"],
  },
};

// Certificates and DNS are only added when a component has a custom domain (see `customDomain`).
const SITE = ["cloudfront", "cloudfront-keyvaluestore", "s3", "lambda", "logs"];
const DATA_NET = ["ec2", "logs"];

/** The services each AWS component kind needs, beyond the ones every SST app needs. */
const KIND_SERVICES: Record<string, string[]> = {
  "aws.Function": ["lambda", "logs"],
  "aws.ApiGatewayV1": ["apigateway", "lambda", "logs"],
  "aws.ApiGatewayV2": ["apigateway", "lambda", "logs"],
  "aws.ApiGatewayWebSocket": ["apigateway", "lambda", "logs"],
  "aws.AppSync": ["appsync", "lambda", "dynamodb", "logs"],
  "aws.Dynamo": ["dynamodb", "lambda"],
  "aws.Bucket": ["s3", "lambda", "sqs", "sns"],
  "aws.Queue": ["sqs", "lambda"],
  "aws.SnsTopic": ["sns", "lambda", "sqs"],
  "aws.Bus": ["events", "lambda", "sqs", "sns"],
  "aws.Cron": ["events", "lambda"],
  "aws.CronV2": ["scheduler", "lambda"],
  "aws.StepFunctions": ["states", "lambda", "logs"],
  "aws.Workflow": ["states", "lambda", "logs"],
  "aws.KinesisStream": ["kinesis", "lambda"],
  "aws.Auth": ["lambda", "dynamodb", "cloudfront", "logs"],
  "aws.CognitoUserPool": ["cognito-idp", "lambda"],
  "aws.CognitoIdentityPool": ["cognito-identity", "cognito-idp"],
  "aws.Email": ["ses"],
  "aws.Realtime": ["iot", "lambda"],
  "aws.Cdn": ["cloudfront", "acm", "route53"],
  "aws.Router": ["cloudfront", "cloudfront-keyvaluestore", "s3", "lambda", "logs"],
  "aws.DnsValidatedCertificate": ["acm", "route53"],
  "aws.Analog": SITE,
  "aws.Astro": SITE,
  "aws.Nextjs": SITE,
  "aws.Nuxt": SITE,
  "aws.React": SITE,
  "aws.Remix": SITE,
  "aws.SolidStart": SITE,
  "aws.StaticSite": SITE,
  "aws.SvelteKit": SITE,
  "aws.TanStackStart": SITE,
  "aws.Vpc": ["ec2"],
  "aws.Cluster": ["ecs", "ec2", "logs"],
  "aws.Service": ["ecs", "ec2", "elasticloadbalancing", "logs", "ecr"],
  "aws.Task": ["ecs", "ec2", "logs", "ecr"],
  "aws.Alb": ["elasticloadbalancing", "ec2", "acm"],
  "aws.Efs": ["elasticfilesystem", "ec2"],
  "aws.Aurora": ["rds", ...DATA_NET],
  "aws.Postgres": ["rds", ...DATA_NET],
  "aws.Mysql": ["rds", ...DATA_NET],
  "aws.Redis": ["elasticache", ...DATA_NET],
  "aws.OpenSearch": ["es", ...DATA_NET],
  "aws.Dsql": ["dsql"],
  "aws.Vector": ["rds", "lambda", ...DATA_NET],
  "aws.OpenControl": ["lambda", "logs"],
};

/** Every AWS kind this module knows. The tests check it against the catalog so a new component cannot be forgotten. */
export const SUPPORTED_KINDS: readonly string[] = Object.keys(KIND_SERVICES);

/** Service-linked roles AWS creates the first time a service is used in an account. */
const LINKED_ROLE: Record<string, string> = {
  ecs: "ecs.amazonaws.com",
  elasticloadbalancing: "elasticloadbalancing.amazonaws.com",
  rds: "rds.amazonaws.com",
  es: "opensearchservice.amazonaws.com",
  elasticache: "elasticache.amazonaws.com",
  cloudfront: "replicator.lambda.amazonaws.com",
  // The first API Gateway API in an account makes AWSServiceRoleForAPIGateway. The first real deploy was denied this.
  apigateway: "ops.apigateway.amazonaws.com",
};
/** Services a role created for the app may be handed to. */
const PASS_TO: Record<string, string> = {
  lambda: "lambda.amazonaws.com",
  events: "events.amazonaws.com",
  scheduler: "scheduler.amazonaws.com",
  states: "states.amazonaws.com",
  apigateway: "apigateway.amazonaws.com",
  ecs: "ecs-tasks.amazonaws.com",
};

const ACCOUNT = /^\d{12}$/;
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

const unique = <T>(list: T[]): T[] => [...new Set(list)];

/**
 * Drops resource patterns another pattern in the list already covers. A star in an ARN also matches a slash,
 * so a pattern ending in a star covers the same pattern with "/<star>" added, and "<star>x-<star>" covers
 * "<star>-x-<star>". A pattern R is covered by Q when Q matches R's own text: each star in R is then swallowed
 * by a wildcard in Q, so Q matches everything R matches.
 */
const pruneCovered = (patterns: string[]): string[] => {
  const flat = unique(patterns.map((r) => r.replace(/\*{2,}/g, "*")));
  return flat.filter((r) => !flat.some((q) => q !== r && globMatch(q, r)));
};

/** Whether an IAM-style wildcard pattern (`*` only) matches a name. */
const globMatch = (pattern: string, value: string): boolean =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(value);

type RuntimeCtx = Ctx & { app: string };
/**
 * What a role the app creates (a Lambda's execution role, say) may do once running: use the app's own
 * resources, by name, and nothing that creates, changes or deletes other things. A service with no entry here
 * gives the app's roles nothing, so a function that needs it is refused and the panel names the action.
 */
const RUNTIME: Record<
  string,
  { global?: boolean; actions: string[]; resources: (c: RuntimeCtx) => string[] }
> = {
  logs: {
    actions: [
      "logs:CreateLogGroup",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogStreams",
    ],
    resources: (c) =>
      c.prefixes.flatMap((p) => [
        `arn:aws:logs:${c.region}:${c.account}:log-group:/aws/lambda/${p}*`,
        `arn:aws:logs:${c.region}:${c.account}:log-group:/aws/vendedlogs/*${p}*`,
      ]),
  },
  lambda: {
    actions: ["lambda:InvokeFunction", "lambda:InvokeAsync"],
    resources: (c) =>
      c.prefixes.flatMap((p) => [`arn:aws:lambda:${c.region}:${c.account}:function:${p}*`]),
  },
  dynamodb: {
    actions: [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:DeleteItem",
      "dynamodb:Query",
      "dynamodb:Scan",
      "dynamodb:BatchGetItem",
      "dynamodb:BatchWriteItem",
      "dynamodb:DescribeTable",
      "dynamodb:DescribeStream",
      "dynamodb:GetRecords",
      "dynamodb:GetShardIterator",
      "dynamodb:ListStreams",
    ],
    resources: (c) =>
      c.prefixes.flatMap((p) => [
        `arn:aws:dynamodb:${c.region}:${c.account}:table/${p}*`,
        `arn:aws:dynamodb:${c.region}:${c.account}:table/${p}*/*`,
      ]),
  },
  s3: {
    global: true,
    actions: [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:ListBucket",
      "s3:AbortMultipartUpload",
      "s3:ListMultipartUploadParts",
    ],
    resources: (c) => c.prefixes.flatMap((p) => [`arn:aws:s3:::${p}*`]),
  },
  sqs: {
    actions: [
      "sqs:SendMessage",
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:ChangeMessageVisibility",
      "sqs:GetQueueAttributes",
      "sqs:GetQueueUrl",
    ],
    resources: (c) => c.prefixes.flatMap((p) => [`arn:aws:sqs:${c.region}:${c.account}:${p}*`]),
  },
  sns: {
    actions: ["sns:Publish"],
    resources: (c) => c.prefixes.flatMap((p) => [`arn:aws:sns:${c.region}:${c.account}:${p}*`]),
  },
  events: {
    actions: ["events:PutEvents"],
    resources: (c) =>
      c.prefixes.flatMap((p) => [`arn:aws:events:${c.region}:${c.account}:event-bus/${p}*`]),
  },
  kinesis: {
    actions: [
      "kinesis:PutRecord",
      "kinesis:PutRecords",
      "kinesis:GetRecords",
      "kinesis:GetShardIterator",
      "kinesis:DescribeStream",
      "kinesis:DescribeStreamSummary",
      "kinesis:ListShards",
    ],
    resources: (c) =>
      c.prefixes.flatMap((p) => [`arn:aws:kinesis:${c.region}:${c.account}:stream/${p}*`]),
  },
  states: {
    actions: [
      "states:StartExecution",
      "states:StartSyncExecution",
      "states:DescribeExecution",
      "states:SendTaskSuccess",
      "states:SendTaskFailure",
      "states:SendTaskHeartbeat",
    ],
    resources: (c) =>
      c.prefixes.flatMap((p) => [
        `arn:aws:states:${c.region}:${c.account}:stateMachine:${p}*`,
        `arn:aws:states:${c.region}:${c.account}:execution:${p}*:*`,
      ]),
  },
  // Secrets the app reads at run time: this app's, for this stage only.
  ssm: {
    actions: ["ssm:GetParameter", "ssm:GetParameters"],
    resources: (c) => [`arn:aws:ssm:${c.region}:${c.account}:parameter/sst/${c.app}/${c.stage}/*`],
  },
  ses: {
    global: true,
    actions: ["ses:SendEmail", "ses:SendRawEmail", "ses:SendTemplatedEmail"],
    resources: () => ["*"],
  },
  // A function in a VPC needs these to attach to it. They name no resource we can limit them to.
  ec2: {
    actions: [
      "ec2:CreateNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DeleteNetworkInterface",
      "ec2:AssignPrivateIpAddresses",
      "ec2:UnassignPrivateIpAddresses",
    ],
    resources: () => ["*"],
  },
  ecr: {
    actions: ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"],
    resources: (c) => [`arn:aws:ecr:${c.region}:${c.account}:repository/sst-asset*`],
  },
};
// Always allowed to read this app's own secrets at run time, when the stack has any AWS component.
const ALWAYS_RUNTIME = ["ssm"];

/** The inline policy for the deploy role and the permissions boundary for the roles SST creates. */
export function scopedDeployPolicies(input: ScopedPolicyInput): ScopedPolicies {
  if (!ACCOUNT.test(input.account)) throw new Error("Invalid AWS account id");
  if (!REGION.test(input.region)) throw new Error("Invalid AWS region");
  if (!NAME.test(input.app)) throw new Error("Invalid app name");
  // /sst/<app>/<stage>/... must not overlap SST's own parameter paths (/sst/passphrase/<app>/<stage>, ...): an app
  // named "passphrase" would otherwise reach another app's passphrase.
  if (["passphrase", "bootstrap", "cluster", "vpc"].includes(input.app))
    throw new Error(`The app name "${input.app}" is reserved by SST's own parameter paths`);
  if (!/^[a-z0-9][a-z0-9-]{0,18}$/.test(input.stage)) throw new Error("Invalid stage name");

  const misspelled = input.kinds.filter((kind) => /^aws/i.test(kind) && !kind.startsWith("aws."));
  if (misspelled.length > 0) throw new UnsupportedKindError(unique(misspelled));
  const awsKinds = input.kinds.filter((kind) => kind.startsWith("aws."));
  const unknown = unique(awsKinds.filter((kind) => !(kind in KIND_SERVICES)));
  if (unknown.length > 0) throw new UnsupportedKindError(unknown);
  if (input.components) {
    const lost = namesThatLoseTheStage(input.stage, input.region, [...input.components]);
    if (lost.length > 0) throw new StageLostInNamesError(input.stage, lost);
  }

  const prefixes = [`*-${input.stage}-`, `${input.stage}-`];
  const ctx: Ctx = { region: input.region, account: input.account, stage: input.stage, prefixes };
  // The deploy role itself is named ezzo-low-<app>. It must never fall under the names this policy may manage,
  // or the role could edit or delete itself.
  const ownName = `ezzo-low-${input.app}`;
  if (prefixes.some((p) => globMatch(`${p}*`, ownName)))
    throw new Error("That stage would overlap the deploy role's own name");
  const used = unique([
    ...awsKinds.flatMap((kind) => KIND_SERVICES[kind] ?? []),
    ...(input.customDomain && awsKinds.length > 0 ? ["acm", "route53"] : []),
  ]);
  // SST's own bootstrap has its own statements above; these are only what the stack's components need.
  const services = used.filter((s) => s in SERVICES);
  const boundaryName = `ezzo-low-${input.app}_${input.stage}-boundary`;
  const boundaryArn = `arn:aws:iam::${input.account}:policy/${boundaryName}`;
  const rolePatterns = prefixes.map((p) => `arn:aws:iam::${input.account}:role/${p}*`);

  // Creating the shared buckets, their policies and the ECR repository is only needed once per account and
  // region. A bucket policy can grant outsiders access to every app's state, so after bootstrap it is withheld.
  const firstDeploy = input.bootstrapped !== true;
  const bootstrapOnly = (actions: string[]) => (firstDeploy ? actions : []);
  const statements: PolicyStatement[] = [
    // --- SST's own bootstrap, as in sst.dev/docs/iam-credentials
    {
      Sid: "ManageBootstrapStateBucket",
      Effect: "Allow",
      Action: [
        ...bootstrapOnly([
          "s3:CreateBucket",
          "s3:PutBucketVersioning",
          "s3:PutBucketNotification",
          "s3:PutBucketPolicy",
        ]),
        "s3:DeleteObject",
        "s3:DeleteObjectVersion",
        "s3:GetObject",
        "s3:ListBucket",
        "s3:ListBucketVersions",
        "s3:PutObject",
      ],
      Resource: ["arn:aws:s3:::sst-state-*"],
    },
    {
      Sid: "ManageBootstrapAssetBucket",
      Effect: "Allow",
      Action: [
        ...bootstrapOnly([
          "s3:CreateBucket",
          "s3:PutBucketVersioning",
          "s3:PutBucketNotification",
          "s3:PutBucketPolicy",
        ]),
        "s3:DeleteObject",
        "s3:GetObject",
        "s3:ListBucket",
        "s3:PutObject",
        // SST tags everything it creates, and the AWS provider uploads each code archive with those tags. S3 then
        // needs the tagging actions on top of PutObject (the first real deploy got a 403 here), and large archives
        // are uploaded in parts.
        "s3:GetObjectTagging",
        "s3:PutObjectTagging",
        "s3:DeleteObjectTagging",
        "s3:AbortMultipartUpload",
        "s3:ListBucketMultipartUploads",
        "s3:ListMultipartUploadParts",
      ],
      Resource: ["arn:aws:s3:::sst-asset-*"],
    },
    {
      Sid: "ManageBootstrapECRRepo",
      Effect: "Allow",
      Action: [...bootstrapOnly(["ecr:CreateRepository"]), "ecr:DescribeRepositories"],
      Resource: [`arn:aws:ecr:${input.region}:${input.account}:repository/sst-asset`],
    },
    {
      // SST keeps each app's passphrase and secrets under /sst, per stage. Only this stage's: another stage's
      // secrets (production, say) stay out of reach.
      Sid: "ManageSstParameters",
      Effect: "Allow",
      Action: [
        "ssm:DeleteParameter",
        "ssm:GetParameter",
        "ssm:GetParameters",
        "ssm:GetParametersByPath",
        "ssm:PutParameter",
        "ssm:AddTagsToResource",
        "ssm:ListTagsForResource",
      ],
      Resource: [
        `arn:aws:ssm:${input.region}:${input.account}:parameter/sst/passphrase/${input.app}/${input.stage}`,
        `arn:aws:ssm:${input.region}:${input.account}:parameter/sst/${input.app}/${input.stage}/*`,
      ],
    },
    {
      // The record of what SST bootstrapped, read by every SST app in the region. Writing it is only for the
      // first deploy: a workflow that could rewrite it could point every app somewhere else.
      Sid: "SstBootstrapRecord",
      Effect: "Allow",
      Action: ["ssm:GetParameter", "ssm:GetParameters", ...bootstrapOnly(["ssm:PutParameter"])],
      Resource: [`arn:aws:ssm:${input.region}:${input.account}:parameter/sst/bootstrap`],
    },
    // SST's bootstrap creates an AppSync Events API for `sst dev`. The IAM guide does not list it. It is only
    // needed once, and AppSync access on every API in the region is not something to keep afterwards.
    ...(firstDeploy
      ? [
          {
            Sid: "CreateBootstrapLiveApi",
            Effect: "Allow" as const,
            Action: ["appsync:*"],
            Resource: [`arn:aws:appsync:${input.region}:${input.account}:apis/*`],
          },
        ]
      : []),
    {
      Sid: "WhoAmI",
      Effect: "Allow",
      Action: ["sts:GetCallerIdentity", "iam:ListAccountAliases"],
      Resource: ["*"],
    },
  ];

  // --- the app's own services
  const regional: Service[] = [];
  const global: Service[] = [];
  for (const id of services) {
    const service = SERVICES[id];
    if (!service || id === "appsync") continue; // the bootstrap statement already covers its APIs
    (service.global ? global : regional).push(service);
  }
  const add = (list: Service[], sid: string, condition?: PolicyStatement["Condition"]) => {
    if (list.length === 0) return;
    statements.push({
      Sid: sid,
      Effect: "Allow",
      Action: unique(list.flatMap((s) => s.actions ?? [`${s.id}:*`])),
      Resource: unique(list.flatMap((s) => s.resources(ctx))),
      ...(condition ? { Condition: condition } : {}),
    });
  };
  // Services are grouped by how narrowly AWS lets us name their resources, so one wide service never
  // widens another.
  const byScope = (list: Service[]) => ({
    named: list.filter((s) => s.named),
    open: list.filter((s) => !s.named),
  });
  const regionOnly = { StringEquals: { "aws:RequestedRegion": [input.region] } };
  add(byScope(regional).named, "AppServicesNamedForThisStage", regionOnly);
  add(byScope(regional).open, "AppServicesInThisRegion", regionOnly);
  add(byScope(global).named, "AppGlobalServicesNamedForThisStage");
  add(byScope(global).open, "AppGlobalServices");
  const listing = unique([...regional, ...global].flatMap((s) => s.listing ?? []));
  if (listing.length > 0)
    statements.push({
      Sid: "ListWhatAlreadyExists",
      Effect: "Allow",
      Action: listing,
      Resource: ["*"],
    });
  // CloudWatch log delivery: API Gateway access logs, and Step Functions logging.
  if (services.includes("apigateway") || services.includes("states"))
    statements.push({
      Sid: "LogDelivery",
      Effect: "Allow",
      Action: [
        "logs:CreateLogDelivery",
        "logs:GetLogDelivery",
        "logs:UpdateLogDelivery",
        "logs:DeleteLogDelivery",
        "logs:ListLogDeliveries",
        "logs:PutResourcePolicy",
        "logs:DescribeResourcePolicies",
      ],
      Resource: ["*"],
    });
  // Container clusters and VPC bastions keep a few parameters of their own.
  if (services.includes("ecs") || services.includes("ec2"))
    statements.push({
      Sid: "ClusterAndVpcParameters",
      Effect: "Allow",
      Action: [
        "ssm:GetParameter",
        "ssm:GetParameters",
        "ssm:PutParameter",
        "ssm:DeleteParameter",
        "ssm:AddTagsToResource",
      ],
      Resource: [
        `arn:aws:ssm:${input.region}:${input.account}:parameter/sst/cluster/*`,
        `arn:aws:ssm:${input.region}:${input.account}:parameter/sst/vpc/*`,
      ],
    });
  const linked = unique(services.map((s) => LINKED_ROLE[s]).filter((p): p is string => !!p));
  if (linked.length > 0)
    statements.push({
      Sid: "ServiceLinkedRoles",
      Effect: "Allow",
      Action: ["iam:CreateServiceLinkedRole"],
      Resource: ["*"],
      Condition: { StringEquals: { "iam:AWSServiceName": linked } },
    });

  // --- IAM: roles for this app and stage only, and only with the boundary on them
  const passable = unique(services.map((s) => PASS_TO[s]).filter((p): p is string => !!p));
  statements.push(
    {
      Sid: "CreateAndChangeRolesOnlyWithTheBoundary",
      Effect: "Allow",
      Action: [
        "iam:CreateRole",
        "iam:AttachRolePolicy",
        "iam:PutRolePolicy",
        // Putting OUR boundary on a role is how roles made before it existed (say by a full-access deploy)
        // are brought under it. Any other boundary is denied below.
        "iam:PutRolePermissionsBoundary",
      ],
      Resource: rolePatterns,
      Condition: { StringEquals: { "iam:PermissionsBoundary": boundaryArn } },
    },
    {
      // Not iam:UpdateAssumeRolePolicy: rewriting who may assume a role would let a role be handed to an
      // outside account. SST sets a role's trust when it creates the role.
      Sid: "ManageTheseRoles",
      Effect: "Allow",
      Action: [
        "iam:GetRole",
        "iam:DeleteRole",
        // Taking permissions away cannot escalate, so a role that never got the boundary (made by an earlier
        // full-access deploy) can still be cleaned up.
        "iam:DetachRolePolicy",
        "iam:DeleteRolePolicy",
        "iam:TagRole",
        "iam:UntagRole",
        "iam:ListRoleTags",
        "iam:GetRolePolicy",
        "iam:ListRolePolicies",
        "iam:ListAttachedRolePolicies",
        "iam:ListInstanceProfilesForRole",
      ],
      Resource: rolePatterns,
    },
    {
      Sid: "ReadTheBoundary",
      Effect: "Allow",
      Action: ["iam:GetPolicy", "iam:GetPolicyVersion"],
      Resource: [boundaryArn],
    },
    // A condition with no values is invalid or matches nothing, so the statement only exists when there is
    // a service the app's roles are handed to.
    ...(passable.length > 0
      ? [
          {
            Sid: "HandRolesOnlyToTheServicesTheAppUses",
            Effect: "Allow" as const,
            Action: ["iam:PassRole"],
            Resource: rolePatterns,
            Condition: { StringEquals: { "iam:PassedToService": passable } },
          },
        ]
      : []),
    {
      // Every stack's deploy role is named ezzo-low-<stack id>. A stage like "dev" matches ezzo-low-my-dev-app, so
      // no role of that name may be changed through the stage patterns, whichever stack it belongs to.
      Sid: "NeverTouchADeployRole",
      Effect: "Deny",
      Action: [
        "iam:CreateRole",
        "iam:DeleteRole",
        "iam:UpdateRole",
        "iam:TagRole",
        "iam:UntagRole",
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy",
        "iam:PutRolePolicy",
        "iam:DeleteRolePolicy",
        "iam:UpdateAssumeRolePolicy",
        "iam:PutRolePermissionsBoundary",
        "iam:DeleteRolePermissionsBoundary",
        "iam:PassRole",
      ],
      Resource: [`arn:aws:iam::${input.account}:role/ezzo-low-*`],
    },
    {
      // SST creates roles with no path. `*` in an ARN also matches `/`, so the stage patterns would otherwise
      // reach roles such as role/team-dev-tools/Admin. A role in a path is never managed or handed over.
      Sid: "NeverTouchARoleInAPath",
      Effect: "Deny",
      Action: [
        "iam:CreateRole",
        "iam:DeleteRole",
        "iam:UpdateRole",
        "iam:TagRole",
        "iam:UntagRole",
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy",
        "iam:PutRolePolicy",
        "iam:DeleteRolePolicy",
        "iam:PutRolePermissionsBoundary",
        "iam:PassRole",
      ],
      Resource: [`arn:aws:iam::${input.account}:role/*/*`],
    },
    {
      Sid: "NeverChangeOrRemoveTheBoundary",
      Effect: "Deny",
      Action: [
        "iam:CreatePolicyVersion",
        "iam:DeletePolicy",
        "iam:DeletePolicyVersion",
        "iam:SetDefaultPolicyVersion",
      ],
      Resource: [boundaryArn],
    },
    {
      // Region-wide services cannot be limited to this app's resources, so the few actions that would let a
      // workflow act AS another workload or hand its data to another account are refused outright. A deploy
      // never needs them.
      Sid: "NeverActAsAnotherWorkloadOrShareItsData",
      Effect: "Deny",
      Action: [
        "ecs:ExecuteCommand",
        "ssm:StartSession",
        "ssm:SendCommand",
        "ec2:ModifySnapshotAttribute",
        "ec2:ModifyImageAttribute",
        "rds:ModifyDBSnapshotAttribute",
        "rds:ModifyDBClusterSnapshotAttribute",
        "cognito-idp:AdminSetUserPassword",
        "cognito-idp:AdminResetUserPassword",
        "cognito-idp:AdminInitiateAuth",
        "cognito-idp:AdminUpdateUserAttributes",
      ],
      Resource: ["*"],
    },
    {
      Sid: "NeverRemoveTheBoundaryFromARole",
      Effect: "Deny",
      Action: ["iam:DeleteRolePermissionsBoundary"],
      Resource: rolePatterns,
    },
    {
      Sid: "NeverPutAnyOtherBoundaryOnARole",
      Effect: "Deny",
      Action: ["iam:PutRolePermissionsBoundary"],
      Resource: rolePatterns,
      Condition: { StringNotEquals: { "iam:PermissionsBoundary": boundaryArn } },
    },
  );

  // The boundary caps every role SST creates. A role's own policy is whatever a workflow writes into it, so the
  // cap must be narrow by itself: runtime data access to this app's own resources, and nothing that manages
  // other workloads (no lambda:Update*, no ec2:*, no s3:* on every bucket) and nothing about IAM.
  const boundaryStatements: PolicyStatement[] = [];
  for (const id of unique([...services, ...(services.length > 0 ? ALWAYS_RUNTIME : []), "logs"])) {
    const runtime = RUNTIME[id];
    if (!runtime) continue;
    boundaryStatements.push({
      Sid: `AppRolesMay${id.replace(/[^A-Za-z0-9]/g, "")}`,
      Effect: "Allow",
      Action: runtime.actions,
      Resource: runtime.resources({ ...ctx, app: input.app }),
      ...(runtime.global
        ? {}
        : { Condition: { StringEquals: { "aws:RequestedRegion": [input.region] } } }),
    });
  }
  const pruned = (list: PolicyStatement[]): PolicyStatement[] =>
    list.map((st) => ({ ...st, Resource: pruneCovered(st.Resource) }));
  const boundaryPolicy: PolicyDocument = {
    Version: "2012-10-17",
    Statement: pruned(boundaryStatements),
  };
  const deployPolicy: PolicyDocument = { Version: "2012-10-17", Statement: pruned(statements) };
  // What IAM would refuse is caught here, not by CloudFormation halfway through a role change.
  assertAcceptableToIam(deployPolicy, "deploy policy", INLINE_POLICY_LIMIT);
  assertAcceptableToIam(boundaryPolicy, "permissions boundary", MANAGED_POLICY_LIMIT);

  return { services, boundaryName, boundaryArn, deployPolicy, boundaryPolicy };
}

/** IAM limits, counted without whitespace: an inline role policy, and a customer managed policy. */
const INLINE_POLICY_LIMIT = 10_240;
const MANAGED_POLICY_LIMIT = 6_144;

/**
 * Checks the rules IAM enforces when a policy is created, so a mistake in the generator fails in tests and
 * before any AWS call. The first real run failed because a statement id contained an underscore.
 */
export function assertAcceptableToIam(doc: PolicyDocument, label: string, sizeLimit: number): void {
  const ids = new Set<string>();
  for (const [i, st] of doc.Statement.entries()) {
    const where = `${label}, statement ${i + 1}${st.Sid ? ` (${st.Sid})` : ""}`;
    if (!st.Sid || !/^[0-9A-Za-z]+$/.test(st.Sid))
      throw new Error(`${where}: a statement id must be letters and digits only`);
    if (ids.has(st.Sid)) throw new Error(`${where}: the statement id is used twice`);
    ids.add(st.Sid);
    if (st.Effect !== "Allow" && st.Effect !== "Deny")
      throw new Error(`${where}: Effect must be Allow or Deny`);
    if (st.Action.length === 0) throw new Error(`${where}: no actions`);
    for (const action of st.Action)
      if (!/^[a-z0-9-]+:[A-Za-z0-9*]+$/.test(action))
        throw new Error(`${where}: "${action}" is not an action name`);
    if (st.Resource.length === 0) throw new Error(`${where}: no resources`);
    for (const resource of st.Resource)
      if (resource !== "*" && !resource.startsWith("arn:"))
        throw new Error(`${where}: "${resource}" is not an ARN`);
  }
  const size = JSON.stringify(doc).replace(/\s/g, "").length;
  if (size > sizeLimit)
    throw new Error(
      `${label} is ${size} characters; IAM allows ${sizeLimit}. Use fewer components or full access.`,
    );
}
