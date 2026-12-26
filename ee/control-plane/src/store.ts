import { emptyGraph, type Graph } from "@ezzo-low/graph";
import type {
  Anchor,
  ChallengeLens,
  ChallengeSeverity,
  ChallengeStatus,
  EntitlementStatus,
  PlanTier,
  PolicyDefaults,
  PollBallotJson,
  PollOptionJson,
  ProposalStatus,
  VoteBallot,
  WorkspaceRole,
} from "./db/schema";
import type { ProposalImpactCard } from "./impact";

export interface OrgRecord {
  id: string;
  slug: string;
  name: string;
  githubInstallationId?: number;
  suspendedAt?: string | null;
  suspensionReason?: string | null;
  createdAt?: string;
}

export interface PlatformAdminRecord {
  userId: string;
  email: string;
  role: string;
  note?: string | null;
  createdAt: string;
}

export interface PlatformAuditLogEntry {
  id: string;
  actorUserId: string;
  actorEmail: string;
  action: string;
  orgId?: string | null;
  details?: Record<string, unknown> | null;
  createdAt: string;
}

export interface PlatformOrgSummary {
  id: string;
  slug: string;
  name: string;
  kind: "personal" | "team";
  ownerName: string | null;
  ownerEmail: string | null;
  plan: PlanTier;
  status: EntitlementStatus;
  seatLimit: number;
  graceUntil?: string | null;
  stripeCustomerId?: string | null;
  stripeSubscriptionId?: string | null;
  memberCount: number;
  stackCount: number;
  suspendedAt: string | null;
  suspensionReason: string | null;
  createdAt: string;
}

export interface PlatformOrgMember {
  userId: string;
  role: WorkspaceRole;
  name?: string | null;
  email?: string | null;
  createdAt?: string;
}

export interface PlatformOrgDetail {
  org: PlatformOrgSummary;
  entitlement: EntitlementRecord;
  members: PlatformOrgMember[];
  stacks: Array<{ id: string; name: string; slug: string }>;
  audit: PlatformAuditLogEntry[];
}

export const DEFAULT_TRIAL_DAYS = 14;
export const DEFAULT_TRIAL_MS = DEFAULT_TRIAL_DAYS * 24 * 60 * 60 * 1000;

export interface EntitlementRecord {
  orgId: string;
  plan: PlanTier;
  status: EntitlementStatus;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  seatLimit: number;
  policyDefaults: PolicyDefaults;
  /** ISO-8601 timestamp when a trial or payment grace period expires (`null` = no expiry). */
  graceUntil?: string | null;
}

export interface MembershipRecord {
  orgId: string;
  userId: string;
  role: WorkspaceRole;
}

export interface StackRecord {
  id: string;
  orgId: string;
  workspaceId: string;
  slug: string;
  name: string;
  protectedMain: boolean;
  headGraph?: Graph;
  githubRepoFullName?: string;
  githubPrMirrorEnabled: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProposalRecord {
  id: string;
  stackId: string;
  authorId: string;
  title: string;
  description: string;
  parentChallengeId?: string;
  status: ProposalStatus;
  baseGraph: Graph;
  headGraph: Graph;
  headHash: string;
  impact?: ProposalImpactCard;
  githubPrNumber?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChallengeRecord {
  id: string;
  stackId: string;
  proposalId: string;
  authorId: string;
  lens: ChallengeLens;
  severity: ChallengeSeverity;
  status: ChallengeStatus;
  summary: string;
  anchor?: Anchor;
  resolutionNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VoteRecord {
  proposalId: string;
  userId: string;
  ballot: VoteBallot;
  rationale: string;
  evaluatedHeadHash: string;
  createdAt: string;
}

export interface CommentRecord {
  id: string;
  threadId: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface CommentThreadRecord {
  id: string;
  stackId: string;
  proposalId?: string;
  authorId: string;
  anchor: Anchor;
  status: "open" | "resolved";
  createdAt: string;
  updatedAt: string;
  comments: CommentRecord[];
}

export interface AuditLogEntry {
  id: string;
  orgId: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface WorkspaceEnvironmentRecord {
  workspaceId: string;
  stage: string;
  awsAccountId?: string;
  oidcRoleArn?: string;
  cloudflareAccountId?: string;
  minDeployRole: WorkspaceRole;
  updatedBy: string;
  updatedAt: string;
}

export interface DeployLockRecord {
  stackId: string;
  stage: string;
  holderUserId: string;
  holderName: string;
  runId: string;
  graphHash: string;
  startedAt: string;
  expiresAt: string;
}

export interface PollRecord {
  id: string;
  stackId: string;
  proposalId: string;
  question: string;
  status: "open" | "closed";
  winningOptionId?: string;
  options: PollOptionJson[];
  ballots: PollBallotJson[];
  createdBy: string;
  createdAt: string;
  closedAt?: string;
}

export interface ControlPlaneStore {
  getStack(stackId: string): Promise<StackRecord | null>;
  createStack(input: {
    orgId: string;
    workspaceId?: string;
    slug: string;
    name: string;
    headGraph: Graph;
    protectedMain?: boolean;
  }): Promise<StackRecord>;
  updateStackHeadGraph(stackId: string, graph: Graph, name?: string): Promise<StackRecord | null>;
  deleteStack(stackId: string): Promise<boolean>;
  listStacksForOrg(orgId: string): Promise<StackRecord[]>;
  /** Resolves either a native control-plane UUID orgId or a Better Auth organization ID into the control-plane UUID, syncing membership if authorized. */
  resolveOrgId(orgIdOrExternalId: string, userId: string): Promise<string | null>;
  bootstrapPersonalOrg(input: {
    userId: string;
    name: string;
  }): Promise<{ orgId: string; workspaceId: string; role: WorkspaceRole }>;
  listProposals(stackId: string): Promise<ProposalRecord[]>;
  getProposal(proposalId: string): Promise<ProposalRecord | null>;
  createProposal(input: {
    stackId: string;
    authorId: string;
    title: string;
    description?: string;
    parentChallengeId?: string;
    baseGraph: Graph;
    headGraph: Graph;
    headHash: string;
    impact?: ProposalImpactCard;
  }): Promise<ProposalRecord>;
  updateProposal(
    proposalId: string,
    patch: Partial<
      Pick<
        ProposalRecord,
        "title" | "description" | "status" | "headGraph" | "headHash" | "impact" | "githubPrNumber"
      >
    >,
  ): Promise<ProposalRecord | null>;
  listChallenges(proposalId: string): Promise<ChallengeRecord[]>;
  getChallenge(challengeId: string): Promise<ChallengeRecord | null>;
  createChallenge(input: {
    stackId: string;
    proposalId: string;
    authorId: string;
    lens: ChallengeLens;
    severity: ChallengeSeverity;
    summary: string;
    anchor?: Anchor;
  }): Promise<ChallengeRecord>;
  updateChallenge(
    challengeId: string,
    patch: Partial<Pick<ChallengeRecord, "status" | "resolutionNote">>,
  ): Promise<ChallengeRecord | null>;
  listVotes(proposalId: string): Promise<VoteRecord[]>;
  upsertVote(input: Omit<VoteRecord, "createdAt">): Promise<VoteRecord>;
  nextAdrSequence(stackId: string): Promise<number>;
  getMembership(orgId: string, userId: string): Promise<MembershipRecord | null>;
  listMemberships(orgId: string): Promise<MembershipRecord[]>;
  deleteMembership(orgId: string, userId: string): Promise<boolean>;
  getEntitlement(orgId: string): Promise<EntitlementRecord | null>;
  upsertEntitlement(record: EntitlementRecord): Promise<EntitlementRecord>;
  listThreads(stackId: string, proposalId?: string): Promise<CommentThreadRecord[]>;
  getThread(threadId: string): Promise<CommentThreadRecord | null>;
  createThread(input: {
    stackId: string;
    proposalId?: string;
    authorId: string;
    authorName: string;
    anchor: Anchor;
    body: string;
  }): Promise<CommentThreadRecord>;
  addComment(input: {
    threadId: string;
    authorId: string;
    authorName: string;
    body: string;
  }): Promise<CommentRecord | null>;
  setThreadStatus(
    threadId: string,
    status: "open" | "resolved",
  ): Promise<CommentThreadRecord | null>;
  getWorkspaceEnvironment(
    workspaceId: string,
    stage: string,
  ): Promise<WorkspaceEnvironmentRecord | null>;
  upsertWorkspaceEnvironment(
    input: Omit<WorkspaceEnvironmentRecord, "updatedAt">,
  ): Promise<WorkspaceEnvironmentRecord>;
  getDeployLock(stackId: string, stage: string): Promise<DeployLockRecord | null>;
  acquireDeployLock(input: {
    stackId: string;
    stage: string;
    holderUserId: string;
    holderName: string;
    runId: string;
    graphHash: string;
    ttlSeconds: number;
    now?: Date;
  }): Promise<
    { acquired: true; lock: DeployLockRecord } | { acquired: false; existing: DeployLockRecord }
  >;
  releaseDeployLock(stackId: string, stage: string, runId?: string): Promise<boolean>;
  listPolls(proposalId: string): Promise<PollRecord[]>;
  getPoll(pollId: string): Promise<PollRecord | null>;
  createPoll(input: {
    stackId: string;
    proposalId: string;
    question: string;
    options: PollOptionJson[];
    createdBy: string;
  }): Promise<PollRecord>;
  castPollVote(input: {
    pollId: string;
    userId: string;
    optionId: string;
    rationale: string;
  }): Promise<PollRecord | null>;
  closePoll(pollId: string, winningOptionId?: string): Promise<PollRecord | null>;
  appendAuditLog(entry: Omit<AuditLogEntry, "id" | "createdAt">): Promise<AuditLogEntry>;

  // Platform Management Console (cross-org operator APIs)
  findPlatformAdmin(userId: string): Promise<PlatformAdminRecord | null>;
  bootstrapSeedPlatformAdmin(
    userId: string,
    email: string,
    seedEmail: string,
  ): Promise<PlatformAdminRecord | null>;
  listPlatformOrgs(filter?: {
    search?: string;
    status?: "all" | "active" | "suspended";
    limit?: number;
    offset?: number;
  }): Promise<PlatformOrgSummary[]>;
  getPlatformOrgDetail(orgId: string): Promise<PlatformOrgDetail | null>;
  suspendOrg(orgId: string, reason: string): Promise<boolean>;
  reactivateOrg(orgId: string): Promise<boolean>;
  appendPlatformAuditLog(
    entry: Omit<PlatformAuditLogEntry, "id" | "createdAt">,
  ): Promise<PlatformAuditLogEntry>;
  listPlatformAuditLogs(input?: {
    orgId?: string;
    limit?: number;
  }): Promise<PlatformAuditLogEntry[]>;
}

/**
 * Zero-dependency in-memory `ControlPlaneStore` for fast unit/integration tests and local prototyping.
 * Production Cloudflare Workers swap this for the Drizzle PostgreSQL implementation against Neon/Hyperdrive.
 */
export class MemoryControlPlaneStore implements ControlPlaneStore {
  readonly orgs = new Map<string, OrgRecord>();
  readonly entitlements = new Map<string, EntitlementRecord>();
  readonly memberships = new Map<string, MembershipRecord>();
  readonly stacks = new Map<string, StackRecord>();
  readonly proposals = new Map<string, ProposalRecord>();
  readonly challenges = new Map<string, ChallengeRecord>();
  readonly votes = new Map<string, VoteRecord>();
  readonly threads = new Map<string, CommentThreadRecord>();
  readonly environments = new Map<string, WorkspaceEnvironmentRecord>();
  readonly deployLocks = new Map<string, DeployLockRecord>();
  readonly polls = new Map<string, PollRecord>();
  readonly adrCounters = new Map<string, number>();
  readonly auditLogs: AuditLogEntry[] = [];
  readonly platformAdmins = new Map<string, PlatformAdminRecord>();
  readonly platformAuditLogs: PlatformAuditLogEntry[] = [];

  seedOrg(org: OrgRecord, entitlement?: Partial<EntitlementRecord>): void {
    this.orgs.set(org.id, org);
    this.entitlements.set(org.id, {
      orgId: org.id,
      plan: entitlement?.plan ?? "team",
      status: entitlement?.status ?? "active",
      seatLimit: entitlement?.seatLimit ?? 10,
      policyDefaults: entitlement?.policyDefaults ?? {
        minArchitectApprovals: 1,
        requireSecondPersonForSecurityWaiver: true,
        dismissStaleApprovals: true,
      },
      ...(entitlement?.stripeCustomerId ? { stripeCustomerId: entitlement.stripeCustomerId } : {}),
      ...(entitlement?.stripeSubscriptionId
        ? { stripeSubscriptionId: entitlement.stripeSubscriptionId }
        : {}),
      ...(entitlement?.graceUntil !== undefined ? { graceUntil: entitlement.graceUntil } : {}),
    });
  }

  seedMembership(m: MembershipRecord): void {
    this.memberships.set(`${m.orgId}:${m.userId}`, m);
  }

  seedStack(stack: StackRecord): void {
    this.stacks.set(stack.id, stack);
  }

  async getStack(stackId: string): Promise<StackRecord | null> {
    return this.stacks.get(stackId) ?? null;
  }

  async createStack(input: {
    orgId: string;
    workspaceId?: string;
    slug: string;
    name: string;
    headGraph: Graph;
    protectedMain?: boolean;
  }): Promise<StackRecord> {
    const id = `stk_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const record: StackRecord = {
      id,
      orgId: input.orgId,
      workspaceId: input.workspaceId ?? `ws_${input.orgId}`,
      slug: input.slug,
      name: input.name,
      protectedMain: input.protectedMain ?? false,
      headGraph: structuredClone(input.headGraph),
      githubPrMirrorEnabled: false,
      createdAt: now,
      updatedAt: now,
    };
    this.stacks.set(id, record);
    return record;
  }

  async updateStackHeadGraph(
    stackId: string,
    graph: Graph,
    name?: string,
  ): Promise<StackRecord | null> {
    const stack = this.stacks.get(stackId);
    if (!stack) return null;
    if (name) stack.name = name;
    stack.headGraph = structuredClone(graph);
    stack.updatedAt = new Date().toISOString();
    return stack;
  }

  async deleteStack(stackId: string): Promise<boolean> {
    return this.stacks.delete(stackId);
  }

  async listStacksForOrg(orgId: string): Promise<StackRecord[]> {
    return Array.from(this.stacks.values())
      .filter((s) => s.orgId === orgId)
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  }

  async resolveOrgId(orgIdOrExternalId: string, _userId: string): Promise<string | null> {
    return orgIdOrExternalId;
  }

  async bootstrapPersonalOrg(input: {
    userId: string;
    name: string;
  }): Promise<{ orgId: string; workspaceId: string; role: WorkspaceRole }> {
    for (const m of this.memberships.values()) {
      if (m.userId === input.userId) {
        return { orgId: m.orgId, workspaceId: `ws_${m.orgId}`, role: m.role };
      }
    }
    const orgId = `org_${crypto.randomUUID().slice(0, 8)}`;
    const slug = `${
      input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "team"
    }-${orgId.slice(-4)}`;
    this.seedOrg(
      { id: orgId, slug, name: `${input.name}'s Workspace` },
      {
        plan: "team",
        status: "trialing",
        graceUntil: new Date(Date.now() + DEFAULT_TRIAL_MS).toISOString(),
      },
    );
    this.seedMembership({ orgId, userId: input.userId, role: "owner" });
    return { orgId, workspaceId: `ws_${orgId}`, role: "owner" };
  }

  async listProposals(stackId: string): Promise<ProposalRecord[]> {
    return Array.from(this.proposals.values()).filter((p) => p.stackId === stackId);
  }

  async getProposal(proposalId: string): Promise<ProposalRecord | null> {
    return this.proposals.get(proposalId) ?? null;
  }

  async createProposal(input: {
    stackId: string;
    authorId: string;
    title: string;
    description?: string;
    parentChallengeId?: string;
    baseGraph: Graph;
    headGraph: Graph;
    headHash: string;
    impact?: ProposalImpactCard;
  }): Promise<ProposalRecord> {
    const now = new Date().toISOString();
    const record: ProposalRecord = {
      id: crypto.randomUUID(),
      stackId: input.stackId,
      authorId: input.authorId,
      title: input.title,
      description: input.description ?? "",
      ...(input.parentChallengeId ? { parentChallengeId: input.parentChallengeId } : {}),
      status: "draft",
      baseGraph: structuredClone(input.baseGraph ?? emptyGraph()),
      headGraph: structuredClone(input.headGraph ?? emptyGraph()),
      headHash: input.headHash,
      ...(input.impact ? { impact: input.impact } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.proposals.set(record.id, record);
    return record;
  }

  async updateProposal(
    proposalId: string,
    patch: Partial<
      Pick<
        ProposalRecord,
        "title" | "description" | "status" | "headGraph" | "headHash" | "impact" | "githubPrNumber"
      >
    >,
  ): Promise<ProposalRecord | null> {
    const current = this.proposals.get(proposalId);
    if (!current) return null;
    Object.assign(current, patch, { updatedAt: new Date().toISOString() });
    return current;
  }

  async listChallenges(proposalId: string): Promise<ChallengeRecord[]> {
    return Array.from(this.challenges.values()).filter((c) => c.proposalId === proposalId);
  }

  async getChallenge(challengeId: string): Promise<ChallengeRecord | null> {
    return this.challenges.get(challengeId) ?? null;
  }

  async createChallenge(input: {
    stackId: string;
    proposalId: string;
    authorId: string;
    lens: ChallengeLens;
    severity: ChallengeSeverity;
    summary: string;
    anchor?: Anchor;
  }): Promise<ChallengeRecord> {
    const now = new Date().toISOString();
    const record: ChallengeRecord = {
      id: crypto.randomUUID(),
      stackId: input.stackId,
      proposalId: input.proposalId,
      authorId: input.authorId,
      lens: input.lens,
      severity: input.severity,
      status: "open",
      summary: input.summary,
      ...(input.anchor ? { anchor: input.anchor } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.challenges.set(record.id, record);
    return record;
  }

  async updateChallenge(
    challengeId: string,
    patch: Partial<Pick<ChallengeRecord, "status" | "resolutionNote">>,
  ): Promise<ChallengeRecord | null> {
    const current = this.challenges.get(challengeId);
    if (!current) return null;
    Object.assign(current, patch, { updatedAt: new Date().toISOString() });
    return current;
  }

  async listVotes(proposalId: string): Promise<VoteRecord[]> {
    return Array.from(this.votes.values()).filter((v) => v.proposalId === proposalId);
  }

  async upsertVote(input: Omit<VoteRecord, "createdAt">): Promise<VoteRecord> {
    const record: VoteRecord = {
      ...input,
      createdAt: new Date().toISOString(),
    };
    this.votes.set(`${input.proposalId}:${input.userId}`, record);
    return record;
  }

  async nextAdrSequence(stackId: string): Promise<number> {
    const next = (this.adrCounters.get(stackId) ?? 0) + 1;
    this.adrCounters.set(stackId, next);
    return next;
  }

  async getMembership(orgId: string, userId: string): Promise<MembershipRecord | null> {
    return this.memberships.get(`${orgId}:${userId}`) ?? null;
  }

  async listMemberships(orgId: string): Promise<MembershipRecord[]> {
    return Array.from(this.memberships.values()).filter((m) => m.orgId === orgId);
  }

  async deleteMembership(orgId: string, userId: string): Promise<boolean> {
    return this.memberships.delete(`${orgId}:${userId}`);
  }

  async getEntitlement(orgId: string): Promise<EntitlementRecord | null> {
    return this.entitlements.get(orgId) ?? null;
  }

  async upsertEntitlement(record: EntitlementRecord): Promise<EntitlementRecord> {
    this.entitlements.set(record.orgId, record);
    return record;
  }

  async listThreads(stackId: string, proposalId?: string): Promise<CommentThreadRecord[]> {
    return Array.from(this.threads.values()).filter(
      (t) => t.stackId === stackId && (proposalId === undefined || t.proposalId === proposalId),
    );
  }

  async getThread(threadId: string): Promise<CommentThreadRecord | null> {
    return this.threads.get(threadId) ?? null;
  }

  async createThread(input: {
    stackId: string;
    proposalId?: string;
    authorId: string;
    authorName: string;
    anchor: Anchor;
    body: string;
  }): Promise<CommentThreadRecord> {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const comment: CommentRecord = {
      id: crypto.randomUUID(),
      threadId: id,
      authorId: input.authorId,
      authorName: input.authorName,
      body: input.body,
      createdAt: now,
    };
    const thread: CommentThreadRecord = {
      id,
      stackId: input.stackId,
      ...(input.proposalId ? { proposalId: input.proposalId } : {}),
      authorId: input.authorId,
      anchor: input.anchor,
      status: "open",
      createdAt: now,
      updatedAt: now,
      comments: [comment],
    };
    this.threads.set(id, thread);
    return thread;
  }

  async addComment(input: {
    threadId: string;
    authorId: string;
    authorName: string;
    body: string;
  }): Promise<CommentRecord | null> {
    const thread = this.threads.get(input.threadId);
    if (!thread) return null;
    const now = new Date().toISOString();
    const comment: CommentRecord = {
      id: crypto.randomUUID(),
      threadId: thread.id,
      authorId: input.authorId,
      authorName: input.authorName,
      body: input.body,
      createdAt: now,
    };
    thread.comments.push(comment);
    thread.updatedAt = now;
    return comment;
  }

  async setThreadStatus(
    threadId: string,
    status: "open" | "resolved",
  ): Promise<CommentThreadRecord | null> {
    const thread = this.threads.get(threadId);
    if (!thread) return null;
    thread.status = status;
    thread.updatedAt = new Date().toISOString();
    return thread;
  }

  async getWorkspaceEnvironment(
    workspaceId: string,
    stage: string,
  ): Promise<WorkspaceEnvironmentRecord | null> {
    return this.environments.get(`${workspaceId}:${stage}`) ?? null;
  }

  async upsertWorkspaceEnvironment(
    input: Omit<WorkspaceEnvironmentRecord, "updatedAt">,
  ): Promise<WorkspaceEnvironmentRecord> {
    const record: WorkspaceEnvironmentRecord = {
      ...input,
      updatedAt: new Date().toISOString(),
    };
    this.environments.set(`${input.workspaceId}:${input.stage}`, record);
    return record;
  }

  async getDeployLock(stackId: string, stage: string): Promise<DeployLockRecord | null> {
    const lock = this.deployLocks.get(`${stackId}:${stage}`);
    if (!lock) return null;
    if (Date.parse(lock.expiresAt) <= Date.now()) {
      this.deployLocks.delete(`${stackId}:${stage}`);
      return null;
    }
    return lock;
  }

  async acquireDeployLock(input: {
    stackId: string;
    stage: string;
    holderUserId: string;
    holderName: string;
    runId: string;
    graphHash: string;
    ttlSeconds: number;
    now?: Date;
  }): Promise<
    { acquired: true; lock: DeployLockRecord } | { acquired: false; existing: DeployLockRecord }
  > {
    const now = input.now ?? new Date();
    const key = `${input.stackId}:${input.stage}`;
    const existing = this.deployLocks.get(key);
    if (existing && Date.parse(existing.expiresAt) > now.getTime()) {
      return { acquired: false, existing };
    }
    const lock: DeployLockRecord = {
      stackId: input.stackId,
      stage: input.stage,
      holderUserId: input.holderUserId,
      holderName: input.holderName,
      runId: input.runId,
      graphHash: input.graphHash,
      startedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + input.ttlSeconds * 1000).toISOString(),
    };
    this.deployLocks.set(key, lock);
    return { acquired: true, lock };
  }

  async releaseDeployLock(stackId: string, stage: string, runId?: string): Promise<boolean> {
    const key = `${stackId}:${stage}`;
    const existing = this.deployLocks.get(key);
    if (!existing) return false;
    if (runId && existing.runId !== runId) return false;
    return this.deployLocks.delete(key);
  }

  async listPolls(proposalId: string): Promise<PollRecord[]> {
    return Array.from(this.polls.values()).filter((p) => p.proposalId === proposalId);
  }

  async getPoll(pollId: string): Promise<PollRecord | null> {
    return this.polls.get(pollId) ?? null;
  }

  async createPoll(input: {
    stackId: string;
    proposalId: string;
    question: string;
    options: PollOptionJson[];
    createdBy: string;
  }): Promise<PollRecord> {
    const record: PollRecord = {
      id: crypto.randomUUID(),
      stackId: input.stackId,
      proposalId: input.proposalId,
      question: input.question,
      status: "open",
      options: structuredClone(input.options),
      ballots: [],
      createdBy: input.createdBy,
      createdAt: new Date().toISOString(),
    };
    this.polls.set(record.id, record);
    return record;
  }

  async castPollVote(input: {
    pollId: string;
    userId: string;
    optionId: string;
    rationale: string;
  }): Promise<PollRecord | null> {
    const poll = this.polls.get(input.pollId);
    if (poll?.status !== "open") return null;
    const now = new Date().toISOString();
    poll.ballots = [
      ...poll.ballots.filter((b) => b.userId !== input.userId),
      {
        userId: input.userId,
        optionId: input.optionId,
        rationale: input.rationale,
        createdAt: now,
      },
    ];
    return poll;
  }

  async closePoll(pollId: string, winningOptionId?: string): Promise<PollRecord | null> {
    const poll = this.polls.get(pollId);
    if (!poll) return null;
    poll.status = "closed";
    if (winningOptionId) poll.winningOptionId = winningOptionId;
    poll.closedAt = new Date().toISOString();
    return poll;
  }

  async appendAuditLog(entry: Omit<AuditLogEntry, "id" | "createdAt">): Promise<AuditLogEntry> {
    const full: AuditLogEntry = {
      id: crypto.randomUUID(),
      ...entry,
      createdAt: new Date().toISOString(),
    };
    this.auditLogs.push(full);
    return full;
  }

  async findPlatformAdmin(userId: string): Promise<PlatformAdminRecord | null> {
    return this.platformAdmins.get(userId) ?? null;
  }

  async bootstrapSeedPlatformAdmin(
    userId: string,
    email: string,
    seedEmail: string,
  ): Promise<PlatformAdminRecord | null> {
    const normalizedSeed = seedEmail.trim().toLowerCase();
    if (!normalizedSeed || email.trim().toLowerCase() !== normalizedSeed) return null;
    if (this.platformAdmins.size > 0) return this.platformAdmins.get(userId) ?? null;
    const record: PlatformAdminRecord = {
      userId,
      email: email.trim().toLowerCase(),
      role: "superadmin",
      note: "auto-granted from seed email",
      createdAt: new Date().toISOString(),
    };
    this.platformAdmins.set(userId, record);
    return record;
  }

  async listPlatformOrgs(filter?: {
    search?: string;
    status?: "all" | "active" | "suspended";
    limit?: number;
    offset?: number;
  }): Promise<PlatformOrgSummary[]> {
    const q = filter?.search?.trim().toLowerCase() ?? "";
    const status = filter?.status ?? "all";
    const items: PlatformOrgSummary[] = [];
    for (const org of this.orgs.values()) {
      const suspended = Boolean(org.suspendedAt);
      if (status === "suspended" && !suspended) continue;
      if (status === "active" && suspended) continue;
      if (q && !org.name.toLowerCase().includes(q) && !org.slug.toLowerCase().includes(q)) {
        continue;
      }
      const ent = this.entitlements.get(org.id);
      const memberCount = Array.from(this.memberships.values()).filter(
        (m) => m.orgId === org.id,
      ).length;
      const stackCount = Array.from(this.stacks.values()).filter((s) => s.orgId === org.id).length;
      items.push({
        id: org.id,
        slug: org.slug,
        name: org.name,
        kind: org.slug.startsWith("ba:") ? "team" : "personal",
        ownerName: null,
        ownerEmail: null,
        plan: ent?.plan ?? "free",
        status: ent?.status ?? "active",
        seatLimit: ent?.seatLimit ?? 1,
        graceUntil: ent?.graceUntil ?? null,
        stripeCustomerId: ent?.stripeCustomerId ?? null,
        stripeSubscriptionId: ent?.stripeSubscriptionId ?? null,
        memberCount,
        stackCount,
        suspendedAt: org.suspendedAt ?? null,
        suspensionReason: org.suspensionReason ?? null,
        createdAt: org.createdAt ?? new Date().toISOString(),
      });
    }
    const offset = filter?.offset ?? 0;
    const limit = filter?.limit ?? 50;
    return items.slice(offset, offset + limit);
  }

  async getPlatformOrgDetail(orgId: string): Promise<PlatformOrgDetail | null> {
    const org = this.orgs.get(orgId);
    if (!org) return null;
    const ent: EntitlementRecord = this.entitlements.get(orgId) ?? {
      orgId,
      plan: "free",
      status: "active",
      seatLimit: 1,
      policyDefaults: {
        minArchitectApprovals: 1,
        requireSecondPersonForSecurityWaiver: true,
        dismissStaleApprovals: true,
      },
    };
    const members: PlatformOrgMember[] = Array.from(this.memberships.values())
      .filter((m) => m.orgId === orgId)
      .map((m) => ({ userId: m.userId, role: m.role }));
    const stacks = Array.from(this.stacks.values())
      .filter((s) => s.orgId === orgId)
      .map((s) => ({ id: s.id, name: s.name, slug: s.slug }));
    const audit = this.platformAuditLogs
      .filter((e) => e.orgId === orgId)
      .slice(-20)
      .reverse();
    return {
      org: {
        id: org.id,
        slug: org.slug,
        name: org.name,
        kind: org.slug.startsWith("ba:") ? "team" : "personal",
        ownerName: members.find((m) => m.role === "owner")?.name ?? null,
        ownerEmail: members.find((m) => m.role === "owner")?.email ?? null,
        plan: ent.plan,
        status: ent.status,
        seatLimit: ent.seatLimit,
        graceUntil: ent.graceUntil ?? null,
        stripeCustomerId: ent.stripeCustomerId ?? null,
        stripeSubscriptionId: ent.stripeSubscriptionId ?? null,
        memberCount: members.length,
        stackCount: stacks.length,
        suspendedAt: org.suspendedAt ?? null,
        suspensionReason: org.suspensionReason ?? null,
        createdAt: org.createdAt ?? new Date().toISOString(),
      },
      entitlement: ent,
      members,
      stacks,
      audit,
    };
  }

  async suspendOrg(orgId: string, reason: string): Promise<boolean> {
    const org = this.orgs.get(orgId);
    if (!org || org.suspendedAt) return false;
    org.suspendedAt = new Date().toISOString();
    org.suspensionReason = reason;
    return true;
  }

  async reactivateOrg(orgId: string): Promise<boolean> {
    const org = this.orgs.get(orgId);
    if (!org?.suspendedAt) return false;
    org.suspendedAt = null;
    org.suspensionReason = null;
    return true;
  }

  async appendPlatformAuditLog(
    entry: Omit<PlatformAuditLogEntry, "id" | "createdAt">,
  ): Promise<PlatformAuditLogEntry> {
    const full: PlatformAuditLogEntry = {
      id: crypto.randomUUID(),
      ...entry,
      createdAt: new Date().toISOString(),
    };
    this.platformAuditLogs.push(full);
    return full;
  }

  async listPlatformAuditLogs(input?: {
    orgId?: string;
    limit?: number;
  }): Promise<PlatformAuditLogEntry[]> {
    const filtered = input?.orgId
      ? this.platformAuditLogs.filter((e) => e.orgId === input.orgId)
      : this.platformAuditLogs;
    const limit = input?.limit ?? 50;
    return filtered.slice(-limit).reverse();
  }
}
