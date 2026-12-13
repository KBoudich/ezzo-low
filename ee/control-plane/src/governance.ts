import type { PolicyDefaults, WorkspaceRole } from "./db/schema";
import type { ChallengeRecord, ProposalRecord, VoteRecord } from "./store";

export interface QuorumEvaluation {
  mergeable: boolean;
  reasons: string[];
  freshApprovals: number;
  freshArchitectApprovals: number;
  staleApprovals: number;
  openBlockingChallenges: number;
  requestChangesCount: number;
}

export interface CounterProposalComparison {
  originalProposalId: string;
  counterProposalId: string;
  originalNodeCount: number;
  counterNodeCount: number;
  startupMonthlyDeltaUsd: number;
  idleMonthlyDeltaUsd: number;
  originalBlockingFindings: number;
  counterBlockingFindings: number;
}

function isArchitectOrHigher(role: WorkspaceRole | undefined): boolean {
  return role === "owner" || role === "admin" || role === "architect";
}

function isAdminOrOwner(role: WorkspaceRole | undefined): boolean {
  return role === "owner" || role === "admin";
}

function isChallengeResolved(status: ChallengeRecord["status"]): boolean {
  return status === "verified" || status === "risk_accepted";
}

/**
 * Evaluates server-enforced merge policies for a Change Proposal:
 * - Zero unresolved `blocking` challenges
 * - Fresh (non-stale) approvals matching `proposal.headHash`
 * - Minimum `Architect`+ approval count
 * - Budget threshold Admin/Owner sign-off
 * - Second-person `Architect`+ sign-off on new `SecurityWaiver`s or custom IAM `link.include` edits
 */
export function evaluateProposalQuorum(input: {
  proposal: ProposalRecord;
  challenges: ChallengeRecord[];
  votes: VoteRecord[];
  rolesByUserId: Map<string, WorkspaceRole>;
  policy: PolicyDefaults;
}): QuorumEvaluation {
  const { proposal, challenges, votes, rolesByUserId, policy } = input;
  const reasons: string[] = [];

  const openBlocking = challenges.filter(
    (c) => c.severity === "blocking" && !isChallengeResolved(c.status),
  );
  if (openBlocking.length > 0) {
    reasons.push(
      `${openBlocking.length} blocking challenge${openBlocking.length === 1 ? "" : "s"} must be verified or risk-accepted`,
    );
  }

  let freshApprovals = 0;
  let freshArchitectApprovals = 0;
  let freshSecondPersonArchitectApprovals = 0;
  let freshAdminApprovals = 0;
  let staleApprovals = 0;
  let requestChangesCount = 0;

  for (const vote of votes) {
    const isFresh = !policy.dismissStaleApprovals || vote.evaluatedHeadHash === proposal.headHash;
    const role = rolesByUserId.get(vote.userId);

    if (vote.ballot === "approve") {
      if (!isFresh) {
        staleApprovals += 1;
        continue;
      }
      freshApprovals += 1;
      if (isArchitectOrHigher(role)) {
        freshArchitectApprovals += 1;
        if (vote.userId !== proposal.authorId) {
          freshSecondPersonArchitectApprovals += 1;
        }
      }
      if (isAdminOrOwner(role)) {
        freshAdminApprovals += 1;
      }
    } else if (vote.ballot === "request_changes" && isFresh) {
      requestChangesCount += 1;
    }
  }

  if (freshArchitectApprovals < policy.minArchitectApprovals) {
    reasons.push(
      `Requires at least ${policy.minArchitectApprovals} fresh Architect approval${policy.minArchitectApprovals === 1 ? "" : "s"} (currently ${freshArchitectApprovals}${staleApprovals > 0 ? `, ${staleApprovals} stale` : ""})`,
    );
  }

  if (requestChangesCount > 0) {
    reasons.push(
      `${requestChangesCount} reviewer${requestChangesCount === 1 ? "" : "s"} requested changes on the current revision`,
    );
  }

  const budgetThreshold = policy.budgetApprovalThresholdUsd;
  const startupDelta = proposal.impact?.finops.startup.diffExpected ?? 0;
  if (budgetThreshold !== undefined && startupDelta > budgetThreshold && freshAdminApprovals < 1) {
    reasons.push(
      `FinOps startup delta (+$${startupDelta.toFixed(2)}/mo) exceeds workspace threshold ($${budgetThreshold.toFixed(2)}/mo); requires Admin/Owner approval`,
    );
  }

  const hasSecurityEscalation =
    (proposal.impact?.security.newWaiversCount ?? 0) > 0 ||
    (proposal.impact?.security.iamIncludeChangedNodeIds.length ?? 0) > 0;
  if (
    policy.requireSecondPersonForSecurityWaiver &&
    hasSecurityEscalation &&
    freshSecondPersonArchitectApprovals < 1
  ) {
    reasons.push(
      "New SecurityWaiver or custom IAM link.include change requires a second-person Architect approval (author cannot self-approve)",
    );
  }

  return {
    mergeable: reasons.length === 0,
    reasons,
    freshApprovals,
    freshArchitectApprovals,
    staleApprovals,
    openBlockingChallenges: openBlocking.length,
    requestChangesCount,
  };
}

/** Side-by-side comparison between an Original Proposal and a Challenger's Counter-Proposal. */
export function compareCounterProposal(
  original: ProposalRecord,
  counter: ProposalRecord,
): CounterProposalComparison {
  const origStartup = original.impact?.finops.startup.after.expected ?? 0;
  const counterStartup = counter.impact?.finops.startup.after.expected ?? 0;
  const origIdle = original.impact?.finops.idle.after.expected ?? 0;
  const counterIdle = counter.impact?.finops.idle.after.expected ?? 0;

  return {
    originalProposalId: original.id,
    counterProposalId: counter.id,
    originalNodeCount: original.headGraph.nodes.length,
    counterNodeCount: counter.headGraph.nodes.length,
    startupMonthlyDeltaUsd: Math.round((counterStartup - origStartup) * 100) / 100,
    idleMonthlyDeltaUsd: Math.round((counterIdle - origIdle) * 100) / 100,
    originalBlockingFindings: original.impact?.security.newBlocking.length ?? 0,
    counterBlockingFindings: counter.impact?.security.newBlocking.length ?? 0,
  };
}

function slugifyTitle(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "decision"
  );
}

/**
 * Generates a clean Git-ready Architecture Decision Record (`lowcode/decisions/NNNN-<slug>.md`)
 * preserving the *why* (context, FinOps/Security numbers, challenges addressed, and vote outcome).
 */
export function generateAdrMarkdown(input: {
  sequenceNumber: number;
  proposal: ProposalRecord;
  challenges: ChallengeRecord[];
  votes: VoteRecord[];
  mergedBy: string;
  date?: string;
}): { path: string; markdown: string } {
  const seq = String(input.sequenceNumber).padStart(4, "0");
  const slug = slugifyTitle(input.proposal.title);
  const path = `lowcode/decisions/${seq}-${slug}.md`;
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const impact = input.proposal.impact;

  const lines: string[] = [
    `# ADR-${seq}: ${input.proposal.title}`,
    "",
    `- **Date**: ${date}`,
    `- **Status**: Accepted (Merged by \`${input.mergedBy}\`)`,
    `- **Proposal ID**: \`${input.proposal.id}\``,
    `- **Evaluated Graph Hash**: \`${input.proposal.headHash.slice(0, 12)}\``,
    "",
    "## Context",
    input.proposal.description || "Infrastructure change proposed and reviewed in Ezzo Cloud.",
    "",
  ];

  if (impact) {
    lines.push(
      "## Impact Summary",
      `- **Nodes**: +${impact.diff.nodesAdded.length} added, ~${impact.diff.nodesModified.length} modified, -${impact.diff.nodesRemoved.length} removed`,
      `- **FinOps (Startup)**: $${impact.finops.startup.before.expected.toFixed(2)}/mo -> $${impact.finops.startup.after.expected.toFixed(2)}/mo (${impact.finops.startup.diffExpected >= 0 ? "+" : ""}$${impact.finops.startup.diffExpected.toFixed(2)}/mo)`,
      `- **Security**: ${impact.security.newBlocking.length} new blocking, ${impact.security.newWarnings.length} new warnings, ${impact.security.newWaiversCount} new waivers`,
      "",
    );
  }

  if (input.challenges.length > 0) {
    lines.push("## Challenges Addressed");
    for (const ch of input.challenges) {
      lines.push(
        `- **[${ch.lens}/${ch.severity}]** (${ch.status}): ${ch.summary}${ch.resolutionNote ? ` — *${ch.resolutionNote}*` : ""}`,
      );
    }
    lines.push("");
  }

  lines.push("## Vote Outcome");
  if (input.votes.length === 0) {
    lines.push("- No ballots recorded.");
  } else {
    for (const v of input.votes) {
      lines.push(`- \`${v.userId}\`: **${v.ballot}**${v.rationale ? ` — ${v.rationale}` : ""}`);
    }
  }

  return { path, markdown: `${lines.join("\n")}\n` };
}
