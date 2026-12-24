import type { Graph } from "@ezzo-low/graph";
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import type { ProposalImpactCard } from "../impact";

export const WORKSPACE_ROLES = ["owner", "admin", "architect", "builder", "reviewer"] as const;
export const WorkspaceRole = z.enum(WORKSPACE_ROLES);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

export const PLAN_TIERS = ["free", "team", "enterprise"] as const;
export const PlanTier = z.enum(PLAN_TIERS);
export type PlanTier = z.infer<typeof PlanTier>;

export const ENTITLEMENT_STATUSES = ["active", "trialing", "past_due", "canceled"] as const;
export const EntitlementStatus = z.enum(ENTITLEMENT_STATUSES);
export type EntitlementStatus = z.infer<typeof EntitlementStatus>;

export const PROPOSAL_STATUSES = ["draft", "open", "approved", "merged", "closed"] as const;
export const ProposalStatus = z.enum(PROPOSAL_STATUSES);
export type ProposalStatus = z.infer<typeof ProposalStatus>;

export const CHALLENGE_LENSES = [
  "security",
  "cost",
  "reliability",
  "scalability",
  "simplicity",
  "compliance",
] as const;
export const ChallengeLens = z.enum(CHALLENGE_LENSES);
export type ChallengeLens = z.infer<typeof ChallengeLens>;

export const CHALLENGE_SEVERITIES = ["blocking", "advisory"] as const;
export const ChallengeSeverity = z.enum(CHALLENGE_SEVERITIES);
export type ChallengeSeverity = z.infer<typeof ChallengeSeverity>;

export const CHALLENGE_STATUSES = [
  "open",
  "counter_proposed",
  "addressed",
  "risk_accepted",
  "verified",
] as const;
export const ChallengeStatus = z.enum(CHALLENGE_STATUSES);
export type ChallengeStatus = z.infer<typeof ChallengeStatus>;

export const VOTE_BALLOTS = ["approve", "abstain", "request_changes"] as const;
export const VoteBallot = z.enum(VOTE_BALLOTS);
export type VoteBallot = z.infer<typeof VoteBallot>;

/**
 * Semantic anchor for comment threads and challenges.
 * Survives layout tidying (`node`, `node_prop`, `edge`) and code edits (`code_range` via Y.RelativePosition).
 */
export const Anchor = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("node"),
    nodeId: z.string().min(1),
    offset: z.object({ dx: z.number(), dy: z.number() }).optional(),
  }),
  z.object({
    kind: z.literal("node_prop"),
    nodeId: z.string().min(1),
    propPath: z.string().min(1),
  }),
  z.object({
    kind: z.literal("edge"),
    edgeId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("canvas"),
    x: z.number(),
    y: z.number(),
    groupId: z.string().optional(),
  }),
  z.object({
    kind: z.literal("code_range"),
    filePath: z.string().min(1),
    /** Base64-encoded `Y.encodeRelativePosition` for drift-free code anchors. */
    yRelativeStart: z.string().optional(),
    yRelativeEnd: z.string().optional(),
    fallbackLines: z.tuple([z.number().int().positive(), z.number().int().positive()]),
  }),
  z.object({
    kind: z.literal("finding"),
    findingType: z.enum(["security", "finops"]),
    target: z.string().min(1),
    code: z.string().min(1),
  }),
]);
export type Anchor = z.infer<typeof Anchor>;

export interface PolicyDefaults {
  minArchitectApprovals: number;
  budgetApprovalThresholdUsd?: number;
  requireSecondPersonForSecurityWaiver: boolean;
  dismissStaleApprovals: boolean;
}

export const organizations = pgTable("organizations", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  githubInstallationId: bigint("github_installation_id", { mode: "number" }),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  suspensionReason: text("suspension_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const orgEntitlements = pgTable("org_entitlements", {
  orgId: uuid("org_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  plan: text("plan").$type<PlanTier>().notNull().default("free"),
  status: text("status").$type<EntitlementStatus>().notNull().default("active"),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  seatLimit: integer("seat_limit").notNull().default(1),
  policyDefaults: jsonb("policy_defaults").$type<PolicyDefaults>().notNull().default({
    minArchitectApprovals: 1,
    requireSecondPersonForSecurityWaiver: true,
    dismissStaleApprovals: true,
  }),
  graceUntil: timestamp("grace_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const memberships = pgTable(
  "memberships",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    role: text("role").$type<WorkspaceRole>().notNull().default("builder"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const stacks = pgTable("stacks", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  protectedMain: boolean("protected_main").notNull().default(false),
  headGraph: jsonb("head_graph").$type<Graph>(),
  headSnapshotR2Key: text("head_snapshot_r2_key"),
  adrSequence: integer("adr_sequence").notNull().default(0),
  githubRepoFullName: text("github_repo_full_name"),
  githubPrMirrorEnabled: boolean("github_pr_mirror_enabled").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const proposals = pgTable("proposals", {
  id: uuid("id").defaultRandom().primaryKey(),
  stackId: uuid("stack_id")
    .notNull()
    .references(() => stacks.id, { onDelete: "cascade" }),
  authorId: text("author_id").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  parentChallengeId: uuid("parent_challenge_id"),
  status: text("status").$type<ProposalStatus>().notNull().default("draft"),
  baseGraph: jsonb("base_graph").$type<Graph>().notNull(),
  headGraph: jsonb("head_graph").$type<Graph>().notNull(),
  baseSnapshotR2Key: text("base_snapshot_r2_key"),
  headSnapshotR2Key: text("head_snapshot_r2_key"),
  headHash: text("head_hash").notNull().default(""),
  impact: jsonb("impact").$type<ProposalImpactCard>(),
  graphDiffSummary: jsonb("graph_diff_summary").$type<Record<string, unknown>>(),
  finopsDelta: jsonb("finops_delta").$type<Record<string, unknown>>(),
  securityDelta: jsonb("security_delta").$type<Record<string, unknown>>(),
  githubPrNumber: integer("github_pr_number"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const challenges = pgTable("challenges", {
  id: uuid("id").defaultRandom().primaryKey(),
  stackId: uuid("stack_id")
    .notNull()
    .references(() => stacks.id, { onDelete: "cascade" }),
  proposalId: uuid("proposal_id")
    .notNull()
    .references(() => proposals.id, { onDelete: "cascade" }),
  authorId: text("author_id").notNull(),
  lens: text("lens").$type<ChallengeLens>().notNull(),
  severity: text("severity").$type<ChallengeSeverity>().notNull().default("advisory"),
  status: text("status").$type<ChallengeStatus>().notNull().default("open"),
  summary: text("summary").notNull(),
  anchor: jsonb("anchor").$type<Anchor>(),
  resolutionNote: text("resolution_note"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const commentThreads = pgTable("comment_threads", {
  id: uuid("id").defaultRandom().primaryKey(),
  stackId: uuid("stack_id")
    .notNull()
    .references(() => stacks.id, { onDelete: "cascade" }),
  proposalId: uuid("proposal_id").references(() => proposals.id, { onDelete: "cascade" }),
  authorId: text("author_id").notNull(),
  anchor: jsonb("anchor").$type<Anchor>().notNull(),
  status: text("status").$type<"open" | "resolved">().notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const comments = pgTable("comments", {
  id: uuid("id").defaultRandom().primaryKey(),
  threadId: uuid("thread_id")
    .notNull()
    .references(() => commentThreads.id, { onDelete: "cascade" }),
  authorId: text("author_id").notNull(),
  authorName: text("author_name").notNull(),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const votes = pgTable(
  "votes",
  {
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => proposals.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    ballot: text("ballot").$type<VoteBallot>().notNull(),
    rationale: text("rationale").notNull().default(""),
    evaluatedHeadHash: text("evaluated_head_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.proposalId, t.userId] })],
);

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  actorId: text("actor_id").notNull(),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Pins cloud account identities (`awsAccountId`, `oidcRoleArn`, `cloudflareAccountId`) and
 * minimum deploy RBAC role to a Workspace Environment (`dev`, `staging`, `prod`).
 * Only `owner` / `admin` roles may bind or rotate these values.
 */
export const workspaceEnvironments = pgTable(
  "workspace_environments",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    stage: text("stage").notNull(),
    awsAccountId: text("aws_account_id"),
    oidcRoleArn: text("oidc_role_arn"),
    cloudflareAccountId: text("cloudflare_account_id"),
    minDeployRole: text("min_deploy_role").$type<WorkspaceRole>().notNull().default("architect"),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.stage] })],
);

/**
 * Atomic per-(stack, stage) deploy lease preventing concurrent SST/Pulumi deployments
 * from colliding on state locks or silently overwriting newer changes.
 * Leases auto-expire at `expiresAt` so a crashed runner never permanently deadlocks a stage.
 */
export const deployLocks = pgTable(
  "deploy_locks",
  {
    stackId: uuid("stack_id")
      .notNull()
      .references(() => stacks.id, { onDelete: "cascade" }),
    stage: text("stage").notNull(),
    holderUserId: text("holder_user_id").notNull(),
    holderName: text("holder_name").notNull(),
    runId: text("run_id").notNull(),
    graphHash: text("graph_hash").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.stackId, t.stage] })],
);

export interface PollOptionJson {
  id: string;
  label: string;
  proposalId?: string;
  description?: string;
}

export interface PollBallotJson {
  userId: string;
  optionId: string;
  rationale: string;
  createdAt: string;
}

/** Multi-option Design Decision Polls (Option A vs Option B) attached to a Change Proposal. */
export const polls = pgTable("polls", {
  id: uuid("id").defaultRandom().primaryKey(),
  stackId: uuid("stack_id")
    .notNull()
    .references(() => stacks.id, { onDelete: "cascade" }),
  proposalId: uuid("proposal_id")
    .notNull()
    .references(() => proposals.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  status: text("status").$type<"open" | "closed">().notNull().default("open"),
  winningOptionId: text("winning_option_id"),
  options: jsonb("options").$type<PollOptionJson[]>().notNull().default([]),
  ballots: jsonb("ballots").$type<PollBallotJson[]>().notNull().default([]),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
});

/**
 * Platform operator allowlist. Checked live on every platform-console request so revoking
 * a row takes effect immediately. Bootstrapped once from `PLATFORM_ADMIN_SEED_EMAIL` when empty.
 */
export const platformAdmins = pgTable("platform_admins", {
  userId: text("user_id").primaryKey(),
  email: text("email").notNull(),
  role: text("role").notNull().default("superadmin"),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Immutable audit trail of every Platform Management Console mutation. */
export const platformAuditLogs = pgTable("platform_audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  actorUserId: text("actor_user_id").notNull(),
  actorEmail: text("actor_email").notNull(),
  action: text("action").notNull(),
  orgId: uuid("org_id").references(() => organizations.id, { onDelete: "set null" }),
  details: jsonb("details").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
