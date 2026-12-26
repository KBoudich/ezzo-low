import type { Graph } from "@ezzo-low/graph";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { ProposalImpactCard } from "../impact";
import {
  type AuditLogEntry,
  type ChallengeRecord,
  type CommentRecord,
  type CommentThreadRecord,
  type ControlPlaneStore,
  DEFAULT_TRIAL_MS,
  type DeployLockRecord,
  type EntitlementRecord,
  type MembershipRecord,
  type PlatformAdminRecord,
  type PlatformAuditLogEntry,
  type PlatformOrgDetail,
  type PlatformOrgMember,
  type PlatformOrgSummary,
  type PollRecord,
  type ProposalRecord,
  type StackRecord,
  type VoteRecord,
  type WorkspaceEnvironmentRecord,
} from "../store";
import { baMember, baOrganization, baUser } from "./authSchema";
import {
  type Anchor,
  auditLogs,
  type ChallengeLens,
  type ChallengeSeverity,
  challenges,
  comments,
  commentThreads,
  deployLocks,
  memberships,
  organizations,
  orgEntitlements,
  type PollOptionJson,
  platformAdmins,
  platformAuditLogs,
  polls,
  proposals,
  stacks,
  votes,
  WORKSPACE_ROLES,
  type WorkspaceRole,
  workspaceEnvironments,
  workspaces,
} from "./schema";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BA_ORG_SLUG_PREFIX = "ba:";

function normalizeWorkspaceRole(raw: string | null | undefined): WorkspaceRole {
  if (!raw) return "builder";
  for (const part of raw.split(",")) {
    const trimmed = part.trim().toLowerCase();
    if ((WORKSPACE_ROLES as readonly string[]).includes(trimmed)) {
      return trimmed as WorkspaceRole;
    }
  }
  return "builder";
}

// Driver-agnostic Drizzle PostgreSQL database type (works with Neon HTTP/WS, Hyperdrive + pg/postgres-js)
export type DrizzlePgDb = PgDatabase<PgQueryResultHKT, Record<string, unknown>>;

/**
 * Production PostgreSQL implementation of `ControlPlaneStore` backed by Drizzle ORM
 * (Neon Postgres via Cloudflare Hyperdrive).
 */
export class DrizzleControlPlaneStore implements ControlPlaneStore {
  constructor(private readonly db: DrizzlePgDb) {}

  async getStack(stackId: string): Promise<StackRecord | null> {
    const rows = await this.db
      .select({
        id: stacks.id,
        orgId: workspaces.orgId,
        workspaceId: stacks.workspaceId,
        slug: stacks.slug,
        name: stacks.name,
        protectedMain: stacks.protectedMain,
        headGraph: stacks.headGraph,
        githubRepoFullName: stacks.githubRepoFullName,
        githubPrMirrorEnabled: stacks.githubPrMirrorEnabled,
        createdAt: stacks.createdAt,
        updatedAt: stacks.updatedAt,
      })
      .from(stacks)
      .innerJoin(workspaces, eq(stacks.workspaceId, workspaces.id))
      .where(eq(stacks.id, stackId))
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      orgId: row.orgId,
      workspaceId: row.workspaceId,
      slug: row.slug,
      name: row.name,
      protectedMain: row.protectedMain,
      ...(row.headGraph ? { headGraph: row.headGraph } : {}),
      ...(row.githubRepoFullName ? { githubRepoFullName: row.githubRepoFullName } : {}),
      githubPrMirrorEnabled: row.githubPrMirrorEnabled,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async createStack(input: {
    orgId: string;
    workspaceId?: string;
    slug: string;
    name: string;
    headGraph: Graph;
    protectedMain?: boolean;
  }): Promise<StackRecord> {
    let workspaceId = input.workspaceId;
    if (!workspaceId) {
      const wsRows = await this.db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.orgId, input.orgId))
        .limit(1);
      if (wsRows[0]) {
        workspaceId = wsRows[0].id;
      } else {
        const [createdWs] = await this.db
          .insert(workspaces)
          .values({ orgId: input.orgId, slug: "default", name: "Default" })
          .returning({ id: workspaces.id });
        workspaceId = createdWs!.id;
      }
    }
    const [row] = await this.db
      .insert(stacks)
      .values({
        workspaceId,
        slug: input.slug,
        name: input.name,
        protectedMain: input.protectedMain ?? false,
        headGraph: input.headGraph,
      })
      .returning();
    return {
      id: row!.id,
      orgId: input.orgId,
      workspaceId: row!.workspaceId,
      slug: row!.slug,
      name: row!.name,
      protectedMain: row!.protectedMain,
      ...(row!.headGraph ? { headGraph: row!.headGraph } : {}),
      ...(row!.githubRepoFullName ? { githubRepoFullName: row!.githubRepoFullName } : {}),
      githubPrMirrorEnabled: row!.githubPrMirrorEnabled,
      createdAt: row!.createdAt.toISOString(),
      updatedAt: row!.updatedAt.toISOString(),
    };
  }

  async updateStackHeadGraph(
    stackId: string,
    graph: Graph,
    name?: string,
  ): Promise<StackRecord | null> {
    await this.db
      .update(stacks)
      .set({ headGraph: graph, ...(name ? { name } : {}), updatedAt: new Date() })
      .where(eq(stacks.id, stackId));
    return this.getStack(stackId);
  }

  async deleteStack(stackId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(stacks)
      .where(eq(stacks.id, stackId))
      .returning({ id: stacks.id });
    return deleted.length > 0;
  }

  async bootstrapPersonalOrg(input: {
    userId: string;
    name: string;
  }): Promise<{ orgId: string; workspaceId: string; role: WorkspaceRole }> {
    const existing = await this.db
      .select({
        orgId: memberships.orgId,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(organizations, eq(memberships.orgId, organizations.id))
      .where(
        and(
          eq(memberships.userId, input.userId),
          sql`${organizations.slug} NOT LIKE ${`${BA_ORG_SLUG_PREFIX}%`}`,
        ),
      )
      .orderBy(asc(organizations.createdAt))
      .limit(1);
    if (existing[0]) {
      const wsRows = await this.db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.orgId, existing[0].orgId))
        .limit(1);
      const workspaceId =
        wsRows[0]?.id ??
        (
          await this.db
            .insert(workspaces)
            .values({ orgId: existing[0].orgId, slug: "default", name: "Default" })
            .returning({ id: workspaces.id })
        )[0]!.id;
      return { orgId: existing[0].orgId, workspaceId, role: existing[0].role };
    }

    const baseSlug =
      input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "workspace";
    const slug = `${baseSlug}-${crypto.randomUUID().slice(0, 6)}`;
    const [org] = await this.db
      .insert(organizations)
      .values({ slug, name: `${input.name}'s Workspace` })
      .returning({ id: organizations.id });
    const orgId = org!.id;

    await this.db.insert(memberships).values({ orgId, userId: input.userId, role: "owner" });
    await this.db.insert(orgEntitlements).values({
      orgId,
      plan: "team",
      status: "trialing",
      seatLimit: 5,
      graceUntil: new Date(Date.now() + DEFAULT_TRIAL_MS),
      policyDefaults: {
        minArchitectApprovals: 1,
        requireSecondPersonForSecurityWaiver: true,
        dismissStaleApprovals: true,
      },
    });
    const [ws] = await this.db
      .insert(workspaces)
      .values({ orgId, slug: "default", name: "Default" })
      .returning({ id: workspaces.id });
    return { orgId, workspaceId: ws!.id, role: "owner" };
  }

  async listStacksForOrg(orgId: string): Promise<StackRecord[]> {
    const rows = await this.db
      .select({
        id: stacks.id,
        orgId: workspaces.orgId,
        workspaceId: stacks.workspaceId,
        slug: stacks.slug,
        name: stacks.name,
        protectedMain: stacks.protectedMain,
        headGraph: stacks.headGraph,
        githubRepoFullName: stacks.githubRepoFullName,
        githubPrMirrorEnabled: stacks.githubPrMirrorEnabled,
        createdAt: stacks.createdAt,
        updatedAt: stacks.updatedAt,
      })
      .from(stacks)
      .innerJoin(workspaces, eq(stacks.workspaceId, workspaces.id))
      .where(eq(workspaces.orgId, orgId))
      .orderBy(desc(stacks.updatedAt));

    return rows.map((row) => ({
      id: row.id,
      orgId: row.orgId,
      workspaceId: row.workspaceId,
      slug: row.slug,
      name: row.name,
      protectedMain: row.protectedMain,
      ...(row.headGraph ? { headGraph: row.headGraph } : {}),
      ...(row.githubRepoFullName ? { githubRepoFullName: row.githubRepoFullName } : {}),
      githubPrMirrorEnabled: row.githubPrMirrorEnabled,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async resolveOrgId(orgIdOrExternalId: string, userId: string): Promise<string | null> {
    if (UUID_RE.test(orgIdOrExternalId)) {
      return orgIdOrExternalId;
    }

    const [baOrg] = await this.db
      .select({ id: baOrganization.id, name: baOrganization.name })
      .from(baOrganization)
      .where(eq(baOrganization.id, orgIdOrExternalId))
      .limit(1);
    if (!baOrg) return null;

    const [member] = await this.db
      .select({ role: baMember.role })
      .from(baMember)
      .where(and(eq(baMember.organizationId, baOrg.id), eq(baMember.userId, userId)))
      .limit(1);
    if (!member) return null;

    const slug = `${BA_ORG_SLUG_PREFIX}${baOrg.id}`;
    await this.db
      .insert(organizations)
      .values({ slug, name: baOrg.name })
      .onConflictDoNothing({ target: organizations.slug });

    const [org] = await this.db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, slug))
      .limit(1);
    if (!org) return null;

    const existingWs = await this.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.orgId, org.id))
      .limit(1);
    if (!existingWs[0]) {
      await this.db
        .insert(workspaces)
        .values({ orgId: org.id, slug: "default", name: "Default" })
        .onConflictDoNothing();
    }

    await this.db
      .insert(orgEntitlements)
      .values({
        orgId: org.id,
        plan: "team",
        status: "trialing",
        seatLimit: 5,
        graceUntil: new Date(Date.now() + DEFAULT_TRIAL_MS),
        policyDefaults: {
          minArchitectApprovals: 1,
          requireSecondPersonForSecurityWaiver: true,
          dismissStaleApprovals: true,
        },
      })
      .onConflictDoNothing({ target: orgEntitlements.orgId });

    const role = normalizeWorkspaceRole(member.role);
    await this.db
      .insert(memberships)
      .values({ orgId: org.id, userId, role })
      .onConflictDoUpdate({
        target: [memberships.orgId, memberships.userId],
        set: { role },
      });

    return org.id;
  }

  async getMembership(orgId: string, userId: string): Promise<MembershipRecord | null> {
    let resolvedOrgId = orgId;
    if (!UUID_RE.test(resolvedOrgId)) {
      const mapped = await this.resolveOrgId(resolvedOrgId, userId);
      if (!mapped) return null;
      resolvedOrgId = mapped;
    }

    const rows = await this.db
      .select()
      .from(memberships)
      .where(and(eq(memberships.orgId, resolvedOrgId), eq(memberships.userId, userId)))
      .limit(1);
    const row = rows[0];
    if (row) return { orgId: row.orgId, userId: row.userId, role: row.role };

    // If this control-plane org is backed by a Better Auth organization, lazily sync newly accepted members
    const [org] = await this.db
      .select({ slug: organizations.slug })
      .from(organizations)
      .where(eq(organizations.id, resolvedOrgId))
      .limit(1);
    if (org?.slug.startsWith(BA_ORG_SLUG_PREFIX)) {
      const synced = await this.resolveOrgId(org.slug.slice(BA_ORG_SLUG_PREFIX.length), userId);
      if (synced) {
        const syncedRows = await this.db
          .select()
          .from(memberships)
          .where(and(eq(memberships.orgId, synced), eq(memberships.userId, userId)))
          .limit(1);
        const syncedRow = syncedRows[0];
        if (syncedRow) {
          return { orgId: syncedRow.orgId, userId: syncedRow.userId, role: syncedRow.role };
        }
      }
    }

    return null;
  }

  async listMemberships(orgId: string): Promise<MembershipRecord[]> {
    const rows = await this.db.select().from(memberships).where(eq(memberships.orgId, orgId));
    return rows.map((r) => ({ orgId: r.orgId, userId: r.userId, role: r.role }));
  }

  async deleteMembership(orgId: string, userId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(memberships)
      .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)))
      .returning({ userId: memberships.userId });
    return deleted.length > 0;
  }

  async getEntitlement(orgId: string): Promise<EntitlementRecord | null> {
    const rows = await this.db
      .select()
      .from(orgEntitlements)
      .where(eq(orgEntitlements.orgId, orgId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      orgId: row.orgId,
      plan: row.plan,
      status: row.status,
      seatLimit: row.seatLimit,
      policyDefaults: row.policyDefaults,
      graceUntil: row.graceUntil ? row.graceUntil.toISOString() : null,
      ...(row.stripeCustomerId ? { stripeCustomerId: row.stripeCustomerId } : {}),
      ...(row.stripeSubscriptionId ? { stripeSubscriptionId: row.stripeSubscriptionId } : {}),
    };
  }

  async upsertEntitlement(record: EntitlementRecord): Promise<EntitlementRecord> {
    const graceDate = record.graceUntil ? new Date(record.graceUntil) : null;
    await this.db
      .insert(orgEntitlements)
      .values({
        orgId: record.orgId,
        plan: record.plan,
        status: record.status,
        seatLimit: record.seatLimit,
        policyDefaults: record.policyDefaults,
        stripeCustomerId: record.stripeCustomerId ?? null,
        stripeSubscriptionId: record.stripeSubscriptionId ?? null,
        graceUntil: graceDate,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: orgEntitlements.orgId,
        set: {
          plan: record.plan,
          status: record.status,
          seatLimit: record.seatLimit,
          policyDefaults: record.policyDefaults,
          stripeCustomerId: record.stripeCustomerId ?? null,
          stripeSubscriptionId: record.stripeSubscriptionId ?? null,
          graceUntil: graceDate,
          updatedAt: new Date(),
        },
      });
    return record;
  }

  private mapProposal(row: typeof proposals.$inferSelect): ProposalRecord {
    return {
      id: row.id,
      stackId: row.stackId,
      authorId: row.authorId,
      title: row.title,
      description: row.description,
      ...(row.parentChallengeId ? { parentChallengeId: row.parentChallengeId } : {}),
      status: row.status,
      baseGraph: row.baseGraph,
      headGraph: row.headGraph,
      headHash: row.headHash,
      ...(row.impact ? { impact: row.impact } : {}),
      ...(row.githubPrNumber !== null ? { githubPrNumber: row.githubPrNumber } : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listProposals(stackId: string): Promise<ProposalRecord[]> {
    const rows = await this.db
      .select()
      .from(proposals)
      .where(eq(proposals.stackId, stackId))
      .orderBy(asc(proposals.createdAt));
    return rows.map((r) => this.mapProposal(r));
  }

  async getProposal(proposalId: string): Promise<ProposalRecord | null> {
    const rows = await this.db
      .select()
      .from(proposals)
      .where(eq(proposals.id, proposalId))
      .limit(1);
    return rows[0] ? this.mapProposal(rows[0]) : null;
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
    const rows = await this.db
      .insert(proposals)
      .values({
        stackId: input.stackId,
        authorId: input.authorId,
        title: input.title,
        description: input.description ?? "",
        parentChallengeId: input.parentChallengeId ?? null,
        status: "draft",
        baseGraph: input.baseGraph,
        headGraph: input.headGraph,
        headHash: input.headHash,
        impact: input.impact ?? null,
      })
      .returning();
    return this.mapProposal(rows[0]!);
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
    const rows = await this.db
      .update(proposals)
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.headGraph !== undefined ? { headGraph: patch.headGraph } : {}),
        ...(patch.headHash !== undefined ? { headHash: patch.headHash } : {}),
        ...(patch.impact !== undefined ? { impact: patch.impact } : {}),
        ...(patch.githubPrNumber !== undefined ? { githubPrNumber: patch.githubPrNumber } : {}),
        updatedAt: new Date(),
      })
      .where(eq(proposals.id, proposalId))
      .returning();
    return rows[0] ? this.mapProposal(rows[0]) : null;
  }

  private mapChallenge(row: typeof challenges.$inferSelect): ChallengeRecord {
    return {
      id: row.id,
      stackId: row.stackId,
      proposalId: row.proposalId,
      authorId: row.authorId,
      lens: row.lens,
      severity: row.severity,
      status: row.status,
      summary: row.summary,
      ...(row.anchor ? { anchor: row.anchor } : {}),
      ...(row.resolutionNote ? { resolutionNote: row.resolutionNote } : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listChallenges(proposalId: string): Promise<ChallengeRecord[]> {
    const rows = await this.db
      .select()
      .from(challenges)
      .where(eq(challenges.proposalId, proposalId))
      .orderBy(asc(challenges.createdAt));
    return rows.map((r) => this.mapChallenge(r));
  }

  async getChallenge(challengeId: string): Promise<ChallengeRecord | null> {
    const rows = await this.db
      .select()
      .from(challenges)
      .where(eq(challenges.id, challengeId))
      .limit(1);
    return rows[0] ? this.mapChallenge(rows[0]) : null;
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
    const rows = await this.db
      .insert(challenges)
      .values({
        stackId: input.stackId,
        proposalId: input.proposalId,
        authorId: input.authorId,
        lens: input.lens,
        severity: input.severity,
        status: "open",
        summary: input.summary,
        anchor: input.anchor ?? null,
      })
      .returning();
    return this.mapChallenge(rows[0]!);
  }

  async updateChallenge(
    challengeId: string,
    patch: Partial<Pick<ChallengeRecord, "status" | "resolutionNote">>,
  ): Promise<ChallengeRecord | null> {
    const rows = await this.db
      .update(challenges)
      .set({
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.resolutionNote !== undefined ? { resolutionNote: patch.resolutionNote } : {}),
        updatedAt: new Date(),
      })
      .where(eq(challenges.id, challengeId))
      .returning();
    return rows[0] ? this.mapChallenge(rows[0]) : null;
  }

  async listVotes(proposalId: string): Promise<VoteRecord[]> {
    const rows = await this.db
      .select()
      .from(votes)
      .where(eq(votes.proposalId, proposalId))
      .orderBy(asc(votes.createdAt));
    return rows.map((r) => ({
      proposalId: r.proposalId,
      userId: r.userId,
      ballot: r.ballot,
      rationale: r.rationale,
      evaluatedHeadHash: r.evaluatedHeadHash,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async upsertVote(input: Omit<VoteRecord, "createdAt">): Promise<VoteRecord> {
    const rows = await this.db
      .insert(votes)
      .values({
        proposalId: input.proposalId,
        userId: input.userId,
        ballot: input.ballot,
        rationale: input.rationale,
        evaluatedHeadHash: input.evaluatedHeadHash,
      })
      .onConflictDoUpdate({
        target: [votes.proposalId, votes.userId],
        set: {
          ballot: input.ballot,
          rationale: input.rationale,
          evaluatedHeadHash: input.evaluatedHeadHash,
          createdAt: new Date(),
        },
      })
      .returning();
    const row = rows[0]!;
    return {
      proposalId: row.proposalId,
      userId: row.userId,
      ballot: row.ballot,
      rationale: row.rationale,
      evaluatedHeadHash: row.evaluatedHeadHash,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async nextAdrSequence(stackId: string): Promise<number> {
    const rows = await this.db
      .update(stacks)
      .set({ adrSequence: sql`${stacks.adrSequence} + 1` })
      .where(eq(stacks.id, stackId))
      .returning({ adrSequence: stacks.adrSequence });
    return rows[0]?.adrSequence ?? 1;
  }

  async listThreads(stackId: string, proposalId?: string): Promise<CommentThreadRecord[]> {
    const whereClause = proposalId
      ? and(eq(commentThreads.stackId, stackId), eq(commentThreads.proposalId, proposalId))
      : eq(commentThreads.stackId, stackId);
    const threadRows = await this.db
      .select()
      .from(commentThreads)
      .where(whereClause)
      .orderBy(asc(commentThreads.createdAt));
    if (threadRows.length === 0) return [];

    const threadIds = threadRows.map((t) => t.id);
    const commentRows = await this.db
      .select()
      .from(comments)
      .where(inArray(comments.threadId, threadIds))
      .orderBy(asc(comments.createdAt));

    const byThread = new Map<string, CommentRecord[]>();
    for (const c of commentRows) {
      const list = byThread.get(c.threadId) ?? [];
      list.push({
        id: c.id,
        threadId: c.threadId,
        authorId: c.authorId,
        authorName: c.authorName,
        body: c.body,
        createdAt: c.createdAt.toISOString(),
      });
      byThread.set(c.threadId, list);
    }

    return threadRows.map((t) => ({
      id: t.id,
      stackId: t.stackId,
      ...(t.proposalId ? { proposalId: t.proposalId } : {}),
      authorId: t.authorId,
      anchor: t.anchor,
      status: t.status,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      comments: byThread.get(t.id) ?? [],
    }));
  }

  async getThread(threadId: string): Promise<CommentThreadRecord | null> {
    const rows = await this.db
      .select()
      .from(commentThreads)
      .where(eq(commentThreads.id, threadId))
      .limit(1);
    const t = rows[0];
    if (!t) return null;

    const commentRows = await this.db
      .select()
      .from(comments)
      .where(eq(comments.threadId, threadId))
      .orderBy(asc(comments.createdAt));

    return {
      id: t.id,
      stackId: t.stackId,
      ...(t.proposalId ? { proposalId: t.proposalId } : {}),
      authorId: t.authorId,
      anchor: t.anchor,
      status: t.status,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      comments: commentRows.map((c) => ({
        id: c.id,
        threadId: c.threadId,
        authorId: c.authorId,
        authorName: c.authorName,
        body: c.body,
        createdAt: c.createdAt.toISOString(),
      })),
    };
  }

  async createThread(input: {
    stackId: string;
    proposalId?: string;
    authorId: string;
    authorName: string;
    anchor: Anchor;
    body: string;
  }): Promise<CommentThreadRecord> {
    const threadRows = await this.db
      .insert(commentThreads)
      .values({
        stackId: input.stackId,
        proposalId: input.proposalId ?? null,
        authorId: input.authorId,
        anchor: input.anchor,
        status: "open",
      })
      .returning();
    const t = threadRows[0]!;
    const commentRows = await this.db
      .insert(comments)
      .values({
        threadId: t.id,
        authorId: input.authorId,
        authorName: input.authorName,
        body: input.body,
      })
      .returning();
    const c = commentRows[0]!;

    return {
      id: t.id,
      stackId: t.stackId,
      ...(t.proposalId ? { proposalId: t.proposalId } : {}),
      authorId: t.authorId,
      anchor: t.anchor,
      status: t.status,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      comments: [
        {
          id: c.id,
          threadId: c.threadId,
          authorId: c.authorId,
          authorName: c.authorName,
          body: c.body,
          createdAt: c.createdAt.toISOString(),
        },
      ],
    };
  }

  async addComment(input: {
    threadId: string;
    authorId: string;
    authorName: string;
    body: string;
  }): Promise<CommentRecord | null> {
    const rows = await this.db
      .insert(comments)
      .values({
        threadId: input.threadId,
        authorId: input.authorId,
        authorName: input.authorName,
        body: input.body,
      })
      .returning();
    const c = rows[0];
    if (!c) return null;
    await this.db
      .update(commentThreads)
      .set({ updatedAt: new Date() })
      .where(eq(commentThreads.id, input.threadId));
    return {
      id: c.id,
      threadId: c.threadId,
      authorId: c.authorId,
      authorName: c.authorName,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    };
  }

  async setThreadStatus(
    threadId: string,
    status: "open" | "resolved",
  ): Promise<CommentThreadRecord | null> {
    const rows = await this.db
      .update(commentThreads)
      .set({ status, updatedAt: new Date() })
      .where(eq(commentThreads.id, threadId))
      .returning({ id: commentThreads.id });
    if (rows.length === 0) return null;
    return this.getThread(threadId);
  }

  async getWorkspaceEnvironment(
    workspaceId: string,
    stage: string,
  ): Promise<WorkspaceEnvironmentRecord | null> {
    const rows = await this.db
      .select()
      .from(workspaceEnvironments)
      .where(
        and(
          eq(workspaceEnvironments.workspaceId, workspaceId),
          eq(workspaceEnvironments.stage, stage),
        ),
      )
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      workspaceId: r.workspaceId,
      stage: r.stage,
      ...(r.awsAccountId ? { awsAccountId: r.awsAccountId } : {}),
      ...(r.oidcRoleArn ? { oidcRoleArn: r.oidcRoleArn } : {}),
      ...(r.cloudflareAccountId ? { cloudflareAccountId: r.cloudflareAccountId } : {}),
      minDeployRole: r.minDeployRole,
      updatedBy: r.updatedBy,
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async upsertWorkspaceEnvironment(
    input: Omit<WorkspaceEnvironmentRecord, "updatedAt">,
  ): Promise<WorkspaceEnvironmentRecord> {
    const now = new Date();
    await this.db
      .insert(workspaceEnvironments)
      .values({
        workspaceId: input.workspaceId,
        stage: input.stage,
        awsAccountId: input.awsAccountId ?? null,
        oidcRoleArn: input.oidcRoleArn ?? null,
        cloudflareAccountId: input.cloudflareAccountId ?? null,
        minDeployRole: input.minDeployRole,
        updatedBy: input.updatedBy,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [workspaceEnvironments.workspaceId, workspaceEnvironments.stage],
        set: {
          awsAccountId: input.awsAccountId ?? null,
          oidcRoleArn: input.oidcRoleArn ?? null,
          cloudflareAccountId: input.cloudflareAccountId ?? null,
          minDeployRole: input.minDeployRole,
          updatedBy: input.updatedBy,
          updatedAt: now,
        },
      });
    return { ...input, updatedAt: now.toISOString() };
  }

  private mapDeployLock(r: typeof deployLocks.$inferSelect): DeployLockRecord {
    return {
      stackId: r.stackId,
      stage: r.stage,
      holderUserId: r.holderUserId,
      holderName: r.holderName,
      runId: r.runId,
      graphHash: r.graphHash,
      startedAt: r.startedAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
    };
  }

  async getDeployLock(stackId: string, stage: string): Promise<DeployLockRecord | null> {
    const rows = await this.db
      .select()
      .from(deployLocks)
      .where(and(eq(deployLocks.stackId, stackId), eq(deployLocks.stage, stage)))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    if (r.expiresAt.getTime() <= Date.now()) {
      await this.db
        .delete(deployLocks)
        .where(and(eq(deployLocks.stackId, stackId), eq(deployLocks.stage, stage)));
      return null;
    }
    return this.mapDeployLock(r);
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
    const expiresAt = new Date(now.getTime() + input.ttlSeconds * 1000);
    // Atomic upsert: only overwrites an existing lock if it has already expired (`expires_at <= now`)
    const rows = await this.db
      .insert(deployLocks)
      .values({
        stackId: input.stackId,
        stage: input.stage,
        holderUserId: input.holderUserId,
        holderName: input.holderName,
        runId: input.runId,
        graphHash: input.graphHash,
        startedAt: now,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [deployLocks.stackId, deployLocks.stage],
        set: {
          holderUserId: input.holderUserId,
          holderName: input.holderName,
          runId: input.runId,
          graphHash: input.graphHash,
          startedAt: now,
          expiresAt,
        },
        where: lt(deployLocks.expiresAt, now),
      })
      .returning();

    if (rows[0]) {
      return { acquired: true, lock: this.mapDeployLock(rows[0]) };
    }
    const existing = await this.getDeployLock(input.stackId, input.stage);
    if (existing) return { acquired: false, existing };
    throw new Error("Deploy lock race: lock disappeared during contention");
  }

  async releaseDeployLock(stackId: string, stage: string, runId?: string): Promise<boolean> {
    const condition = runId
      ? and(
          eq(deployLocks.stackId, stackId),
          eq(deployLocks.stage, stage),
          eq(deployLocks.runId, runId),
        )
      : and(eq(deployLocks.stackId, stackId), eq(deployLocks.stage, stage));
    const deleted = await this.db
      .delete(deployLocks)
      .where(condition)
      .returning({ stackId: deployLocks.stackId });
    return deleted.length > 0;
  }

  private mapPoll(r: typeof polls.$inferSelect): PollRecord {
    return {
      id: r.id,
      stackId: r.stackId,
      proposalId: r.proposalId,
      question: r.question,
      status: r.status,
      ...(r.winningOptionId ? { winningOptionId: r.winningOptionId } : {}),
      options: r.options,
      ballots: r.ballots,
      createdBy: r.createdBy,
      createdAt: r.createdAt.toISOString(),
      ...(r.closedAt ? { closedAt: r.closedAt.toISOString() } : {}),
    };
  }

  async listPolls(proposalId: string): Promise<PollRecord[]> {
    const rows = await this.db
      .select()
      .from(polls)
      .where(eq(polls.proposalId, proposalId))
      .orderBy(asc(polls.createdAt));
    return rows.map((r) => this.mapPoll(r));
  }

  async getPoll(pollId: string): Promise<PollRecord | null> {
    const rows = await this.db.select().from(polls).where(eq(polls.id, pollId)).limit(1);
    return rows[0] ? this.mapPoll(rows[0]) : null;
  }

  async createPoll(input: {
    stackId: string;
    proposalId: string;
    question: string;
    options: PollOptionJson[];
    createdBy: string;
  }): Promise<PollRecord> {
    const rows = await this.db
      .insert(polls)
      .values({
        stackId: input.stackId,
        proposalId: input.proposalId,
        question: input.question,
        status: "open",
        options: input.options,
        ballots: [],
        createdBy: input.createdBy,
      })
      .returning();
    return this.mapPoll(rows[0]!);
  }

  async castPollVote(input: {
    pollId: string;
    userId: string;
    optionId: string;
    rationale: string;
  }): Promise<PollRecord | null> {
    const existing = await this.getPoll(input.pollId);
    if (existing?.status !== "open") return null;
    const nextBallots = [
      ...existing.ballots.filter((b) => b.userId !== input.userId),
      {
        userId: input.userId,
        optionId: input.optionId,
        rationale: input.rationale,
        createdAt: new Date().toISOString(),
      },
    ];
    const rows = await this.db
      .update(polls)
      .set({ ballots: nextBallots })
      .where(eq(polls.id, input.pollId))
      .returning();
    return rows[0] ? this.mapPoll(rows[0]) : null;
  }

  async closePoll(pollId: string, winningOptionId?: string): Promise<PollRecord | null> {
    const rows = await this.db
      .update(polls)
      .set({
        status: "closed",
        winningOptionId: winningOptionId ?? null,
        closedAt: new Date(),
      })
      .where(eq(polls.id, pollId))
      .returning();
    return rows[0] ? this.mapPoll(rows[0]) : null;
  }

  async appendAuditLog(entry: Omit<AuditLogEntry, "id" | "createdAt">): Promise<AuditLogEntry> {
    const rows = await this.db
      .insert(auditLogs)
      .values({
        orgId: entry.orgId,
        actorId: entry.actorId,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        metadata: entry.metadata ?? null,
      })
      .returning();
    const r = rows[0]!;
    return {
      id: r.id,
      orgId: r.orgId,
      actorId: r.actorId,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      ...(r.metadata ? { metadata: r.metadata } : {}),
      createdAt: r.createdAt.toISOString(),
    };
  }

  async findPlatformAdmin(userId: string): Promise<PlatformAdminRecord | null> {
    const rows = await this.db
      .select()
      .from(platformAdmins)
      .where(eq(platformAdmins.userId, userId))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      userId: r.userId,
      email: r.email,
      role: r.role,
      note: r.note,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async bootstrapSeedPlatformAdmin(
    userId: string,
    email: string,
    seedEmail: string,
  ): Promise<PlatformAdminRecord | null> {
    const normalizedSeed = seedEmail.trim().toLowerCase();
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedSeed || normalizedEmail !== normalizedSeed) return null;

    const existingCount = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(platformAdmins);
    if (Number(existingCount[0]?.total ?? 0) > 0) {
      return this.findPlatformAdmin(userId);
    }

    await this.db
      .insert(platformAdmins)
      .values({
        userId,
        email: normalizedEmail,
        role: "superadmin",
        note: "auto-granted from seed email",
      })
      .onConflictDoNothing();
    return this.findPlatformAdmin(userId);
  }

  async listPlatformOrgs(filter?: {
    search?: string;
    status?: "all" | "active" | "suspended";
    limit?: number;
    offset?: number;
  }): Promise<PlatformOrgSummary[]> {
    const search = filter?.search?.trim() ? `%${filter.search.trim()}%` : undefined;
    const status = filter?.status ?? "all";
    const where = and(
      search
        ? or(
            ilike(organizations.name, search),
            ilike(organizations.slug, search),
            sql`exists (
              select 1 from ${memberships}
              inner join ${baUser} on ${baUser.id} = ${memberships.userId}
              where ${memberships.orgId} = ${organizations.id}
                and (${baUser.email} ilike ${search} or ${baUser.name} ilike ${search})
            )`,
          )
        : undefined,
      status === "suspended" ? isNotNull(organizations.suspendedAt) : undefined,
      status === "active" ? isNull(organizations.suspendedAt) : undefined,
    );

    const rows = await this.db
      .select({
        id: organizations.id,
        slug: organizations.slug,
        name: organizations.name,
        suspendedAt: organizations.suspendedAt,
        suspensionReason: organizations.suspensionReason,
        createdAt: organizations.createdAt,
        plan: orgEntitlements.plan,
        status: orgEntitlements.status,
        seatLimit: orgEntitlements.seatLimit,
        graceUntil: orgEntitlements.graceUntil,
        stripeCustomerId: orgEntitlements.stripeCustomerId,
        stripeSubscriptionId: orgEntitlements.stripeSubscriptionId,
        ownerName: sql<string | null>`(
          select ${baUser.name} from ${memberships}
          inner join ${baUser} on ${baUser.id} = ${memberships.userId}
          where ${memberships.orgId} = ${organizations.id}
          order by case when ${memberships.role} = 'owner' then 0 else 1 end, ${memberships.createdAt} asc
          limit 1
        )`,
        ownerEmail: sql<string | null>`(
          select ${baUser.email} from ${memberships}
          inner join ${baUser} on ${baUser.id} = ${memberships.userId}
          where ${memberships.orgId} = ${organizations.id}
          order by case when ${memberships.role} = 'owner' then 0 else 1 end, ${memberships.createdAt} asc
          limit 1
        )`,
        memberCount: sql<number>`(select count(*)::int from ${memberships} where ${memberships.orgId} = ${organizations.id})`,
        stackCount: sql<number>`(select count(*)::int from ${stacks} inner join ${workspaces} on ${workspaces.id} = ${stacks.workspaceId} where ${workspaces.orgId} = ${organizations.id})`,
      })
      .from(organizations)
      .leftJoin(orgEntitlements, eq(orgEntitlements.orgId, organizations.id))
      .where(where)
      .orderBy(desc(organizations.createdAt))
      .limit(filter?.limit ?? 50)
      .offset(filter?.offset ?? 0);

    return rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      kind: r.slug.startsWith(BA_ORG_SLUG_PREFIX) ? "team" : "personal",
      ownerName: r.ownerName ?? null,
      ownerEmail: r.ownerEmail ?? null,
      plan: r.plan ?? "free",
      status: r.status ?? "active",
      seatLimit: r.seatLimit ?? 1,
      graceUntil: r.graceUntil ? r.graceUntil.toISOString() : null,
      stripeCustomerId: r.stripeCustomerId ?? null,
      stripeSubscriptionId: r.stripeSubscriptionId ?? null,
      memberCount: Number(r.memberCount ?? 0),
      stackCount: Number(r.stackCount ?? 0),
      suspendedAt: r.suspendedAt ? r.suspendedAt.toISOString() : null,
      suspensionReason: r.suspensionReason ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async getPlatformOrgDetail(orgId: string): Promise<PlatformOrgDetail | null> {
    if (!UUID_RE.test(orgId)) return null;
    const orgRows = await this.db
      .select()
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    const org = orgRows[0];
    if (!org) return null;

    const entitlement: EntitlementRecord = (await this.getEntitlement(orgId)) ?? {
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

    const memberRows = await this.db
      .select({
        userId: memberships.userId,
        role: memberships.role,
        createdAt: memberships.createdAt,
        name: baUser.name,
        email: baUser.email,
      })
      .from(memberships)
      .leftJoin(baUser, eq(baUser.id, memberships.userId))
      .where(eq(memberships.orgId, orgId));

    const members: PlatformOrgMember[] = memberRows.map((m) => ({
      userId: m.userId,
      role: m.role,
      name: m.name ?? null,
      email: m.email ?? null,
      createdAt: m.createdAt.toISOString(),
    }));

    const orgStacks = await this.listStacksForOrg(orgId);
    const audit = await this.listPlatformAuditLogs({ orgId, limit: 20 });
    const owner = members.find((m) => m.role === "owner") ?? members[0] ?? null;

    return {
      org: {
        id: org.id,
        slug: org.slug,
        name: org.name,
        kind: org.slug.startsWith(BA_ORG_SLUG_PREFIX) ? "team" : "personal",
        ownerName: owner?.name ?? null,
        ownerEmail: owner?.email ?? null,
        plan: entitlement.plan,
        status: entitlement.status,
        seatLimit: entitlement.seatLimit,
        graceUntil: entitlement.graceUntil ?? null,
        stripeCustomerId: entitlement.stripeCustomerId ?? null,
        stripeSubscriptionId: entitlement.stripeSubscriptionId ?? null,
        memberCount: members.length,
        stackCount: orgStacks.length,
        suspendedAt: org.suspendedAt ? org.suspendedAt.toISOString() : null,
        suspensionReason: org.suspensionReason ?? null,
        createdAt: org.createdAt.toISOString(),
      },
      entitlement,
      members,
      stacks: orgStacks.map((s) => ({ id: s.id, name: s.name, slug: s.slug })),
      audit,
    };
  }

  async suspendOrg(orgId: string, reason: string): Promise<boolean> {
    if (!UUID_RE.test(orgId)) return false;
    const rows = await this.db
      .update(organizations)
      .set({ suspendedAt: new Date(), suspensionReason: reason })
      .where(and(eq(organizations.id, orgId), isNull(organizations.suspendedAt)))
      .returning({ id: organizations.id });
    return rows.length > 0;
  }

  async reactivateOrg(orgId: string): Promise<boolean> {
    if (!UUID_RE.test(orgId)) return false;
    const rows = await this.db
      .update(organizations)
      .set({ suspendedAt: null, suspensionReason: null })
      .where(and(eq(organizations.id, orgId), isNotNull(organizations.suspendedAt)))
      .returning({ id: organizations.id });
    return rows.length > 0;
  }

  async appendPlatformAuditLog(
    entry: Omit<PlatformAuditLogEntry, "id" | "createdAt">,
  ): Promise<PlatformAuditLogEntry> {
    const rows = await this.db
      .insert(platformAuditLogs)
      .values({
        actorUserId: entry.actorUserId,
        actorEmail: entry.actorEmail,
        action: entry.action,
        orgId: entry.orgId ?? null,
        details: entry.details ?? null,
      })
      .returning();
    const r = rows[0]!;
    return {
      id: r.id,
      actorUserId: r.actorUserId,
      actorEmail: r.actorEmail,
      action: r.action,
      orgId: r.orgId ?? null,
      details: r.details ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async listPlatformAuditLogs(input?: {
    orgId?: string;
    limit?: number;
  }): Promise<PlatformAuditLogEntry[]> {
    const rows = await this.db
      .select()
      .from(platformAuditLogs)
      .where(input?.orgId ? eq(platformAuditLogs.orgId, input.orgId) : undefined)
      .orderBy(desc(platformAuditLogs.createdAt))
      .limit(input?.limit ?? 50);
    return rows.map((r) => ({
      id: r.id,
      actorUserId: r.actorUserId,
      actorEmail: r.actorEmail,
      action: r.action,
      orgId: r.orgId ?? null,
      details: r.details ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
