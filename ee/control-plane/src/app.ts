/// <reference path="../../../packages/collab/src/cloudflare.d.ts" />
import { type RoomRole, signRoomToken } from "@ezzo-low/collab/auth";
import type { GovernanceEvent } from "@ezzo-low/collab/protocol";
import { emptyGraph, Graph } from "@ezzo-low/graph";
import { createStarterGraph, STARTER_IDS } from "@ezzo-low/graph/templates";
import {
  type LogLevel,
  readCloudflareWorkerLogs,
  readCloudWatchLogsHttp,
} from "@ezzo-low/logs/edge";
import { oidcRoleTemplate, sstDeployPolicy, toJson } from "@ezzo-low/trust";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { extractPromoCustomerId, type StripeBillingClient } from "./billing";
import {
  Anchor,
  ChallengeLens,
  ChallengeSeverity,
  ChallengeStatus,
  EntitlementStatus,
  PlanTier,
  VoteBallot,
  WorkspaceRole,
} from "./db/schema";
import {
  createUserGitClient,
  type GitProviderKind,
  type GitRepoAction,
  type GitTokenResolver,
  missingGitScopes,
  requiredGitScopesFor,
  type UserGitClient,
} from "./gitProvider";
import { compareCounterProposal, evaluateProposalQuorum, generateAdrMarkdown } from "./governance";
import { graphHash, threeWayMergeGraph } from "./graphDiff";
import { computeProposalImpact, formatImpactMarkdown } from "./impact";
import { verifyEnterpriseLicense } from "./license";
import type { SandboxOrchestrator } from "./sandbox";
import type { ControlPlaneStore } from "./store";
import {
  describeDiscount,
  generateVoucherCode,
  judgeRedemption,
  normalizeVoucherCode,
  REDEEM_MESSAGES,
} from "./voucher";

export interface AuthenticatedActor {
  userId: string;
  name: string;
  email?: string;
  color?: string;
}

export interface RoomBroadcaster {
  broadcast(roomId: string, event: GovernanceEvent): Promise<void>;
  evict(roomId: string, userId: string, reason: string): Promise<void>;
}

/**
 * Optional 1:1 GitHub Pull Request mirror adapter invoked ONLY when a Proposal is `open`
 * (or updated/merged after opening) on a stack with `githubPrMirrorEnabled: true`.
 */
export interface GitHubMirrorAdapter {
  syncPullRequest(input: {
    repoFullName: string;
    branch: string;
    title: string;
    bodyMarkdown: string;
    existingPrNumber?: number;
    graph: Graph;
  }): Promise<{ prNumber: number; headSha?: string }>;
  setGovernanceCheckRun?(input: {
    repoFullName: string;
    headSha: string;
    mergeable: boolean;
    reasons: string[];
  }): Promise<void>;
  mergePullRequest(input: { repoFullName: string; prNumber: number }): Promise<void>;
}

export interface UserFilesStore {
  get(stackId: string): Promise<Record<string, string>>;
  put(stackId: string, files: Record<string, string>): Promise<void>;
  delete?(stackId: string): Promise<void>;
}

export interface StackChatsStore {
  get(stackId: string): Promise<unknown[]>;
  put(stackId: string, chats: unknown[]): Promise<void>;
  delete?(stackId: string): Promise<void>;
}

export interface StackPreviewStateStore {
  get(stackId: string): Promise<Record<string, unknown> | null>;
  put(stackId: string, state: Record<string, unknown> | null): Promise<void>;
  delete?(stackId: string): Promise<void>;
}

export interface ControlPlaneOptions {
  store: ControlPlaneStore;
  /** Optional persistent store for stack frontend/handler `userFiles` (backed by R2 in production). */
  userFilesStore?: UserFilesStore;
  /** Optional persistent store for stack AI conversations (backed by R2 in production). */
  chatsStore?: StackChatsStore;
  /** Optional persistent store for stack Cloud Preview repo/runner/run state (backed by R2 in production). */
  previewStateStore?: StackPreviewStateStore;
  /** Ed25519 private key used to mint short-lived (5-min) Room JWTs. */
  roomSigningKey: CryptoKey;
  /** Resolves the authenticated session user from a request (backed by self-hosted `better-auth`). */
  resolveActor: (request: Request) => Promise<AuthenticatedActor | null>;
  /** Broadcasts server-authoritative `0x02` governance events & `/evict` calls to `ProjectRoom` DOs. */
  rooms: RoomBroadcaster;
  /** Optional 1:1 GitHub PR / GitLab MR mirror adapter for stacks with `githubPrMirrorEnabled`. */
  githubMirror?: GitHubMirrorAdapter;
  /** Optional OAuth token resolver (`baAccount`) + Git client for GitHub/GitLab repo & CI/CD RPCs. */
  gitTokens?: GitTokenResolver;
  userGitClient?: UserGitClient;
  /** Optional Stripe Checkout & Customer Portal billing client. */
  billing?: StripeBillingClient;
  /** Optional Cloudflare Containers SSR preview sandbox orchestrator. */
  sandbox?: SandboxOrchestrator;
  /** Optional Stripe webhook signing secret (`whsec_...`) for HMAC-SHA256 verification. */
  stripeWebhookSecret?: string;
  /** Optional first-operator email to auto-bootstrap `platform_admins` when the table is empty. */
  platformAdminSeedEmail?: string;
  /** Public read-only Amazon S3 base URL hosting static parameterized CFN OIDC templates. */
  cfnTemplateS3BaseUrl?: string;
  /** Room JWT TTL in seconds (default: 300s / 5 minutes). */
  roomTokenTtlSeconds?: number;
  /**
   * Optional Ed25519 Enterprise/SaaS license enforcement (`ee/LICENSE.md`).
   * Enabled automatically on HTTPS production deployments; off in local evaluation mode.
   */
  license?: {
    enforce: boolean;
    token?: string;
    publicKeyB64?: string;
  };
}

const roomTokenRequest = z.object({
  stackId: z.string().min(1),
  /** `"main"` or `"proposal:<proposalId>"` */
  branch: z.string().min(1).default("main"),
});

const createThreadRequest = z.object({
  proposalId: z.string().min(1).optional(),
  anchor: Anchor,
  body: z.string().trim().min(1).max(10_000),
});

const addCommentRequest = z.object({
  body: z.string().trim().min(1).max(10_000),
});

const updateThreadRequest = z.object({
  status: z.enum(["open", "resolved"]),
});

const revokeMemberRequest = z.object({
  reason: z.string().trim().min(1).max(300).default("Membership revoked"),
});

const createProposalRequest = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10_000).optional(),
  parentChallengeId: z.string().min(1).optional(),
  headGraph: Graph.optional(),
});

const updateProposalSnapshotRequest = z.object({
  headGraph: Graph,
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(10_000).optional(),
});

const createChallengeRequest = z.object({
  lens: ChallengeLens,
  severity: ChallengeSeverity.default("advisory"),
  summary: z.string().trim().min(1).max(2000),
  anchor: Anchor.optional(),
});

const createCounterProposalRequest = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10_000).optional(),
  headGraph: Graph,
});

const updateChallengeRequest = z.object({
  status: ChallengeStatus,
  resolutionNote: z.string().max(2000).optional(),
});

const castVoteRequest = z.object({
  ballot: VoteBallot,
  rationale: z.string().max(2000).default(""),
});

const upsertEnvironmentRequest = z.object({
  awsAccountId: z
    .string()
    .regex(/^\d{12}$/, "AWS Account ID must be 12 digits")
    .optional(),
  oidcRoleArn: z
    .string()
    .regex(/^arn:aws:iam::\d{12}:role\/.+/, "Invalid AWS IAM Role ARN")
    .optional(),
  cloudflareAccountId: z
    .string()
    .regex(/^[0-9a-f]{32}$/i, "Cloudflare Account ID must be 32 hex characters")
    .optional(),
  minDeployRole: WorkspaceRole.optional(),
});

const acquireDeployRequest = z.object({
  stage: z.string().trim().min(1).max(64),
  runId: z.string().trim().min(1).max(128).optional(),
  graphHash: z.string().trim().min(1).max(128).optional(),
  /** Optional local CLI caller AWS account from `sts:GetCallerIdentity` for account-pin verification. */
  callerAwsAccountId: z.string().optional(),
  /** Optional local CLI caller Cloudflare account for account-pin verification. */
  callerCloudflareAccountId: z.string().optional(),
  ttlSeconds: z.number().int().min(30).max(3600).default(1200),
});

const releaseDeployRequest = z.object({
  stage: z.string().trim().min(1).max(64),
  runId: z.string().trim().min(1).max(128).optional(),
  outcome: z.enum(["succeeded", "failed", "cancelled"]).default("succeeded"),
});

const billingCheckoutRequest = z.object({
  plan: z.enum(["team", "enterprise"]).default("team"),
  seats: z.number().int().min(1).max(1000).default(5),
  successUrl: z.string().url(),
  cancelUrl: z.string().url(),
});

const billingPortalRequest = z.object({
  returnUrl: z.string().url(),
});

const redeemVoucherRequest = z.object({
  code: z.string().trim().min(1).max(60),
});

const platformEntitlementPatchRequest = z.object({
  plan: PlanTier,
  status: EntitlementStatus,
  seatLimit: z.number().int().min(1).max(10000),
  graceUntil: z.string().datetime().nullable().optional(),
});

const platformSuspendRequest = z.object({
  reason: z.string().trim().min(3).max(255),
});

const platformCreateVoucherRequest = z.object({
  orgId: z.string().trim().min(1).optional(),
  kind: z.enum(["percent", "amount"]),
  value: z.number().positive(),
  duration: z.enum(["once", "repeating", "forever"]),
  durationMonths: z.number().int().min(1).max(36).optional(),
  code: z.string().trim().max(40).optional(),
  name: z.string().trim().max(40).optional(),
  maxRedemptions: z.number().int().min(1).max(10000).default(1),
  expiresAt: z.string().datetime().nullable().optional(),
});

const platformRevokeVoucherRequest = z.object({
  orgId: z.string().trim().min(1).optional(),
  removeFromSubscription: z.boolean().default(false),
});

const sandboxStartRequest = z.object({
  workspaceKey: z.string().trim().min(1).max(160),
  files: z.record(z.string(), z.string()),
});

const sandboxUpdateRequest = z.object({
  changed: z.record(z.string(), z.string()).default({}),
  removed: z.array(z.string()).default([]),
});

const createPollRequest = z.object({
  question: z.string().trim().min(1).max(300),
  options: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(64).optional(),
        label: z.string().trim().min(1).max(160),
        proposalId: z.string().min(1).optional(),
        description: z.string().max(1000).optional(),
      }),
    )
    .min(2)
    .max(8),
});

const votePollRequest = z.object({
  optionId: z.string().trim().min(1),
  rationale: z.string().max(1000).default(""),
});

const closePollRequest = z.object({
  adoptWinner: z.boolean().default(true),
});

const ROLE_RANK: Record<WorkspaceRole, number> = {
  reviewer: 0,
  builder: 1,
  architect: 2,
  admin: 3,
  owner: 4,
};

function defaultMinDeployRoleForStage(stage: string): WorkspaceRole {
  const lower = stage.toLowerCase();
  if (lower === "dev" || lower.startsWith("pr-") || lower.startsWith("dev-")) return "builder";
  return "architect";
}

const createGitRepoRequest = z.object({
  name: z.string().min(1).max(100),
  isPrivate: z.boolean().default(true),
  org: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,100}$/)
    .optional(),
  namespaceId: z.number().int().positive().optional(),
});

const pushStackGitRequest = z.object({
  repoFullName: z.string().min(3),
  branch: z.string().min(1).optional(),
  runner: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/)
    .optional(),
});

const triggerGitDeployRequest = z.object({
  repoFullName: z.string().min(3),
  ref: z.string().min(1).default("main"),
  stage: z.string().min(1).default("staging"),
  action: z.enum(["deploy", "remove"]).default("deploy"),
});

const createStackRequest = z.object({
  name: z.string().min(1).max(120),
  starter: z.enum(STARTER_IDS).default("orders"),
  headGraph: Graph.optional(),
  protectedMain: z.boolean().default(false),
});

const saveStackRequest = z.object({
  graph: Graph,
  name: z.string().min(1).max(120).optional(),
  userFiles: z.record(z.string(), z.string()).optional(),
});

const stripeEventSchema = z.object({
  type: z.string(),
  data: z.object({
    object: z.object({
      id: z.string().optional(),
      customer: z.string().optional(),
      subscription: z.string().optional(),
      status: z.string().optional(),
      metadata: z
        .object({
          orgId: z.string().optional(),
          plan: PlanTier.optional(),
          seatLimit: z.union([z.string(), z.number()]).optional(),
        })
        .optional(),
    }),
  }),
});

function canEditRole(role: WorkspaceRole): boolean {
  return role === "owner" || role === "admin" || role === "architect" || role === "builder";
}

function canAdminOrg(role: WorkspaceRole): boolean {
  return role === "owner" || role === "admin";
}

function canApproveOrMerge(role: WorkspaceRole): boolean {
  return role === "owner" || role === "admin" || role === "architect";
}

function isTrialExpired(status: string, graceUntil?: string | null): boolean {
  if (status !== "trialing" || !graceUntil) return false;
  const endMs = Date.parse(graceUntil);
  return Number.isFinite(endMs) && endMs <= Date.now();
}

function isEntitledForCollab(plan: string, status: string, graceUntil?: string | null): boolean {
  if (plan === "free") return false;
  if (status === "active") return true;
  if (status === "trialing") return !isTrialExpired(status, graceUntil);
  return false;
}

function collabEntitlementError(
  entitlement: { plan: string; status: string; graceUntil?: string | null } | null,
  fallback = "Active Team or Enterprise subscription required",
): string {
  if (entitlement && isTrialExpired(entitlement.status, entitlement.graceUntil)) {
    return "Your 14-day trial has ended — upgrade to Team or Enterprise to continue.";
  }
  return fallback;
}

function roomIdFor(stackId: string, branch: string): string {
  return branch === "main" ? stackId : `${stackId}:${branch}`;
}

async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
): Promise<boolean> {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const idx = kv.indexOf("=");
      return idx === -1 ? [kv.trim(), ""] : [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()];
    }),
  );
  const timestamp = parts.t;
  const expectedSig = parts.v1;
  if (!timestamp || !expectedSig) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${rawBody}`)),
  );
  const actualHex = Array.from(mac)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  if (actualHex.length !== expectedSig.length) return false;
  let diff = 0;
  for (let i = 0; i < actualHex.length; i++) {
    diff |= actualHex.charCodeAt(i) ^ expectedSig.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Creates the Hono RPC Control Plane application.
 * Runs natively on Cloudflare Workers (with direct `ProjectRoom` DO bindings) or Bun locally.
 */
export function createControlPlaneApp(options: ControlPlaneOptions) {
  const {
    store,
    roomSigningKey,
    resolveActor,
    rooms,
    githubMirror,
    gitTokens,
    userGitClient = createUserGitClient(),
    billing,
    sandbox,
    stripeWebhookSecret,
    platformAdminSeedEmail,
    license,
  } = options;
  const ttl = options.roomTokenTtlSeconds ?? 300;

  const resolveBillingOrgId = async (rawOrgId: string, actor: AuthenticatedActor) => {
    if (rawOrgId === "personal") {
      const bootstrapped = await store.bootstrapPersonalOrg({
        userId: actor.userId,
        name: actor.name,
      });
      return bootstrapped.orgId;
    }
    return store.resolveOrgId(rawOrgId, actor.userId);
  };

  const resolvePlatformAdmin = async (actor: AuthenticatedActor) => {
    if (platformAdminSeedEmail && actor.email) {
      await store.bootstrapSeedPlatformAdmin(actor.userId, actor.email, platformAdminSeedEmail);
    }
    return store.findPlatformAdmin(actor.userId);
  };
  // Tracks each user's single active SSR preview container so starting a new one tears down the old one.
  const memoryUserFiles = new Map<string, Record<string, string>>();
  const userFilesStore: UserFilesStore = options.userFilesStore ?? {
    async get(stackId) {
      return memoryUserFiles.get(stackId) ?? {};
    },
    async put(stackId, files) {
      memoryUserFiles.set(stackId, files);
    },
    async delete(stackId) {
      memoryUserFiles.delete(stackId);
    },
  };
  const memoryChats = new Map<string, unknown[]>();
  const chatsStore: StackChatsStore = options.chatsStore ?? {
    async get(stackId) {
      return memoryChats.get(stackId) ?? [];
    },
    async put(stackId, chats) {
      memoryChats.set(stackId, chats);
    },
    async delete(stackId) {
      memoryChats.delete(stackId);
    },
  };
  const memoryPreviewState = new Map<string, Record<string, unknown> | null>();
  const previewStateStore: StackPreviewStateStore = options.previewStateStore ?? {
    async get(stackId) {
      return memoryPreviewState.get(stackId) ?? null;
    },
    async put(stackId, state) {
      if (state === null) memoryPreviewState.delete(stackId);
      else memoryPreviewState.set(stackId, state);
    },
    async delete(stackId) {
      memoryPreviewState.delete(stackId);
    },
  };
  const activeSandboxByUser = new Map<string, string>();

  const healthPayload = async () => {
    if (!license?.enforce) {
      return { ok: true, service: "ezzo-control-plane", license: { mode: "evaluation" as const } };
    }
    const result = await verifyEnterpriseLicense(license.token, license.publicKeyB64);
    return {
      ok: true,
      service: "ezzo-control-plane",
      license: result.ok
        ? {
            mode: "licensed" as const,
            tier: result.claims.tier,
            sub: result.claims.sub,
            exp: result.claims.exp,
          }
        : { mode: "unlicensed" as const, reason: result.reason },
    };
  };

  const app = new Hono();

  // Enforce signed EZZO_ENTERPRISE_LICENSE on all /rpc/* endpoints (except /rpc/health) in production
  if (license?.enforce) {
    app.use("/rpc/*", async (c, next) => {
      if (c.req.path === "/rpc/health") return next();
      const verified = await verifyEnterpriseLicense(license.token, license.publicKeyB64);
      if (!verified.ok) {
        return c.json(
          {
            error: verified.reason,
            code: "LICENSE_REQUIRED",
            docs: "ee/LICENSE.md",
          },
          402,
        );
      }
      return next();
    });
  }

  return (
    app
      .get("/health", async (c) => c.json(await healthPayload()))
      .get("/rpc/health", async (c) => c.json(await healthPayload()))

      .get("/public/cfn/github-oidc-role.json", (c) => {
        const owner = (c.req.query("owner") ?? "").trim();
        const branch = (c.req.query("branch") ?? "main").trim() || "main";
        const region = (c.req.query("region") ?? "eu-west-1").trim() || "eu-west-1";
        const createProvider = c.req.query("createProvider") !== "false";
        if (!/^[A-Za-z0-9_.-]{1,64}$/.test(owner)) {
          return c.json({ error: "Invalid GitHub owner" }, 400);
        }
        if (!branch || branch.includes(":") || branch.includes("*")) {
          return c.json({ error: "Invalid branch name" }, 400);
        }
        if (!/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region)) {
          return c.json({ error: "Invalid AWS region" }, 400);
        }
        const roleName = `ezzo-low-deploy-${owner}`.slice(0, 64);
        const basePolicy = sstDeployPolicy({ account: "000000000000", region });
        const portablePolicy = {
          ...basePolicy,
          Statement: basePolicy.Statement.map((stmt) => ({
            ...stmt,
            Resource: stmt.Resource.map((res) =>
              res.includes("000000000000")
                ? { "Fn::Sub": res.replace("000000000000", "$" + "{AWS::AccountId}") }
                : res,
            ),
          })),
        };
        const template = oidcRoleTemplate({
          owner,
          anyRepo: true,
          subjectFormat: "legacy",
          allow: [{ branch }],
          roleName,
          managedPolicyArns: [],
          inlinePolicies: [{ name: "sst-deploy", document: portablePolicy }],
          maxSessionSeconds: 3600,
          createOidcProvider: createProvider,
        });
        return new Response(toJson(template), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "public, max-age=300",
          },
        });
      })

      .get("/public/cfn/gitlab-oidc-role.json", (c) => {
        const namespace = (c.req.query("namespace") ?? c.req.query("owner") ?? "").trim();
        const branch = (c.req.query("branch") ?? "main").trim() || "main";
        const region = (c.req.query("region") ?? "eu-west-1").trim() || "eu-west-1";
        const createProvider = c.req.query("createProvider") !== "false";
        if (!/^[A-Za-z0-9_.-]{1,64}$/.test(namespace)) {
          return c.json({ error: "Invalid GitLab namespace" }, 400);
        }
        if (!branch || branch.includes(":") || branch.includes("*")) {
          return c.json({ error: "Invalid branch name" }, 400);
        }
        if (!/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region)) {
          return c.json({ error: "Invalid AWS region" }, 400);
        }
        const roleName = `ezzo-low-gitlab-${namespace}`.slice(0, 64);
        const basePolicy = sstDeployPolicy({ account: "000000000000", region });
        const portablePolicy = {
          ...basePolicy,
          Statement: basePolicy.Statement.map((stmt) => ({
            ...stmt,
            Resource: stmt.Resource.map((res) =>
              res.includes("000000000000")
                ? { "Fn::Sub": res.replace("000000000000", "$" + "{AWS::AccountId}") }
                : res,
            ),
          })),
        };
        const template = {
          AWSTemplateFormatVersion: "2010-09-09",
          Description: "GitLab CI OIDC deploy role for ezzo-low SST v4 stacks",
          Parameters: {
            CreateOidcProvider: {
              Type: "String",
              AllowedValues: ["true", "false"],
              Default: createProvider ? "true" : "false",
              Description:
                "Set true only if this AWS account does not already have the GitLab OIDC provider.",
            },
            ExistingProviderArn: {
              Type: "String",
              Default: "",
              Description: "ARN of the existing GitLab OIDC provider when creation is disabled.",
            },
          },
          Rules: {
            ExistingProviderRequiredWhenReusing: {
              RuleCondition: { "Fn::Equals": [{ Ref: "CreateOidcProvider" }, "false"] },
              Assertions: [
                {
                  Assert: { "Fn::Not": [{ "Fn::Equals": [{ Ref: "ExistingProviderArn" }, ""] }] },
                  AssertDescription:
                    "ExistingProviderArn must be provided when CreateOidcProvider is false.",
                },
              ],
            },
          },
          Conditions: {
            CreateProviderCondition: { "Fn::Equals": [{ Ref: "CreateOidcProvider" }, "true"] },
          },
          Resources: {
            GitLabOidcProvider: {
              Type: "AWS::IAM::OIDCProvider",
              Condition: "CreateProviderCondition",
              DeletionPolicy: "Retain",
              UpdateReplacePolicy: "Retain",
              Properties: {
                Url: "https://gitlab.com",
                ClientIdList: ["https://sts.amazonaws.com"],
              },
            },
            DeployRole: {
              Type: "AWS::IAM::Role",
              Properties: {
                RoleName: roleName,
                MaxSessionDuration: 3600,
                Policies: [{ PolicyName: "sst-deploy", PolicyDocument: portablePolicy }],
                AssumeRolePolicyDocument: {
                  Version: "2012-10-17",
                  Statement: [
                    {
                      Effect: "Allow",
                      Principal: {
                        Federated: {
                          "Fn::If": [
                            "CreateProviderCondition",
                            { "Fn::GetAtt": ["GitLabOidcProvider", "Arn"] },
                            { Ref: "ExistingProviderArn" },
                          ],
                        },
                      },
                      Action: "sts:AssumeRoleWithWebIdentity",
                      Condition: {
                        StringEquals: {
                          "gitlab.com:aud": "https://sts.amazonaws.com",
                        },
                        StringLike: {
                          "gitlab.com:sub": `project_path:${namespace}/*:ref_type:branch:ref:${branch}`,
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
          Outputs: {
            RoleArn: {
              Description: "Role ARN for the GitLab CI deployment pipeline",
              Value: { "Fn::GetAtt": ["DeployRole", "Arn"] },
            },
          },
        };
        return new Response(toJson(template), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "public, max-age=300",
          },
        });
      })

      .post("/rpc/orgs/bootstrap", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        const bootstrapped = await store.bootstrapPersonalOrg({
          userId: actor.userId,
          name: actor.name,
        });
        return c.json(bootstrapped);
      })

      .get("/rpc/orgs/:orgId/stacks", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const orgId = await store.resolveOrgId(c.req.param("orgId"), actor.userId);
        if (!orgId) return c.json({ error: "Forbidden" }, 403);
        const membership = await store.getMembership(orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const stacksList = await store.listStacksForOrg(orgId);
        const enriched = await Promise.all(
          stacksList.map(async (s) => {
            const pState = await previewStateStore.get(s.id).catch(() => null);
            const previewPhase =
              pState && typeof pState.phase === "string" ? pState.phase : undefined;
            return {
              id: s.id,
              slug: s.slug,
              name: s.name,
              protectedMain: s.protectedMain,
              nodeCount: s.headGraph?.nodes.length ?? 0,
              ...(previewPhase ? { previewPhase } : {}),
              ...(s.createdAt ? { createdAt: s.createdAt } : {}),
              ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}),
            };
          }),
        );
        return c.json({ stacks: enriched });
      })

      .post("/rpc/orgs/:orgId/stacks", zValidator("json", createStackRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const orgId = await store.resolveOrgId(c.req.param("orgId"), actor.userId);
        if (!orgId) return c.json({ error: "Forbidden" }, 403);
        const membership = await store.getMembership(orgId, actor.userId);
        if (!membership || !canEditRole(membership.role)) {
          return c.json({ error: "Editor role required to create a stack" }, 403);
        }

        const body = c.req.valid("json");
        const slug =
          body.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || `stack-${crypto.randomUUID().slice(0, 6)}`;
        const stackSlug = `${slug}-${crypto.randomUUID().slice(0, 4)}`;
        const initialGraph = body.headGraph ?? createStarterGraph(body.starter, stackSlug);

        const stack = await store.createStack({
          orgId,
          slug: stackSlug,
          name: body.name,
          headGraph: initialGraph,
          protectedMain: body.protectedMain,
        });

        await store.appendAuditLog({
          orgId,
          actorId: actor.userId,
          action: "stack.created",
          targetType: "stack",
          targetId: stack.id,
          metadata: { name: stack.name, starter: body.starter },
        });

        return c.json({ stack }, 201);
      })

      .get("/rpc/stacks/:stackId", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const userFiles = await userFilesStore.get(stackId);
        return c.json({
          stack: {
            ...stack,
            headGraph: stack.headGraph ?? emptyGraph(stack.name),
          },
          userFiles,
        });
      })

      .put("/rpc/stacks/:stackId", zValidator("json", saveStackRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership || !canEditRole(membership.role)) {
          return c.json({ error: "Editor role required to save stack" }, 403);
        }
        if (stack.protectedMain && !canApproveOrMerge(membership.role)) {
          return c.json(
            { error: "Main branch is protected. Create a Change Proposal (RFC) instead." },
            403,
          );
        }

        const body = c.req.valid("json");
        const updated = await store.updateStackHeadGraph(stackId, body.graph, body.name);
        if (body.userFiles !== undefined) {
          await userFilesStore.put(stackId, body.userFiles);
        }
        return c.json({ stack: updated });
      })

      .delete("/rpc/stacks/:stackId", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership || !canApproveOrMerge(membership.role)) {
          return c.json({ error: "Architect, Admin, or Owner role required to delete stack" }, 403);
        }

        const force = c.req.query("force") === "1" || c.req.query("force") === "true";
        if (!force) {
          const preview = await previewStateStore.get(stackId).catch(() => null);
          const phase = preview && typeof preview.phase === "string" ? preview.phase : undefined;
          if (
            phase === "deployed" ||
            phase === "deploying" ||
            phase === "starting" ||
            phase === "unconfirmed"
          ) {
            return c.json(
              {
                error:
                  "This stack still has a live cloud preview deployed. Remove the preview from Test in cloud first, or force delete to leave resources as-is.",
                code: "STACK_DEPLOYED",
                phase,
              },
              409,
            );
          }
        }

        const deleted = await store.deleteStack(stackId);
        if (deleted) {
          await userFilesStore.delete?.(stackId).catch(() => {});
          await chatsStore.delete?.(stackId).catch(() => {});
          await previewStateStore.delete?.(stackId).catch(() => {});
        }
        return c.json({ ok: deleted });
      })

      .get("/rpc/stacks/:stackId/chats", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const chats = await chatsStore.get(stackId);
        return c.json({ chats });
      })

      .put("/rpc/stacks/:stackId/chats", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const body = (await c.req.json().catch(() => ({}))) as { chats?: unknown };
        if (!Array.isArray(body.chats)) {
          return c.json({ error: "chats must be an array" }, 400);
        }
        await chatsStore.put(stackId, body.chats.slice(0, 50));
        return c.json({ ok: true });
      })

      .get("/rpc/stacks/:stackId/preview-state", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const state = await previewStateStore.get(stackId);
        return c.json({ state });
      })

      .put("/rpc/stacks/:stackId/preview-state", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const body = (await c.req.json().catch(() => ({}))) as { state?: unknown };
        if (body.state !== null && (typeof body.state !== "object" || Array.isArray(body.state))) {
          return c.json({ error: "state must be an object or null" }, 400);
        }
        await previewStateStore.put(
          stackId,
          body.state === null ? null : (body.state as Record<string, unknown>),
        );
        return c.json({ ok: true });
      })

      .post("/rpc/stacks/:stackId/logs", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const body = (await c.req.json().catch(() => ({}))) as {
          source?: "auto" | "cloudwatch" | "cloudflare";
          stage?: string;
          since?: string;
          component?: string;
          level?: LogLevel;
          q?: string;
          limit?: number;
          cloudflare?: { accountId?: string; apiToken?: string };
          aws?: {
            accessKeyId?: string;
            secretAccessKey?: string;
            sessionToken?: string;
            region?: string;
          };
        };

        const graph = stack.headGraph ?? emptyGraph(stack.name);
        const appName = graph.app.name || stack.slug || stack.id;
        const stage = body.stage?.trim() || "preview";
        const region = body.aws?.region?.trim() || graph.app.region || "eu-west-1";
        const source = body.source ?? "auto";
        const limit = Math.max(1, Math.min(500, Number(body.limit ?? 250) || 250));

        const wantAws =
          (source === "auto" || source === "cloudwatch") &&
          Boolean(body.aws?.accessKeyId && body.aws?.secretAccessKey);
        const wantCf =
          (source === "auto" || source === "cloudflare") &&
          Boolean(body.cloudflare?.accountId && body.cloudflare?.apiToken);

        if (!wantAws && !wantCf) {
          return c.json({
            source: "none",
            stage,
            events: [],
            components: [],
            note: "Connect a read-only Cloudflare Workers Observability token and/or temporary AWS STS credentials (kept only in browser session memory, never stored on Ezzo servers) to view live logs.",
          });
        }

        const [awsRes, cfRes] = await Promise.all([
          wantAws
            ? readCloudWatchLogsHttp({
                app: appName,
                stage,
                region,
                credentials: {
                  accessKeyId: body.aws!.accessKeyId!,
                  secretAccessKey: body.aws!.secretAccessKey!,
                  ...(body.aws!.sessionToken ? { sessionToken: body.aws!.sessionToken } : {}),
                },
                since: body.since,
                component: body.component,
                level: body.level,
                pattern: body.q,
                limit,
              })
            : Promise.resolve(null),
          wantCf
            ? readCloudflareWorkerLogs({
                accountId: body.cloudflare!.accountId!,
                apiToken: body.cloudflare!.apiToken!,
                app: appName,
                stage,
                region,
                since: body.since,
                component: body.component,
                level: body.level,
                pattern: body.q,
                limit,
              })
            : Promise.resolve(null),
        ]);

        const events = [...(awsRes?.events ?? []), ...(cfRes?.events ?? [])].sort(
          (a, b) => a.tsMs - b.tsMs,
        );
        const components = [
          ...new Set([...(awsRes?.components ?? []), ...(cfRes?.components ?? [])]),
        ].sort();
        const notes = [awsRes?.note, cfRes?.note].filter(Boolean);

        return c.json({
          source: wantAws && wantCf ? "cloudwatch" : wantCf ? "cloudflare" : "cloudwatch",
          stage,
          events: events.slice(-limit),
          components,
          ...(events.length === 0 && notes.length > 0 ? { note: notes.join(" · ") } : {}),
        });
      })

      .get("/rpc/git/accounts", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        if (!gitTokens) {
          return c.json({
            providers: [] as GitProviderKind[],
            accounts: [] as Array<{
              provider: GitProviderKind;
              scopes: string[] | null;
              hasRepoAccess: boolean;
              missingScopes: string[];
              requiredScopes: string[];
            }>,
          });
        }
        const providers = await gitTokens.getLinkedProviders(actor.userId);
        const accounts = await Promise.all(
          providers.map(async (provider) => {
            const scopes = gitTokens.getAccountScopes
              ? await gitTokens.getAccountScopes(actor.userId, provider)
              : null;
            const requiredScopes = requiredGitScopesFor(provider, "workflow");
            const missingScopes = missingGitScopes(provider, scopes, "workflow");
            return {
              provider,
              scopes,
              hasRepoAccess: missingScopes.length === 0,
              missingScopes,
              requiredScopes,
            };
          }),
        );
        return c.json({ providers, accounts });
      })

      .get("/rpc/git/:provider/orgs", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        const provider = c.req.param("provider");
        if (provider !== "github" && provider !== "gitlab") {
          return c.json({ error: "Unsupported git provider" }, 400);
        }
        if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
        const token = await gitTokens.getAccessToken(actor.userId, provider);
        if (!token) return c.json({ orgs: [] });
        try {
          const orgs = await userGitClient.listOrgs(provider, token);
          return c.json({ orgs });
        } catch {
          return c.json({ orgs: [] });
        }
      })

      .get("/rpc/git/:provider/repos", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        const provider = c.req.param("provider");
        if (provider !== "github" && provider !== "gitlab") {
          return c.json({ error: "Unsupported git provider" }, 400);
        }
        if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
        const scopes = gitTokens.getAccountScopes
          ? await gitTokens.getAccountScopes(actor.userId, provider)
          : null;
        const missing = missingGitScopes(provider, scopes, "list");
        if (missing.length > 0) {
          return c.json(
            {
              error: `${provider === "github" ? "GitHub" : "GitLab"} repository access is required to list repositories.`,
              code: "GIT_SCOPE_REQUIRED",
              provider,
              requiredScopes: requiredGitScopesFor(provider, "workflow"),
              missingScopes: missing,
            },
            403,
          );
        }
        const token = await gitTokens.getAccessToken(actor.userId, provider);
        if (!token) {
          return c.json(
            {
              error: `No linked ${provider} OAuth account found`,
              code: "GIT_ACCOUNT_NOT_LINKED",
              provider,
              requiredScopes: requiredGitScopesFor(provider, "workflow"),
            },
            403,
          );
        }
        try {
          const repos = await userGitClient.listRepos(provider, token);
          return c.json({ repos });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes("(401)") ? 401 : msg.includes("(403)") ? 403 : 502;
          return c.json(
            {
              error: msg,
              ...(status === 401 || status === 403
                ? {
                    code: status === 401 ? "GIT_TOKEN_REVOKED" : "GIT_SCOPE_REQUIRED",
                    provider,
                    requiredScopes: requiredGitScopesFor(provider, "workflow"),
                  }
                : {}),
            },
            status,
          );
        }
      })

      .post("/rpc/git/:provider/repos", zValidator("json", createGitRepoRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        const provider = c.req.param("provider");
        if (provider !== "github" && provider !== "gitlab") {
          return c.json({ error: "Unsupported git provider" }, 400);
        }
        if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
        const scopes = gitTokens.getAccountScopes
          ? await gitTokens.getAccountScopes(actor.userId, provider)
          : null;
        const missing = missingGitScopes(provider, scopes, "write");
        if (missing.length > 0) {
          return c.json(
            {
              error: `${provider === "github" ? "GitHub" : "GitLab"} repository permissions are required to create a repository.`,
              code: "GIT_SCOPE_REQUIRED",
              provider,
              requiredScopes: requiredGitScopesFor(provider, "workflow"),
              missingScopes: missing,
            },
            403,
          );
        }
        const token = await gitTokens.getAccessToken(actor.userId, provider);
        if (!token) {
          return c.json(
            {
              error: `No linked ${provider} OAuth account found`,
              code: "GIT_ACCOUNT_NOT_LINKED",
              provider,
              requiredScopes: requiredGitScopesFor(provider, "workflow"),
            },
            403,
          );
        }
        const body = c.req.valid("json");
        try {
          const repo = await userGitClient.createRepo(provider, token, body);
          return c.json({ repo }, 201);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes("(401)")
            ? 401
            : msg.includes("(403)")
              ? 403
              : msg.includes("(422)")
                ? 422
                : 502;
          const hint =
            status === 403 || status === 401
              ? ` Authorize ${provider === "github" ? "GitHub repository & workflow" : "GitLab API"} permissions to create, push, and deploy.`
              : "";
          return c.json(
            {
              error: `${msg}${hint}`,
              ...(status === 401 || status === 403
                ? {
                    code: status === 401 ? "GIT_TOKEN_REVOKED" : "GIT_SCOPE_REQUIRED",
                    provider,
                    requiredScopes: requiredGitScopesFor(provider, "workflow"),
                  }
                : {}),
            },
            status,
          );
        }
      })

      .post(
        "/rpc/git/:provider/stacks/:stackId/push",
        zValidator("json", pushStackGitRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);
          const provider = c.req.param("provider");
          if (provider !== "github" && provider !== "gitlab") {
            return c.json({ error: "Unsupported git provider" }, 400);
          }
          if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
          const stackId = c.req.param("stackId");
          const stack = await store.getStack(stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);
          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership || !canEditRole(membership.role)) {
            return c.json({ error: "Editor role required to push stack" }, 403);
          }
          const scopes = gitTokens.getAccountScopes
            ? await gitTokens.getAccountScopes(actor.userId, provider)
            : null;
          const missing = missingGitScopes(provider, scopes, "workflow");
          if (missing.length > 0) {
            return c.json(
              {
                error: `${provider === "github" ? "GitHub repository and workflow" : "GitLab API"} permissions are required to push stack files and CI workflows.`,
                code: "GIT_SCOPE_REQUIRED",
                provider,
                requiredScopes: requiredGitScopesFor(provider, "workflow"),
                missingScopes: missing,
              },
              403,
            );
          }
          const token = await gitTokens.getAccessToken(actor.userId, provider);
          if (!token) {
            return c.json(
              {
                error: `No linked ${provider} OAuth account found`,
                code: "GIT_ACCOUNT_NOT_LINKED",
                provider,
                requiredScopes: requiredGitScopesFor(provider, "workflow"),
              },
              403,
            );
          }
          const body = c.req.valid("json");
          try {
            const userFiles = userFilesStore ? await userFilesStore.get(stackId) : {};
            const pushed = await userGitClient.pushStackAndCi(provider, token, {
              repoFullName: body.repoFullName,
              ...(body.branch ? { branch: body.branch } : {}),
              ...(body.runner ? { runner: body.runner } : {}),
              stackName: stack.name,
              graph: stack.headGraph ?? emptyGraph(stack.name),
              userFiles,
            });
            // Best-effort: auto-sync saved workspace preview credentials (AWS_ROLE_ARN, CLOUDFLARE_DEFAULT_ACCOUNT_ID)
            // into the repository so second and subsequent stacks need zero manual setup.
            const syncedVariables: string[] = [];
            try {
              const previewEnv = await store.getWorkspaceEnvironment(stack.workspaceId, "preview");
              if (previewEnv?.oidcRoleArn) {
                await userGitClient.upsertRepoVariable(provider, token, {
                  repoFullName: body.repoFullName,
                  name: "AWS_ROLE_ARN",
                  value: previewEnv.oidcRoleArn,
                });
                syncedVariables.push("AWS_ROLE_ARN");
              }
              if (previewEnv?.cloudflareAccountId) {
                await userGitClient.upsertRepoVariable(provider, token, {
                  repoFullName: body.repoFullName,
                  name: "CLOUDFLARE_DEFAULT_ACCOUNT_ID",
                  value: previewEnv.cloudflareAccountId,
                });
                syncedVariables.push("CLOUDFLARE_DEFAULT_ACCOUNT_ID");
              }
            } catch {
              // Non-fatal: user can still configure or retry in Step 2.
            }
            return c.json({ ...pushed, syncedVariables });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const status = msg.includes("(401)")
              ? 401
              : msg.includes("(403)")
                ? 403
                : msg.includes("(404)")
                  ? 404
                  : msg.includes("(422)")
                    ? 422
                    : 502;
            return c.json(
              {
                error: msg,
                ...(status === 401 || status === 403
                  ? {
                      code: status === 401 ? "GIT_TOKEN_REVOKED" : "GIT_SCOPE_REQUIRED",
                      provider,
                      requiredScopes: requiredGitScopesFor(provider, "workflow"),
                    }
                  : {}),
              },
              status,
            );
          }
        },
      )

      .get("/rpc/git/:provider/stacks/:stackId/cloud-access", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        const provider = c.req.param("provider");
        if (provider !== "github" && provider !== "gitlab") {
          return c.json({ error: "Unsupported git provider" }, 400);
        }
        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const repoFullName = (c.req.query("repoFullName") ?? "").trim();
        const [owner = ""] = repoFullName.split("/");
        const branch = (c.req.query("branch") ?? "main").trim() || "main";
        const region =
          (c.req.query("region") ?? stack.headGraph?.app.region ?? "eu-west-1").trim() ||
          "eu-west-1";
        const previewEnv = await store.getWorkspaceEnvironment(stack.workspaceId, "preview");

        let repoAwsRoleArn: string | null = null;
        let repoCloudflareAccountId: string | null = null;
        let repoHasCloudflareToken = false;
        if (repoFullName && gitTokens) {
          const token = await gitTokens.getAccessToken(actor.userId, provider);
          if (token) {
            try {
              repoAwsRoleArn = await userGitClient.getRepoVariable(provider, token, {
                repoFullName,
                name: "AWS_ROLE_ARN",
              });
            } catch {
              repoAwsRoleArn = null;
            }
            try {
              repoCloudflareAccountId = await userGitClient.getRepoVariable(provider, token, {
                repoFullName,
                name: "CLOUDFLARE_DEFAULT_ACCOUNT_ID",
              });
            } catch {
              repoCloudflareAccountId = null;
            }
            try {
              repoHasCloudflareToken = await userGitClient.hasRepoSecret(provider, token, {
                repoFullName,
                name: "CLOUDFLARE_API_TOKEN",
              });
            } catch {
              repoHasCloudflareToken = false;
            }
          }
        }

        const cfnS3Base = (
          options.cfnTemplateS3BaseUrl ??
          "https://ezzo-low-cfn-templates.s3.eu-west-1.amazonaws.com/v1"
        ).replace(/\/+$/, "");
        const isGitLab = provider === "gitlab";
        const roleName = owner
          ? `${isGitLab ? "ezzo-low-gitlab" : "ezzo-low-deploy"}-${owner}`.slice(0, 64)
          : isGitLab
            ? "ezzo-low-gitlab"
            : "ezzo-low-deploy";
        const cfnTemplateUrl = owner
          ? isGitLab
            ? `${cfnS3Base}/gitlab-oidc-role.json`
            : `${cfnS3Base}/github-oidc-role.json`
          : undefined;
        const ownerParamKey = isGitLab ? "param_GitLabNamespace" : "param_GitHubOwner";
        const awsQuickCreateUrl = cfnTemplateUrl
          ? `https://console.aws.amazon.com/cloudformation/home?region=${encodeURIComponent(region)}#/stacks/quickcreate?templateURL=${encodeURIComponent(cfnTemplateUrl)}&stackName=${encodeURIComponent(roleName)}&${ownerParamKey}=${encodeURIComponent(owner)}&param_Branch=${encodeURIComponent(branch)}&param_RoleName=${encodeURIComponent(roleName)}`
          : undefined;

        return c.json({
          provider,
          awsRoleArn: repoAwsRoleArn ?? previewEnv?.oidcRoleArn ?? null,
          awsAccountId: previewEnv?.awsAccountId ?? null,
          cloudflareAccountId: repoCloudflareAccountId ?? previewEnv?.cloudflareAccountId ?? null,
          repoAwsRoleArn,
          repoCloudflareAccountId,
          repoHasCloudflareToken,
          roleName,
          ...(cfnTemplateUrl ? { cfnTemplateUrl } : {}),
          ...(awsQuickCreateUrl ? { awsQuickCreateUrl } : {}),
        });
      })

      .put(
        "/rpc/git/:provider/stacks/:stackId/cloud-access",
        zValidator(
          "json",
          z.object({
            repoFullName: z.string().min(3).max(200),
            awsRoleArn: z
              .string()
              .regex(/^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]+$/)
              .optional(),
            awsAccountId: z
              .string()
              .regex(/^\d{12}$/)
              .optional(),
            cloudflareAccountId: z
              .string()
              .regex(/^[a-f0-9]{32}$/i)
              .optional(),
          }),
        ),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);
          const provider = c.req.param("provider");
          if (provider !== "github" && provider !== "gitlab") {
            return c.json({ error: "Unsupported git provider" }, 400);
          }
          if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
          const stackId = c.req.param("stackId");
          const stack = await store.getStack(stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);
          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership) return c.json({ error: "Forbidden" }, 403);

          const body = c.req.valid("json");
          const [owner = ""] = body.repoFullName.split("/");
          const isGitLab = provider === "gitlab";
          const roleName = `${isGitLab ? "ezzo-low-gitlab" : "ezzo-low-deploy"}-${owner}`.slice(
            0,
            64,
          );
          const resolvedRoleArn =
            body.awsRoleArn ??
            (body.awsAccountId && owner
              ? `arn:aws:iam::${body.awsAccountId}:role/${roleName}`
              : undefined);
          const resolvedAccountId =
            body.awsAccountId ?? resolvedRoleArn?.match(/^arn:aws:iam::(\d{12}):role\//)?.[1];

          const token = await gitTokens.getAccessToken(actor.userId, provider);
          if (!token) {
            return c.json(
              {
                error: `No linked ${provider} OAuth account found`,
                code: "GIT_ACCOUNT_NOT_LINKED",
                provider,
                requiredScopes: requiredGitScopesFor(provider, "write"),
              },
              403,
            );
          }

          if (resolvedRoleArn) {
            await userGitClient.upsertRepoVariable(provider, token, {
              repoFullName: body.repoFullName,
              name: "AWS_ROLE_ARN",
              value: resolvedRoleArn,
            });
          }
          if (body.cloudflareAccountId) {
            await userGitClient.upsertRepoVariable(provider, token, {
              repoFullName: body.repoFullName,
              name: "CLOUDFLARE_DEFAULT_ACCOUNT_ID",
              value: body.cloudflareAccountId,
            });
          }

          const existingEnv = await store.getWorkspaceEnvironment(stack.workspaceId, "preview");
          const nextAwsAccountId = resolvedAccountId ?? existingEnv?.awsAccountId;
          const nextOidcRoleArn = resolvedRoleArn ?? existingEnv?.oidcRoleArn;
          const nextCfAccountId = body.cloudflareAccountId ?? existingEnv?.cloudflareAccountId;
          if (nextAwsAccountId || nextOidcRoleArn || nextCfAccountId) {
            await store.upsertWorkspaceEnvironment({
              workspaceId: stack.workspaceId,
              stage: "preview",
              ...(nextAwsAccountId ? { awsAccountId: nextAwsAccountId } : {}),
              ...(nextOidcRoleArn ? { oidcRoleArn: nextOidcRoleArn } : {}),
              ...(nextCfAccountId ? { cloudflareAccountId: nextCfAccountId } : {}),
              minDeployRole: existingEnv?.minDeployRole ?? "builder",
              updatedBy: actor.userId,
            });
          }

          return c.json({
            provider,
            awsRoleArn: nextOidcRoleArn ?? null,
            awsAccountId: nextAwsAccountId ?? null,
            cloudflareAccountId: nextCfAccountId ?? null,
            repoAwsRoleArn: resolvedRoleArn ?? null,
            repoCloudflareAccountId: body.cloudflareAccountId ?? null,
            roleName,
          });
        },
      )

      .get("/rpc/git/github/stacks/:stackId/secret-key", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);
        const repoFullName = (c.req.query("repoFullName") ?? "").trim();
        if (!repoFullName.includes("/")) return c.json({ error: "Invalid repoFullName" }, 400);
        const token = await gitTokens.getAccessToken(actor.userId, "github");
        if (!token) {
          return c.json(
            {
              error: "No linked github OAuth account found",
              code: "GIT_ACCOUNT_NOT_LINKED",
              provider: "github",
              requiredScopes: requiredGitScopesFor("github", "write"),
            },
            403,
          );
        }
        const pub = await userGitClient.getGitHubSecretPublicKey(token, repoFullName);
        return c.json(pub);
      })

      .put(
        "/rpc/git/github/stacks/:stackId/secret",
        zValidator(
          "json",
          z.object({
            repoFullName: z.string().min(3).max(200),
            name: z.enum(["CLOUDFLARE_API_TOKEN", "VERCEL_API_TOKEN"]),
            encryptedValue: z.string().min(16).max(8192),
            keyId: z.string().min(1).max(128),
          }),
        ),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);
          if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
          const stackId = c.req.param("stackId");
          const stack = await store.getStack(stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);
          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership) return c.json({ error: "Forbidden" }, 403);
          const token = await gitTokens.getAccessToken(actor.userId, "github");
          if (!token) {
            return c.json(
              {
                error: "No linked github OAuth account found",
                code: "GIT_ACCOUNT_NOT_LINKED",
                provider: "github",
                requiredScopes: requiredGitScopesFor("github", "write"),
              },
              403,
            );
          }
          const body = c.req.valid("json");
          await userGitClient.putGitHubEncryptedSecret(token, body);
          return c.json({ ok: true, name: body.name });
        },
      )

      .post(
        "/rpc/git/:provider/stacks/:stackId/deploy",
        zValidator("json", triggerGitDeployRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);
          const provider = c.req.param("provider");
          if (provider !== "github" && provider !== "gitlab") {
            return c.json({ error: "Unsupported git provider" }, 400);
          }
          if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
          const stackId = c.req.param("stackId");
          const stack = await store.getStack(stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);
          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership) return c.json({ error: "Forbidden" }, 403);
          const body = c.req.valid("json");
          const envConfig = await store.getWorkspaceEnvironment(stack.workspaceId, body.stage);
          const minRole = envConfig?.minDeployRole ?? defaultMinDeployRoleForStage(body.stage);
          if (ROLE_RANK[membership.role] < ROLE_RANK[minRole]) {
            return c.json(
              { error: `Role "${minRole}" or higher required to deploy ${body.stage}` },
              403,
            );
          }
          const scopes = gitTokens.getAccountScopes
            ? await gitTokens.getAccountScopes(actor.userId, provider)
            : null;
          const action: GitRepoAction = "workflow";
          const missing = missingGitScopes(provider, scopes, action);
          if (missing.length > 0) {
            return c.json(
              {
                error: `${provider === "github" ? "GitHub repository and workflow" : "GitLab API"} permissions are required to trigger deployment workflows.`,
                code: "GIT_SCOPE_REQUIRED",
                provider,
                requiredScopes: requiredGitScopesFor(provider, "workflow"),
                missingScopes: missing,
              },
              403,
            );
          }
          const token = await gitTokens.getAccessToken(actor.userId, provider);
          if (!token) {
            return c.json(
              {
                error: `No linked ${provider} OAuth account found`,
                code: "GIT_ACCOUNT_NOT_LINKED",
                provider,
                requiredScopes: requiredGitScopesFor(provider, "workflow"),
              },
              403,
            );
          }
          try {
            const triggered = await userGitClient.triggerPipeline(provider, token, {
              repoFullName: body.repoFullName,
              ref: body.ref,
              stage: body.stage,
              action: body.action,
            });
            return c.json(triggered);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const status = msg.includes("(401)")
              ? 401
              : msg.includes("(403)")
                ? 403
                : msg.includes("(404)")
                  ? 404
                  : 502;
            return c.json(
              {
                error: msg,
                ...(status === 401 || status === 403
                  ? {
                      code: status === 401 ? "GIT_TOKEN_REVOKED" : "GIT_SCOPE_REQUIRED",
                      provider,
                      requiredScopes: requiredGitScopesFor(provider, "workflow"),
                    }
                  : {}),
              },
              status,
            );
          }
        },
      )

      .get("/rpc/git/:provider/stacks/:stackId/runs", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        const provider = c.req.param("provider");
        if (provider !== "github" && provider !== "gitlab") {
          return c.json({ error: "Unsupported git provider" }, 400);
        }
        if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);
        const repoFullName = (c.req.query("repoFullName") ?? "").trim();
        const branch = (c.req.query("branch") ?? "main").trim() || "main";
        if (!repoFullName) return c.json({ run: null });
        const token = await gitTokens.getAccessToken(actor.userId, provider);
        if (!token) return c.json({ run: null });
        try {
          const run = await userGitClient.getLatestWorkflowRun(provider, token, {
            repoFullName,
            branch,
          });
          return c.json({ run });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes("(401)") ? 401 : msg.includes("(403)") ? 403 : 502;
          return c.json({ error: msg, run: null }, status);
        }
      })

      .get("/rpc/git/:provider/stacks/:stackId/run-logs", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        const provider = c.req.param("provider");
        if (provider !== "github" && provider !== "gitlab") {
          return c.json({ error: "Unsupported git provider" }, 400);
        }
        if (!gitTokens) return c.json({ error: "Git OAuth integration not configured" }, 503);
        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);
        const repoFullName = (c.req.query("repoFullName") ?? "").trim();
        const branch = (c.req.query("branch") ?? "main").trim() || "main";
        if (!repoFullName) return c.json({ logs: "" });
        const token = await gitTokens.getAccessToken(actor.userId, provider);
        if (!token) return c.json({ error: "No linked OAuth token", logs: "" }, 401);
        try {
          const result = await userGitClient.getLatestFailedRunLogs(provider, token, {
            repoFullName,
            branch,
          });
          return c.json(result);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes("(401)") ? 401 : msg.includes("(403)") ? 403 : 502;
          return c.json({ error: msg, logs: "" }, status);
        }
      })

      .post("/rpc/rooms/token", zValidator("json", roomTokenRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const { stackId, branch } = c.req.valid("json");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);

        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const entitlement = await store.getEntitlement(stack.orgId);
        if (
          !entitlement ||
          !isEntitledForCollab(entitlement.plan, entitlement.status, entitlement.graceUntil)
        ) {
          return c.json({ error: collabEntitlementError(entitlement) }, 402);
        }

        // Protected `main` is read-only for direct mutations; edits happen on `proposal:<id>` branches
        const isProtectedMain = stack.protectedMain && branch === "main";
        const role: RoomRole =
          !isProtectedMain && canEditRole(membership.role) ? "editor" : "viewer";
        const roomId = roomIdFor(stackId, branch);
        const exp = Math.floor(Date.now() / 1000) + ttl;

        const token = await signRoomToken(
          {
            sub: actor.userId,
            name: actor.name,
            ...(actor.color ? { color: actor.color } : {}),
            orgId: stack.orgId,
            roomId,
            role,
            exp,
          },
          roomSigningKey,
        );

        return c.json({ token, roomId, role, exp });
      })

      .get("/rpc/stacks/:stackId/threads", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);

        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const proposalId = c.req.query("proposalId");
        const threads = await store.listThreads(stackId, proposalId || undefined);
        return c.json({ threads });
      })

      .post("/rpc/stacks/:stackId/threads", zValidator("json", createThreadRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);

        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const entitlement = await store.getEntitlement(stack.orgId);
        if (
          !entitlement ||
          !isEntitledForCollab(entitlement.plan, entitlement.status, entitlement.graceUntil)
        ) {
          return c.json({ error: collabEntitlementError(entitlement) }, 402);
        }

        const body = c.req.valid("json");
        const thread = await store.createThread({
          stackId,
          ...(body.proposalId ? { proposalId: body.proposalId } : {}),
          authorId: actor.userId,
          authorName: actor.name,
          anchor: body.anchor,
          body: body.body,
        });

        await store.appendAuditLog({
          orgId: stack.orgId,
          actorId: actor.userId,
          action: "comment.thread_created",
          targetType: "comment_thread",
          targetId: thread.id,
          metadata: { stackId, anchorKind: body.anchor.kind },
        });

        const targetRoom = body.proposalId
          ? roomIdFor(stackId, `proposal:${body.proposalId}`)
          : stackId;
        await rooms.broadcast(targetRoom, {
          type: "comment.thread_created",
          payload: { stackId, thread },
          ts: Date.now(),
        });

        return c.json({ thread }, 201);
      })

      .post("/rpc/threads/:threadId/comments", zValidator("json", addCommentRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const threadId = c.req.param("threadId");
        const thread = await store.getThread(threadId);
        if (!thread) return c.json({ error: "Thread not found" }, 404);

        const stack = await store.getStack(thread.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);

        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const { body } = c.req.valid("json");
        const comment = await store.addComment({
          threadId,
          authorId: actor.userId,
          authorName: actor.name,
          body,
        });
        if (!comment) return c.json({ error: "Thread not found" }, 404);

        const targetRoom = thread.proposalId
          ? roomIdFor(thread.stackId, `proposal:${thread.proposalId}`)
          : thread.stackId;
        await rooms.broadcast(targetRoom, {
          type: "comment.created",
          payload: { stackId: thread.stackId, threadId, comment },
          ts: Date.now(),
        });

        return c.json({ comment }, 201);
      })

      .patch("/rpc/threads/:threadId", zValidator("json", updateThreadRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const threadId = c.req.param("threadId");
        const thread = await store.getThread(threadId);
        if (!thread) return c.json({ error: "Thread not found" }, 404);

        const stack = await store.getStack(thread.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);

        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const { status } = c.req.valid("json");
        const updated = await store.setThreadStatus(threadId, status);
        if (!updated) return c.json({ error: "Thread not found" }, 404);

        const targetRoom = thread.proposalId
          ? roomIdFor(thread.stackId, `proposal:${thread.proposalId}`)
          : thread.stackId;
        await rooms.broadcast(targetRoom, {
          type: "comment.thread_updated",
          payload: { stackId: thread.stackId, threadId, status },
          ts: Date.now(),
        });

        return c.json({ thread: updated });
      })

      .get("/rpc/stacks/:stackId/proposals", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);

        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const proposals = await store.listProposals(stackId);
        return c.json({ proposals });
      })

      .post(
        "/rpc/stacks/:stackId/proposals",
        zValidator("json", createProposalRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const stackId = c.req.param("stackId");
          const stack = await store.getStack(stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);

          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership || !canEditRole(membership.role)) {
            return c.json({ error: "Builder or higher role required to create proposals" }, 403);
          }

          const entitlement = await store.getEntitlement(stack.orgId);
          if (
            !entitlement ||
            !isEntitledForCollab(entitlement.plan, entitlement.status, entitlement.graceUntil)
          ) {
            return c.json({ error: collabEntitlementError(entitlement) }, 402);
          }

          const body = c.req.valid("json");
          const baseGraph = stack.headGraph ?? emptyGraph(stack.slug);
          const headGraph = body.headGraph ?? structuredClone(baseGraph);
          const headHash = await graphHash(headGraph);
          const impact = computeProposalImpact(baseGraph, headGraph);

          // Proposals start in `draft` purely inside Ezzo Cloud (no GitHub PR noise during live co-editing)
          const proposal = await store.createProposal({
            stackId,
            authorId: actor.userId,
            title: body.title,
            ...(body.description ? { description: body.description } : {}),
            ...(body.parentChallengeId ? { parentChallengeId: body.parentChallengeId } : {}),
            baseGraph,
            headGraph,
            headHash,
            impact,
          });

          await rooms.broadcast(stackId, {
            type: "proposal.created",
            payload: {
              stackId,
              proposalId: proposal.id,
              title: proposal.title,
              status: proposal.status,
            },
            ts: Date.now(),
          });

          return c.json({ proposal }, 201);
        },
      )

      .patch(
        "/rpc/proposals/:proposalId/snapshot",
        zValidator("json", updateProposalSnapshotRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const proposalId = c.req.param("proposalId");
          const proposal = await store.getProposal(proposalId);
          if (!proposal) return c.json({ error: "Proposal not found" }, 404);
          if (proposal.status === "merged" || proposal.status === "closed") {
            return c.json({ error: "Cannot edit a closed or merged proposal" }, 409);
          }

          const stack = await store.getStack(proposal.stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);
          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership || !canEditRole(membership.role)) {
            return c.json({ error: "Forbidden" }, 403);
          }

          const body = c.req.valid("json");
          const headHash = await graphHash(body.headGraph);
          const impact = computeProposalImpact(proposal.baseGraph, body.headGraph);
          const nextTitle = body.title ?? proposal.title;

          let githubPrNumber = proposal.githubPrNumber;
          if (
            proposal.status === "open" &&
            githubMirror &&
            stack.githubPrMirrorEnabled &&
            stack.githubRepoFullName
          ) {
            const synced = await githubMirror.syncPullRequest({
              repoFullName: stack.githubRepoFullName,
              branch: `ezzo/proposal-${proposal.id.slice(0, 8)}`,
              title: nextTitle,
              bodyMarkdown: formatImpactMarkdown(nextTitle, impact),
              ...(githubPrNumber ? { existingPrNumber: githubPrNumber } : {}),
              graph: body.headGraph,
            });
            githubPrNumber = synced.prNumber;
          }

          const updated = await store.updateProposal(proposalId, {
            headGraph: body.headGraph,
            headHash,
            impact,
            title: nextTitle,
            ...(body.description !== undefined ? { description: body.description } : {}),
            ...(githubPrNumber !== undefined ? { githubPrNumber } : {}),
          });

          await rooms.broadcast(roomIdFor(stack.id, `proposal:${proposalId}`), {
            type: "proposal.updated",
            payload: { stackId: stack.id, proposalId, headHash },
            ts: Date.now(),
          });

          return c.json({ proposal: updated });
        },
      )

      .post("/rpc/proposals/:proposalId/open", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const proposalId = c.req.param("proposalId");
        const proposal = await store.getProposal(proposalId);
        if (!proposal) return c.json({ error: "Proposal not found" }, 404);
        if (proposal.status !== "draft") {
          return c.json({ error: `Proposal is already ${proposal.status}` }, 409);
        }

        const stack = await store.getStack(proposal.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership || !canEditRole(membership.role)) {
          return c.json({ error: "Forbidden" }, 403);
        }

        const impact = computeProposalImpact(proposal.baseGraph, proposal.headGraph);
        let githubPrNumber = proposal.githubPrNumber;

        // Opt-in 1:1 GitHub PR mirror fires when transitioning `draft` -> `open`
        if (githubMirror && stack.githubPrMirrorEnabled && stack.githubRepoFullName) {
          const synced = await githubMirror.syncPullRequest({
            repoFullName: stack.githubRepoFullName,
            branch: `ezzo/proposal-${proposal.id.slice(0, 8)}`,
            title: proposal.title,
            bodyMarkdown: formatImpactMarkdown(proposal.title, impact),
            ...(githubPrNumber ? { existingPrNumber: githubPrNumber } : {}),
            graph: proposal.headGraph,
          });
          githubPrNumber = synced.prNumber;
        }

        const updated = await store.updateProposal(proposalId, {
          status: "open",
          impact,
          ...(githubPrNumber !== undefined ? { githubPrNumber } : {}),
        });

        await store.appendAuditLog({
          orgId: stack.orgId,
          actorId: actor.userId,
          action: "proposal.opened",
          targetType: "proposal",
          targetId: proposalId,
          metadata: { stackId: stack.id, githubPrNumber },
        });

        await rooms.broadcast(stack.id, {
          type: "proposal.opened",
          payload: { stackId: stack.id, proposalId, githubPrNumber },
          ts: Date.now(),
        });

        return c.json({ proposal: updated });
      })

      .post("/rpc/proposals/:proposalId/merge", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const proposalId = c.req.param("proposalId");
        const proposal = await store.getProposal(proposalId);
        if (!proposal) return c.json({ error: "Proposal not found" }, 404);
        if (proposal.status !== "open" && proposal.status !== "approved") {
          return c.json({ error: "Proposal must be open or approved to merge" }, 409);
        }

        const stack = await store.getStack(proposal.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership || !canApproveOrMerge(membership.role)) {
          return c.json({ error: "Architect, Admin, or Owner role required to merge" }, 403);
        }

        // Enforce server-side Quorum Policies before merging
        const entitlement = await store.getEntitlement(stack.orgId);
        const policy = entitlement?.policyDefaults ?? {
          minArchitectApprovals: 1,
          requireSecondPersonForSecurityWaiver: true,
          dismissStaleApprovals: true,
        };
        const [challenges, votes, orgMembers] = await Promise.all([
          store.listChallenges(proposalId),
          store.listVotes(proposalId),
          store.listMemberships(stack.orgId),
        ]);
        const rolesByUserId = new Map(orgMembers.map((m) => [m.userId, m.role]));
        const quorum = evaluateProposalQuorum({
          proposal,
          challenges,
          votes,
          rolesByUserId,
          policy,
        });
        if (!quorum.mergeable) {
          return c.json({ error: "Quorum requirements not met", quorum }, 412);
        }

        const currentMain = stack.headGraph ?? proposal.baseGraph;
        const mergeResult = threeWayMergeGraph(proposal.baseGraph, currentMain, proposal.headGraph);
        if (!mergeResult.ok || !mergeResult.merged) {
          return c.json(
            { error: "Merge conflicts detected", conflicts: mergeResult.conflicts },
            409,
          );
        }

        await store.updateStackHeadGraph(stack.id, mergeResult.merged);
        const mergedHash = await graphHash(mergeResult.merged);
        const updated = await store.updateProposal(proposalId, {
          status: "merged",
          headGraph: mergeResult.merged,
          headHash: mergedHash,
        });

        const adrSeq = await store.nextAdrSequence(stack.id);
        const adr = generateAdrMarkdown({
          sequenceNumber: adrSeq,
          proposal: updated ?? proposal,
          challenges,
          votes,
          mergedBy: actor.userId,
        });

        if (githubMirror && stack.githubRepoFullName && proposal.githubPrNumber) {
          await githubMirror.mergePullRequest({
            repoFullName: stack.githubRepoFullName,
            prNumber: proposal.githubPrNumber,
          });
        }

        await store.appendAuditLog({
          orgId: stack.orgId,
          actorId: actor.userId,
          action: "proposal.merged",
          targetType: "proposal",
          targetId: proposalId,
          metadata: {
            stackId: stack.id,
            mergedHash,
            adrPath: adr.path,
            githubPrNumber: proposal.githubPrNumber,
          },
        });

        await rooms.broadcast(stack.id, {
          type: "proposal.merged",
          payload: { stackId: stack.id, proposalId, mergedHash, adrPath: adr.path },
          ts: Date.now(),
        });

        return c.json({ proposal: updated, mergedGraph: mergeResult.merged, adr });
      })

      .get("/rpc/proposals/:proposalId/challenges", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const proposalId = c.req.param("proposalId");
        const proposal = await store.getProposal(proposalId);
        if (!proposal) return c.json({ error: "Proposal not found" }, 404);
        const stack = await store.getStack(proposal.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const challenges = await store.listChallenges(proposalId);
        return c.json({ challenges });
      })

      .post(
        "/rpc/proposals/:proposalId/challenges",
        zValidator("json", createChallengeRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const proposalId = c.req.param("proposalId");
          const proposal = await store.getProposal(proposalId);
          if (!proposal) return c.json({ error: "Proposal not found" }, 404);
          const stack = await store.getStack(proposal.stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);
          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership) return c.json({ error: "Forbidden" }, 403);

          const body = c.req.valid("json");
          const challenge = await store.createChallenge({
            stackId: stack.id,
            proposalId,
            authorId: actor.userId,
            lens: body.lens,
            severity: body.severity,
            summary: body.summary,
            ...(body.anchor ? { anchor: body.anchor } : {}),
          });

          await store.appendAuditLog({
            orgId: stack.orgId,
            actorId: actor.userId,
            action: "challenge.created",
            targetType: "challenge",
            targetId: challenge.id,
            metadata: { proposalId, lens: body.lens, severity: body.severity },
          });

          await rooms.broadcast(roomIdFor(stack.id, `proposal:${proposalId}`), {
            type: "challenge.created",
            payload: { stackId: stack.id, proposalId, challenge },
            ts: Date.now(),
          });

          return c.json({ challenge }, 201);
        },
      )

      .post(
        "/rpc/challenges/:challengeId/counter-proposal",
        zValidator("json", createCounterProposalRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const challengeId = c.req.param("challengeId");
          const challenge = await store.getChallenge(challengeId);
          if (!challenge) return c.json({ error: "Challenge not found" }, 404);
          const original = await store.getProposal(challenge.proposalId);
          if (!original) return c.json({ error: "Original proposal not found" }, 404);
          const stack = await store.getStack(challenge.stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);
          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership) return c.json({ error: "Forbidden" }, 403);

          const body = c.req.valid("json");
          const headHash = await graphHash(body.headGraph);
          const impact = computeProposalImpact(original.baseGraph, body.headGraph);
          const counterProposal = await store.createProposal({
            stackId: stack.id,
            authorId: actor.userId,
            title: body.title,
            ...(body.description ? { description: body.description } : {}),
            parentChallengeId: challengeId,
            baseGraph: original.baseGraph,
            headGraph: body.headGraph,
            headHash,
            impact,
          });

          await store.updateChallenge(challengeId, { status: "counter_proposed" });
          const comparison = compareCounterProposal(original, counterProposal);

          await rooms.broadcast(roomIdFor(stack.id, `proposal:${original.id}`), {
            type: "challenge.counter_proposed",
            payload: {
              stackId: stack.id,
              challengeId,
              counterProposalId: counterProposal.id,
              comparison,
            },
            ts: Date.now(),
          });

          return c.json({ counterProposal, comparison }, 201);
        },
      )

      .patch(
        "/rpc/challenges/:challengeId",
        zValidator("json", updateChallengeRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const challengeId = c.req.param("challengeId");
          const challenge = await store.getChallenge(challengeId);
          if (!challenge) return c.json({ error: "Challenge not found" }, 404);
          const stack = await store.getStack(challenge.stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);
          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership) return c.json({ error: "Forbidden" }, 403);

          const body = c.req.valid("json");
          if (body.status === "risk_accepted" && !canApproveOrMerge(membership.role)) {
            return c.json(
              { error: "Architect, Admin, or Owner role required to accept risk" },
              403,
            );
          }
          if (
            body.status === "verified" &&
            challenge.authorId !== actor.userId &&
            !canApproveOrMerge(membership.role)
          ) {
            return c.json(
              { error: "Only the challenger or an Architect+ can verify resolution" },
              403,
            );
          }

          const updated = await store.updateChallenge(challengeId, {
            status: body.status,
            ...(body.resolutionNote !== undefined ? { resolutionNote: body.resolutionNote } : {}),
          });

          await rooms.broadcast(roomIdFor(stack.id, `proposal:${challenge.proposalId}`), {
            type: "challenge.updated",
            payload: { stackId: stack.id, challengeId, status: body.status },
            ts: Date.now(),
          });

          return c.json({ challenge: updated });
        },
      )

      .post("/rpc/proposals/:proposalId/votes", zValidator("json", castVoteRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const proposalId = c.req.param("proposalId");
        const proposal = await store.getProposal(proposalId);
        if (!proposal) return c.json({ error: "Proposal not found" }, 404);
        const stack = await store.getStack(proposal.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const body = c.req.valid("json");
        const vote = await store.upsertVote({
          proposalId,
          userId: actor.userId,
          ballot: body.ballot,
          rationale: body.rationale,
          evaluatedHeadHash: proposal.headHash,
        });

        const entitlement = await store.getEntitlement(stack.orgId);
        const policy = entitlement?.policyDefaults ?? {
          minArchitectApprovals: 1,
          requireSecondPersonForSecurityWaiver: true,
          dismissStaleApprovals: true,
        };
        const [challenges, votes, orgMembers] = await Promise.all([
          store.listChallenges(proposalId),
          store.listVotes(proposalId),
          store.listMemberships(stack.orgId),
        ]);
        const rolesByUserId = new Map(orgMembers.map((m) => [m.userId, m.role]));
        const quorum = evaluateProposalQuorum({
          proposal,
          challenges,
          votes,
          rolesByUserId,
          policy,
        });

        await rooms.broadcast(roomIdFor(stack.id, `proposal:${proposalId}`), {
          type: "vote.cast",
          payload: {
            stackId: stack.id,
            proposalId,
            userId: actor.userId,
            ballot: body.ballot,
            quorum,
          },
          ts: Date.now(),
        });

        return c.json({ vote, quorum }, 201);
      })

      .get("/rpc/proposals/:proposalId/quorum", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const proposalId = c.req.param("proposalId");
        const proposal = await store.getProposal(proposalId);
        if (!proposal) return c.json({ error: "Proposal not found" }, 404);
        const stack = await store.getStack(proposal.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const entitlement = await store.getEntitlement(stack.orgId);
        const policy = entitlement?.policyDefaults ?? {
          minArchitectApprovals: 1,
          requireSecondPersonForSecurityWaiver: true,
          dismissStaleApprovals: true,
        };
        const [challenges, votes, orgMembers] = await Promise.all([
          store.listChallenges(proposalId),
          store.listVotes(proposalId),
          store.listMemberships(stack.orgId),
        ]);
        const rolesByUserId = new Map(orgMembers.map((m) => [m.userId, m.role]));
        const quorum = evaluateProposalQuorum({
          proposal,
          challenges,
          votes,
          rolesByUserId,
          policy,
        });

        return c.json({ quorum });
      })

      .put(
        "/rpc/stacks/:stackId/environments/:stage",
        zValidator("json", upsertEnvironmentRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const stackId = c.req.param("stackId");
          const stage = c.req.param("stage");
          const stack = await store.getStack(stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);

          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership || !canAdminOrg(membership.role)) {
            return c.json(
              { error: "Owner or Admin role required to bind cloud accounts to an environment" },
              403,
            );
          }

          const body = c.req.valid("json");
          const envRecord = await store.upsertWorkspaceEnvironment({
            workspaceId: stack.workspaceId,
            stage,
            ...(body.awsAccountId ? { awsAccountId: body.awsAccountId } : {}),
            ...(body.oidcRoleArn ? { oidcRoleArn: body.oidcRoleArn } : {}),
            ...(body.cloudflareAccountId ? { cloudflareAccountId: body.cloudflareAccountId } : {}),
            minDeployRole: body.minDeployRole ?? defaultMinDeployRoleForStage(stage),
            updatedBy: actor.userId,
          });

          await store.appendAuditLog({
            orgId: stack.orgId,
            actorId: actor.userId,
            action: "environment.updated",
            targetType: "workspace_environment",
            targetId: `${stack.workspaceId}:${stage}`,
            metadata: {
              awsAccountId: body.awsAccountId,
              cloudflareAccountId: body.cloudflareAccountId,
              minDeployRole: envRecord.minDeployRole,
            },
          });

          return c.json({ environment: envRecord });
        },
      )

      .get("/rpc/stacks/:stackId/environments/:stage", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const stackId = c.req.param("stackId");
        const stage = c.req.param("stage");
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);

        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const [environment, activeLock] = await Promise.all([
          store.getWorkspaceEnvironment(stack.workspaceId, stage),
          store.getDeployLock(stackId, stage),
        ]);
        return c.json({ environment, activeLock });
      })

      .post(
        "/rpc/stacks/:stackId/deploys/acquire",
        zValidator("json", acquireDeployRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const stackId = c.req.param("stackId");
          const stack = await store.getStack(stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);

          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership) return c.json({ error: "Forbidden" }, 403);

          const entitlement = await store.getEntitlement(stack.orgId);
          if (
            !entitlement ||
            !isEntitledForCollab(entitlement.plan, entitlement.status, entitlement.graceUntil)
          ) {
            return c.json({ error: collabEntitlementError(entitlement) }, 402);
          }

          const body = c.req.valid("json");
          const envConfig = await store.getWorkspaceEnvironment(stack.workspaceId, body.stage);
          const minRole = envConfig?.minDeployRole ?? defaultMinDeployRoleForStage(body.stage);

          if (ROLE_RANK[membership.role] < ROLE_RANK[minRole]) {
            return c.json(
              {
                error: `Role "${minRole}" or higher is required to deploy stage "${body.stage}" (your role: "${membership.role}")`,
              },
              403,
            );
          }

          // Enforce Workspace Cloud Account Pinning for local CLI / `sst dev` callers
          if (
            envConfig?.awsAccountId &&
            body.callerAwsAccountId &&
            body.callerAwsAccountId !== envConfig.awsAccountId
          ) {
            return c.json(
              {
                error: `Workspace stage "${body.stage}" is pinned to AWS account ${envConfig.awsAccountId}, but your profile is authenticated to ${body.callerAwsAccountId}`,
              },
              403,
            );
          }
          if (
            envConfig?.cloudflareAccountId &&
            body.callerCloudflareAccountId &&
            body.callerCloudflareAccountId.toLowerCase() !==
              envConfig.cloudflareAccountId.toLowerCase()
          ) {
            return c.json(
              {
                error: `Workspace stage "${body.stage}" is pinned to Cloudflare account ${envConfig.cloudflareAccountId}, but your token targets ${body.callerCloudflareAccountId}`,
              },
              403,
            );
          }

          const runId = body.runId ?? crypto.randomUUID();
          const hash =
            body.graphHash ?? (stack.headGraph ? await graphHash(stack.headGraph) : "unknown");
          const result = await store.acquireDeployLock({
            stackId,
            stage: body.stage,
            holderUserId: actor.userId,
            holderName: actor.name,
            runId,
            graphHash: hash,
            ttlSeconds: body.ttlSeconds,
          });

          if (!result.acquired) {
            return c.json(
              {
                error: `${result.existing.holderName} is already deploying stage "${body.stage}"`,
                lock: result.existing,
              },
              409,
            );
          }

          await store.appendAuditLog({
            orgId: stack.orgId,
            actorId: actor.userId,
            action: "deploy.started",
            targetType: "stack",
            targetId: stackId,
            metadata: { stage: body.stage, runId, graphHash: hash },
          });

          await rooms.broadcast(stackId, {
            type: "deploy.started",
            payload: { stackId, lock: result.lock },
            ts: Date.now(),
          });

          return c.json({ lock: result.lock, environment: envConfig }, 201);
        },
      )

      .post(
        "/rpc/stacks/:stackId/deploys/release",
        zValidator("json", releaseDeployRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const stackId = c.req.param("stackId");
          const stack = await store.getStack(stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);

          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership) return c.json({ error: "Forbidden" }, 403);

          const body = c.req.valid("json");
          const existing = await store.getDeployLock(stackId, body.stage);
          if (!existing) {
            return c.json({ ok: true, released: false });
          }

          // Only the lock holder or an Admin/Owner can release an active deploy lock
          if (existing.holderUserId !== actor.userId && !canAdminOrg(membership.role)) {
            return c.json(
              { error: "Only the deploy holder or an Admin/Owner can release this deploy lock" },
              403,
            );
          }

          const released = await store.releaseDeployLock(stackId, body.stage, body.runId);
          if (released) {
            await store.appendAuditLog({
              orgId: stack.orgId,
              actorId: actor.userId,
              action: "deploy.finished",
              targetType: "stack",
              targetId: stackId,
              metadata: { stage: body.stage, runId: existing.runId, outcome: body.outcome },
            });
            await rooms.broadcast(stackId, {
              type: "deploy.finished",
              payload: { stackId, stage: body.stage, runId: existing.runId, outcome: body.outcome },
              ts: Date.now(),
            });
          }

          return c.json({ ok: true, released });
        },
      )

      .get("/rpc/orgs/:orgId/billing", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const orgId = await resolveBillingOrgId(c.req.param("orgId"), actor);
        if (!orgId) return c.json({ error: "Forbidden" }, 403);
        const membership = await store.getMembership(orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const entitlement = await store.getEntitlement(orgId);
        const status = entitlement?.status ?? "active";
        const trialEndsAt = entitlement?.graceUntil ?? null;
        return c.json({
          orgId,
          plan: entitlement?.plan ?? "free",
          status,
          seatLimit: entitlement?.seatLimit ?? 1,
          trialEndsAt,
          trialExpired: isTrialExpired(status, trialEndsAt),
          hasStripeCustomer: Boolean(entitlement?.stripeCustomerId),
          hasSubscription: Boolean(entitlement?.stripeSubscriptionId),
          billingConfigured: Boolean(billing),
        });
      })

      .post(
        "/rpc/orgs/:orgId/billing/redeem-voucher",
        zValidator("json", redeemVoucherRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);
          if (!billing) return c.json({ error: "Stripe billing is not configured" }, 503);

          const orgId = await resolveBillingOrgId(c.req.param("orgId"), actor);
          if (!orgId) return c.json({ error: "Forbidden" }, 403);
          const membership = await store.getMembership(orgId, actor.userId);
          if (!membership || !canAdminOrg(membership.role)) {
            return c.json({ error: "Admin or Owner role required to redeem vouchers" }, 403);
          }

          const { code: rawCode } = c.req.valid("json");
          const code = normalizeVoucherCode(rawCode);
          if (!code) return c.json({ error: REDEEM_MESSAGES.unknown }, 400);

          const entitlement = await store.getEntitlement(orgId);
          if (!entitlement?.stripeSubscriptionId || !entitlement.stripeCustomerId) {
            return c.json(
              {
                error:
                  "No active subscription yet — enter this voucher code directly on the Stripe Checkout page when upgrading.",
              },
              412,
            );
          }
          if (entitlement.status === "canceled") {
            return c.json(
              {
                error:
                  "Your subscription is canceled — enter this voucher code on Stripe Checkout when resubscribing.",
              },
              412,
            );
          }

          const [foundPromos, subscription] = await Promise.all([
            billing.listPromotionCodes({ code, active: true, limit: 1 }),
            billing.retrieveSubscription(entitlement.stripeSubscriptionId),
          ]);
          const promo = foundPromos[0];
          const refusal = promo
            ? judgeRedemption(
                {
                  active: promo.active,
                  customerId: extractPromoCustomerId(promo),
                  maxRedemptions: promo.max_redemptions,
                  timesRedeemed: promo.times_redeemed,
                  expiresAt: promo.expires_at,
                },
                {
                  customerId: entitlement.stripeCustomerId,
                  hasDiscount: (subscription.discounts?.length ?? 0) > 0,
                  nowSeconds: Math.floor(Date.now() / 1000),
                },
              )
            : "unknown";
          if (!promo || refusal) {
            const status = refusal === "used_up" || refusal === "already_discounted" ? 409 : 404;
            return c.json({ error: REDEEM_MESSAGES[refusal ?? "unknown"] }, status);
          }

          await billing.applyPromotionCodeToSubscription(
            entitlement.stripeSubscriptionId,
            promo.id,
          );
          const coupon =
            promo.coupon && typeof promo.coupon === "object"
              ? promo.coupon
              : promo.promotion?.coupon && typeof promo.promotion.coupon === "object"
                ? promo.promotion.coupon
                : null;
          const label = coupon ? describeDiscount(coupon) : "Discount applied";

          await store.appendAuditLog({
            orgId,
            actorId: actor.userId,
            action: "billing.voucher_redeemed",
            targetType: "promotion_code",
            targetId: promo.id,
            metadata: { code: promo.code, label },
          });

          return c.json({ ok: true, code: promo.code, label });
        },
      )

      .post(
        "/rpc/orgs/:orgId/billing/checkout",
        zValidator("json", billingCheckoutRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);
          if (!billing) return c.json({ error: "Stripe billing is not configured" }, 503);

          const orgId = await resolveBillingOrgId(c.req.param("orgId"), actor);
          if (!orgId) return c.json({ error: "Forbidden" }, 403);
          const membership = await store.getMembership(orgId, actor.userId);
          if (!membership || !canAdminOrg(membership.role)) {
            return c.json({ error: "Admin or Owner role required to manage billing" }, 403);
          }

          const body = c.req.valid("json");
          const entitlement = await store.getEntitlement(orgId);
          const session = await billing.createCheckoutSession({
            orgId,
            plan: body.plan,
            seats: body.seats,
            successUrl: body.successUrl,
            cancelUrl: body.cancelUrl,
            ...(entitlement?.stripeCustomerId ? { customerId: entitlement.stripeCustomerId } : {}),
          });
          return c.json(session, 201);
        },
      )

      .post(
        "/rpc/orgs/:orgId/billing/portal",
        zValidator("json", billingPortalRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);
          if (!billing) return c.json({ error: "Stripe billing is not configured" }, 503);

          const orgId = await resolveBillingOrgId(c.req.param("orgId"), actor);
          if (!orgId) return c.json({ error: "Forbidden" }, 403);
          const membership = await store.getMembership(orgId, actor.userId);
          if (!membership || !canAdminOrg(membership.role)) {
            return c.json({ error: "Admin or Owner role required to manage billing" }, 403);
          }

          const entitlement = await store.getEntitlement(orgId);
          if (!entitlement?.stripeCustomerId) {
            return c.json({ error: "No active Stripe customer found for this organization" }, 404);
          }

          const body = c.req.valid("json");
          const session = await billing.createPortalSession({
            customerId: entitlement.stripeCustomerId,
            returnUrl: body.returnUrl,
          });
          return c.json(session);
        },
      )

      .post("/rpc/sandboxes/start", zValidator("json", sandboxStartRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        if (!sandbox) return c.json({ error: "Remote preview sandboxes are not configured" }, 503);

        const body = c.req.valid("json");
        const stackId = body.workspaceKey.split(":")[0]!;
        const stack = await store.getStack(stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);

        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const entitlement = await store.getEntitlement(stack.orgId);
        if (
          !entitlement ||
          !isEntitledForCollab(entitlement.plan, entitlement.status, entitlement.graceUntil)
        ) {
          return c.json(
            {
              error: collabEntitlementError(
                entitlement,
                "Active Team or Enterprise subscription required for SSR previews",
              ),
            },
            402,
          );
        }

        const prevSessionId = activeSandboxByUser.get(actor.userId);
        const session = await sandbox.start({
          workspaceKey: body.workspaceKey,
          files: body.files,
          orgId: stack.orgId,
          userId: actor.userId,
          stackId,
        });
        // Guardrail: max 1 active preview sandbox per user (stop previous only if switching to a different site)
        if (prevSessionId && prevSessionId !== session.sessionId) {
          await sandbox.stop(prevSessionId).catch(() => {});
        }
        activeSandboxByUser.set(actor.userId, session.sessionId);

        await store.appendAuditLog({
          orgId: stack.orgId,
          actorId: actor.userId,
          action: "sandbox.started",
          targetType: "sandbox",
          targetId: session.sessionId,
          metadata: { stackId, workspaceKey: body.workspaceKey, previewUrl: session.previewUrl },
        });

        return c.json(session, 201);
      })

      .post("/rpc/sandboxes/:sessionId/heartbeat", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        if (!sandbox) return c.json({ error: "Remote preview sandboxes are not configured" }, 503);

        const sessionId = c.req.param("sessionId");
        if (!sandbox.heartbeat) return c.json({ ok: true, remainingMs: 20 * 60 * 1000 });
        try {
          const result = await sandbox.heartbeat(sessionId);
          return c.json({ ok: true, ...result });
        } catch (err) {
          if (activeSandboxByUser.get(actor.userId) === sessionId) {
            activeSandboxByUser.delete(actor.userId);
          }
          return c.json({ error: err instanceof Error ? err.message : "Preview expired" }, 410);
        }
      })

      .patch(
        "/rpc/sandboxes/:sessionId/files",
        zValidator("json", sandboxUpdateRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);
          if (!sandbox)
            return c.json({ error: "Remote preview sandboxes are not configured" }, 503);

          const sessionId = c.req.param("sessionId");
          const body = c.req.valid("json");
          await sandbox.updateFiles({
            sessionId,
            changed: body.changed,
            removed: body.removed,
          });
          return c.json({ ok: true });
        },
      )

      .get("/rpc/sandboxes/:sessionId/logs", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        if (!sandbox) return c.json({ error: "Remote preview sandboxes are not configured" }, 503);

        const sessionId = c.req.param("sessionId");
        const since = Number(c.req.query("since") ?? "0") || 0;
        if (!sandbox.getLogs) return c.json({ status: "running", seq: since, entries: [] });
        const data = await sandbox.getLogs(sessionId, since);
        return c.json(data);
      })

      .delete("/rpc/sandboxes/:sessionId", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);
        if (!sandbox) return c.json({ error: "Remote preview sandboxes are not configured" }, 503);

        const sessionId = c.req.param("sessionId");
        if (activeSandboxByUser.get(actor.userId) === sessionId) {
          activeSandboxByUser.delete(actor.userId);
        }
        await sandbox.stop(sessionId);
        return c.json({ ok: true });
      })

      .get("/rpc/proposals/:proposalId/polls", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const proposalId = c.req.param("proposalId");
        const proposal = await store.getProposal(proposalId);
        if (!proposal) return c.json({ error: "Proposal not found" }, 404);
        const stack = await store.getStack(proposal.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const polls = await store.listPolls(proposalId);
        return c.json({ polls });
      })

      .post(
        "/rpc/proposals/:proposalId/polls",
        zValidator("json", createPollRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const proposalId = c.req.param("proposalId");
          const proposal = await store.getProposal(proposalId);
          if (!proposal) return c.json({ error: "Proposal not found" }, 404);
          const stack = await store.getStack(proposal.stackId);
          if (!stack) return c.json({ error: "Stack not found" }, 404);
          const membership = await store.getMembership(stack.orgId, actor.userId);
          if (!membership) return c.json({ error: "Forbidden" }, 403);

          const body = c.req.valid("json");
          const options = body.options.map((o, idx) => ({
            id: o.id ?? `opt_${idx + 1}`,
            label: o.label,
            ...(o.proposalId ? { proposalId: o.proposalId } : {}),
            ...(o.description ? { description: o.description } : {}),
          }));
          const poll = await store.createPoll({
            stackId: stack.id,
            proposalId,
            question: body.question,
            options,
            createdBy: actor.userId,
          });

          await rooms.broadcast(roomIdFor(stack.id, `proposal:${proposalId}`), {
            type: "poll.created",
            payload: { stackId: stack.id, proposalId, poll },
            ts: Date.now(),
          });

          return c.json({ poll }, 201);
        },
      )

      .post("/rpc/polls/:pollId/vote", zValidator("json", votePollRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const pollId = c.req.param("pollId");
        const poll = await store.getPoll(pollId);
        if (!poll) return c.json({ error: "Poll not found" }, 404);
        if (poll.status !== "open") return c.json({ error: "Poll is already closed" }, 409);

        const stack = await store.getStack(poll.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership) return c.json({ error: "Forbidden" }, 403);

        const body = c.req.valid("json");
        if (!poll.options.some((o) => o.id === body.optionId)) {
          return c.json({ error: "Invalid poll optionId" }, 400);
        }

        const updated = await store.castPollVote({
          pollId,
          userId: actor.userId,
          optionId: body.optionId,
          rationale: body.rationale,
        });

        await rooms.broadcast(roomIdFor(stack.id, `proposal:${poll.proposalId}`), {
          type: "poll.voted",
          payload: {
            stackId: stack.id,
            proposalId: poll.proposalId,
            pollId,
            optionId: body.optionId,
          },
          ts: Date.now(),
        });

        return c.json({ poll: updated });
      })

      .post("/rpc/polls/:pollId/close", zValidator("json", closePollRequest), async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Unauthorized" }, 401);

        const pollId = c.req.param("pollId");
        const poll = await store.getPoll(pollId);
        if (!poll) return c.json({ error: "Poll not found" }, 404);
        const stack = await store.getStack(poll.stackId);
        if (!stack) return c.json({ error: "Stack not found" }, 404);
        const membership = await store.getMembership(stack.orgId, actor.userId);
        if (!membership || !canApproveOrMerge(membership.role)) {
          return c.json({ error: "Architect, Admin, or Owner role required to close a poll" }, 403);
        }

        // Tally votes per option (ties broken by option order)
        const counts = new Map<string, number>();
        for (const b of poll.ballots) {
          counts.set(b.optionId, (counts.get(b.optionId) ?? 0) + 1);
        }
        let winningOption = poll.options[0];
        let bestCount = -1;
        for (const opt of poll.options) {
          const count = counts.get(opt.id) ?? 0;
          if (count > bestCount) {
            bestCount = count;
            winningOption = opt;
          }
        }

        const closed = await store.closePoll(pollId, winningOption?.id);
        const { adoptWinner } = c.req.valid("json");
        let adoptedProposalId: string | undefined;

        // If the winning option points to a Counter-Proposal, adopt its graph into the parent RFC
        if (
          adoptWinner &&
          winningOption?.proposalId &&
          winningOption.proposalId !== poll.proposalId
        ) {
          const winnerProp = await store.getProposal(winningOption.proposalId);
          const parentProp = await store.getProposal(poll.proposalId);
          if (winnerProp && parentProp) {
            const nextHash = await graphHash(winnerProp.headGraph);
            const nextImpact = computeProposalImpact(parentProp.baseGraph, winnerProp.headGraph);
            await store.updateProposal(parentProp.id, {
              headGraph: winnerProp.headGraph,
              headHash: nextHash,
              impact: nextImpact,
            });
            adoptedProposalId = winnerProp.id;
          }
        }

        await rooms.broadcast(roomIdFor(stack.id, `proposal:${poll.proposalId}`), {
          type: "poll.closed",
          payload: {
            stackId: stack.id,
            proposalId: poll.proposalId,
            pollId,
            winningOptionId: winningOption?.id,
            adoptedProposalId,
          },
          ts: Date.now(),
        });

        return c.json({ poll: closed, adoptedProposalId });
      })

      .post(
        "/rpc/orgs/:orgId/members/:userId/revoke",
        zValidator("json", revokeMemberRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Unauthorized" }, 401);

          const orgId = await store.resolveOrgId(c.req.param("orgId"), actor.userId);
          if (!orgId) return c.json({ error: "Forbidden" }, 403);
          const targetUserId = c.req.param("userId");
          const actorMembership = await store.getMembership(orgId, actor.userId);
          if (!actorMembership || !canAdminOrg(actorMembership.role)) {
            return c.json({ error: "Admin or Owner role required" }, 403);
          }

          const { reason } = c.req.valid("json");
          const removed = await store.deleteMembership(orgId, targetUserId);
          const orgStacks = await store.listStacksForOrg(orgId);
          for (const s of orgStacks) {
            await rooms.evict(s.id, targetUserId, reason);
          }

          await store.appendAuditLog({
            orgId,
            actorId: actor.userId,
            action: "member.revoked",
            targetType: "user",
            targetId: targetUserId,
            metadata: { reason, evictedStacks: orgStacks.length },
          });

          return c.json({ ok: true, removed, evictedStacks: orgStacks.length });
        },
      )

      .post("/webhooks/stripe", async (c) => {
        if (!stripeWebhookSecret) {
          return c.json({ error: "Stripe webhook secret is not configured" }, 503);
        }
        const rawBody = await c.req.text();
        const valid = await verifyStripeSignature(
          rawBody,
          c.req.header("stripe-signature") ?? null,
          stripeWebhookSecret,
        );
        if (!valid) return c.json({ error: "Invalid Stripe signature" }, 400);

        let json: unknown;
        try {
          json = JSON.parse(rawBody);
        } catch {
          return c.json({ error: "Malformed JSON" }, 400);
        }
        const parsed = stripeEventSchema.safeParse(json);
        if (!parsed.success) return c.json({ error: "Malformed event" }, 400);

        const eventType = parsed.data.type;
        const obj = parsed.data.data.object;
        const orgId = obj.metadata?.orgId;
        if (orgId) {
          const existing = await store.getEntitlement(orgId);
          const seatLimit =
            obj.metadata?.seatLimit !== undefined
              ? Number(obj.metadata.seatLimit)
              : (existing?.seatLimit ?? 5);
          const mappedStatus =
            eventType === "customer.subscription.deleted"
              ? "canceled"
              : obj.status === "active" ||
                  obj.status === "trialing" ||
                  obj.status === "past_due" ||
                  obj.status === "canceled"
                ? obj.status
                : eventType === "checkout.session.completed"
                  ? "active"
                  : (existing?.status ?? "active");
          const subscriptionId =
            eventType === "checkout.session.completed" ? obj.subscription : obj.id;
          await store.upsertEntitlement({
            orgId,
            plan: obj.metadata?.plan ?? existing?.plan ?? "team",
            status: mappedStatus,
            seatLimit: Number.isFinite(seatLimit) && seatLimit > 0 ? seatLimit : 5,
            graceUntil: mappedStatus === "active" ? null : (existing?.graceUntil ?? null),
            policyDefaults: existing?.policyDefaults ?? {
              minArchitectApprovals: 1,
              requireSecondPersonForSecurityWaiver: true,
              dismissStaleApprovals: true,
            },
            ...(obj.customer ? { stripeCustomerId: obj.customer } : {}),
            ...(subscriptionId ? { stripeSubscriptionId: subscriptionId } : {}),
          });
        }

        return c.json({ received: true });
      })

      // ─── Platform Management Console (Operator-only, 404 for non-admins) ───

      .get("/rpc/platform/me", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ isPlatformAdmin: false });
        const admin = await resolvePlatformAdmin(actor);
        return c.json({
          isPlatformAdmin: admin !== null,
          ...(admin ? { role: admin.role, email: admin.email } : {}),
          billingConfigured: Boolean(billing),
        });
      })

      .get("/rpc/platform/orgs", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Not found" }, 404);
        const admin = await resolvePlatformAdmin(actor);
        if (!admin) return c.json({ error: "Not found" }, 404);

        const search = c.req.query("search") ?? undefined;
        const rawStatus = c.req.query("status");
        const status = rawStatus === "active" || rawStatus === "suspended" ? rawStatus : "all";
        const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") ?? 50) || 50));
        const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);

        const orgs = await store.listPlatformOrgs({ search, status, limit, offset });
        return c.json({ orgs });
      })

      .get("/rpc/platform/orgs/:orgId", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Not found" }, 404);
        const admin = await resolvePlatformAdmin(actor);
        if (!admin) return c.json({ error: "Not found" }, 404);

        const detail = await store.getPlatformOrgDetail(c.req.param("orgId"));
        if (!detail) return c.json({ error: "Organization not found" }, 404);
        return c.json(detail);
      })

      .patch(
        "/rpc/platform/orgs/:orgId/entitlement",
        zValidator("json", platformEntitlementPatchRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Not found" }, 404);
          const admin = await resolvePlatformAdmin(actor);
          if (!admin) return c.json({ error: "Not found" }, 404);

          const orgId = c.req.param("orgId");
          const detail = await store.getPlatformOrgDetail(orgId);
          if (!detail) return c.json({ error: "Organization not found" }, 404);

          const body = c.req.valid("json");
          const updated = await store.upsertEntitlement({
            ...detail.entitlement,
            orgId,
            plan: body.plan,
            status: body.status,
            seatLimit: body.seatLimit,
            ...(body.graceUntil !== undefined ? { graceUntil: body.graceUntil } : {}),
          });

          await store.appendPlatformAuditLog({
            actorUserId: admin.userId,
            actorEmail: admin.email,
            action: "entitlement.update",
            orgId,
            details: {
              plan: body.plan,
              status: body.status,
              seatLimit: body.seatLimit,
              ...(body.graceUntil !== undefined ? { graceUntil: body.graceUntil } : {}),
            },
          });
          return c.json({ entitlement: updated });
        },
      )

      .post(
        "/rpc/platform/orgs/:orgId/suspend",
        zValidator("json", platformSuspendRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Not found" }, 404);
          const admin = await resolvePlatformAdmin(actor);
          if (!admin) return c.json({ error: "Not found" }, 404);

          const orgId = c.req.param("orgId");
          const { reason } = c.req.valid("json");
          const ok = await store.suspendOrg(orgId, reason);
          if (!ok) return c.json({ error: "Organization not found or already suspended" }, 400);

          await store.appendPlatformAuditLog({
            actorUserId: admin.userId,
            actorEmail: admin.email,
            action: "org.suspend",
            orgId,
            details: { reason },
          });
          return c.json({ ok: true });
        },
      )

      .post("/rpc/platform/orgs/:orgId/reactivate", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Not found" }, 404);
        const admin = await resolvePlatformAdmin(actor);
        if (!admin) return c.json({ error: "Not found" }, 404);

        const orgId = c.req.param("orgId");
        const ok = await store.reactivateOrg(orgId);
        if (!ok) return c.json({ error: "Organization not found or not suspended" }, 400);

        await store.appendPlatformAuditLog({
          actorUserId: admin.userId,
          actorEmail: admin.email,
          action: "org.reactivate",
          orgId,
        });
        return c.json({ ok: true });
      })

      .get("/rpc/platform/vouchers", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Not found" }, 404);
        const admin = await resolvePlatformAdmin(actor);
        if (!admin) return c.json({ error: "Not found" }, 404);
        if (!billing) return c.json({ error: "Stripe billing is not configured" }, 503);

        const orgId = c.req.query("orgId")?.trim() || undefined;
        let customerId: string | undefined;
        const appliedPromoIds = new Set<string>();

        if (orgId) {
          const entitlement = await store.getEntitlement(orgId);
          if (!entitlement?.stripeCustomerId) {
            return c.json({ vouchers: [] });
          }
          customerId = entitlement.stripeCustomerId;
          if (entitlement.stripeSubscriptionId) {
            const sub = await billing
              .retrieveSubscription(entitlement.stripeSubscriptionId)
              .catch(() => null);
            for (const d of sub?.discounts ?? []) {
              if (typeof d === "string") continue;
              const pid =
                typeof d.promotion_code === "string"
                  ? d.promotion_code
                  : (d.promotion_code?.id ?? null);
              if (pid) appliedPromoIds.add(pid);
            }
          }
        }

        try {
          const promos = await billing.listPromotionCodes({
            ...(customerId ? { customerId } : {}),
            limit: 50,
          });
          return c.json({
            vouchers: promos.map((p) => billing.summarizePromotionCode(p, appliedPromoIds)),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "Failed to load Stripe vouchers";
          return c.json({ error: message }, 502);
        }
      })

      .post(
        "/rpc/platform/vouchers",
        zValidator("json", platformCreateVoucherRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Not found" }, 404);
          const admin = await resolvePlatformAdmin(actor);
          if (!admin) return c.json({ error: "Not found" }, 404);
          if (!billing) return c.json({ error: "Stripe billing is not configured" }, 503);

          const body = c.req.valid("json");
          const code = body.code ? normalizeVoucherCode(body.code) : generateVoucherCode();
          if (!code) {
            return c.json(
              { error: "Voucher code must be 4–40 letters, digits, or dashes (A–Z, 0–9, -)." },
              400,
            );
          }

          let customerId: string | undefined;
          if (body.orgId) {
            const detail = await store.getPlatformOrgDetail(body.orgId);
            if (!detail) return c.json({ error: "Organization not found" }, 404);
            if (detail.entitlement.stripeCustomerId) {
              customerId = detail.entitlement.stripeCustomerId;
            } else {
              const ownerEmail =
                detail.members.find((m) => m.role === "owner")?.email ??
                detail.members[0]?.email ??
                undefined;
              const customer = await billing.createCustomer({
                orgId: body.orgId,
                name: detail.org.name,
                ...(ownerEmail ? { email: ownerEmail } : {}),
              });
              customerId = customer.id;
              await store.upsertEntitlement({
                ...detail.entitlement,
                stripeCustomerId: customer.id,
              });
            }
          }

          try {
            const created = await billing.createVoucher({
              kind: body.kind,
              value: body.value,
              duration: body.duration,
              ...(body.durationMonths ? { durationMonths: body.durationMonths } : {}),
              ...(body.name ? { name: body.name } : {}),
              code,
              maxRedemptions: body.maxRedemptions,
              ...(customerId ? { customerId } : {}),
              ...(body.expiresAt
                ? { expiresAtUnix: Math.floor(new Date(body.expiresAt).getTime() / 1000) }
                : {}),
            });

            await store.appendPlatformAuditLog({
              actorUserId: admin.userId,
              actorEmail: admin.email,
              action: "voucher.create",
              ...(body.orgId ? { orgId: body.orgId } : {}),
              details: {
                code: created.code,
                label: created.label,
                kind: body.kind,
                value: body.value,
                duration: body.duration,
                maxRedemptions: body.maxRedemptions,
                scopedToOrg: Boolean(body.orgId),
              },
            });

            return c.json(created, 201);
          } catch (err) {
            const message = err instanceof Error ? err.message : "Failed to create Stripe voucher";
            return c.json({ error: message }, 400);
          }
        },
      )

      .post(
        "/rpc/platform/vouchers/:promotionCodeId/revoke",
        zValidator("json", platformRevokeVoucherRequest),
        async (c) => {
          const actor = await resolveActor(c.req.raw);
          if (!actor) return c.json({ error: "Not found" }, 404);
          const admin = await resolvePlatformAdmin(actor);
          if (!admin) return c.json({ error: "Not found" }, 404);
          if (!billing) return c.json({ error: "Stripe billing is not configured" }, 503);

          const promotionCodeId = c.req.param("promotionCodeId");
          const body = c.req.valid("json");

          const promo = await billing.retrievePromotionCode(promotionCodeId).catch(() => null);
          if (!promo) return c.json({ error: "Voucher not found" }, 404);

          if (promo.active) {
            await billing.deactivatePromotionCode(promo.id);
          }

          let removedFromSubscription = false;
          if (body.removeFromSubscription && body.orgId) {
            const entitlement = await store.getEntitlement(body.orgId);
            if (entitlement?.stripeSubscriptionId) {
              const res = await billing.removePromotionCodeFromSubscription(
                entitlement.stripeSubscriptionId,
                promo.id,
              );
              removedFromSubscription = res.removed;
            }
          }

          await store.appendPlatformAuditLog({
            actorUserId: admin.userId,
            actorEmail: admin.email,
            action: "voucher.revoke",
            ...(body.orgId ? { orgId: body.orgId } : {}),
            details: {
              code: promo.code,
              promotionCodeId: promo.id,
              removedFromSubscription,
            },
          });

          return c.json({ ok: true, code: promo.code, removedFromSubscription });
        },
      )

      .get("/rpc/platform/audit", async (c) => {
        const actor = await resolveActor(c.req.raw);
        if (!actor) return c.json({ error: "Not found" }, 404);
        const admin = await resolvePlatformAdmin(actor);
        if (!admin) return c.json({ error: "Not found" }, 404);

        const orgId = c.req.query("orgId")?.trim() || undefined;
        const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 50) || 50));
        const entries = await store.listPlatformAuditLogs({
          ...(orgId ? { orgId } : {}),
          limit,
        });
        return c.json({ entries });
      })
  );
}

export type ControlPlaneApp = ReturnType<typeof createControlPlaneApp>;

/**
 * Cloudflare Worker `RoomBroadcaster` that talks directly to `ProjectRoom` Durable Objects
 * over internal Worker-to-DO bindings (zero public internet hops).
 */
export function createDurableObjectBroadcaster(
  namespace: DurableObjectNamespace,
  internalSecret?: string,
): RoomBroadcaster {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (internalSecret) headers["x-ezzo-internal-secret"] = internalSecret;

  return {
    async broadcast(roomId, event) {
      const stub = namespace.get(namespace.idFromName(roomId));
      await stub.fetch(`https://room/projects/${encodeURIComponent(roomId)}/broadcast`, {
        method: "POST",
        headers,
        body: JSON.stringify(event),
      });
    },
    async evict(roomId, userId, reason) {
      const stub = namespace.get(namespace.idFromName(roomId));
      await stub.fetch(`https://room/projects/${encodeURIComponent(roomId)}/evict`, {
        method: "POST",
        headers,
        body: JSON.stringify({ userId, reason }),
      });
    },
  };
}
