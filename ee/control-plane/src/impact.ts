import { type SecurityFinding, securityFindings } from "@ezzo-low/catalog";
import { type CostDelta, costDelta } from "@ezzo-low/finops";
import type { Files, Graph } from "@ezzo-low/graph";
import { diffGraphs, type GraphDiff } from "./graphDiff";

export interface SecurityImpactSummary {
  newBlocking: SecurityFinding[];
  newWarnings: SecurityFinding[];
  resolvedCount: number;
  newWaiversCount: number;
  iamIncludeChangedNodeIds: string[];
}

export interface FinOpsImpactSummary {
  idle: CostDelta;
  startup: CostDelta;
  growth: CostDelta;
}

export interface ProposalImpactCard {
  diff: GraphDiff;
  finops: FinOpsImpactSummary;
  security: SecurityImpactSummary;
}

function findingKey(f: SecurityFinding): string {
  return `${f.target}::${f.code}::${f.severity}`;
}

/**
 * Computes the automated FinOps + Security + Semantic Diff Impact Card for a Change Proposal.
 */
export function computeProposalImpact(
  base: Graph,
  head: Graph,
  files: Files = {},
): ProposalImpactCard {
  const diff = diffGraphs(base, head);

  const finops: FinOpsImpactSummary = {
    idle: costDelta(base, head, { preset: "idle" }),
    startup: costDelta(base, head, { preset: "startup" }),
    growth: costDelta(base, head, { preset: "growth" }),
  };

  const baseFindings = securityFindings(base, files);
  const headFindings = securityFindings(head, files);
  const baseKeys = new Set(baseFindings.filter((f) => !f.waived).map(findingKey));
  const headKeys = new Set(headFindings.filter((f) => !f.waived).map(findingKey));

  const newUnwaived = headFindings.filter((f) => !f.waived && !baseKeys.has(findingKey(f)));
  const resolvedCount = baseFindings.filter(
    (f) => !f.waived && !headKeys.has(findingKey(f)),
  ).length;

  return {
    diff,
    finops,
    security: {
      newBlocking: newUnwaived.filter((f) => f.severity === "block"),
      newWarnings: newUnwaived.filter((f) => f.severity === "warn"),
      resolvedCount,
      newWaiversCount: diff.waiversAdded.length,
      iamIncludeChangedNodeIds: diff.iamIncludeChangedNodeIds,
    },
  };
}

function fmtDelta(usd: number): string {
  const sign = usd > 0 ? "+" : usd < 0 ? "-" : "";
  return `${sign}$${Math.abs(usd).toFixed(2)}/mo`;
}

/** Formats the Proposal Impact Card as GitHub-flavored Markdown for 1:1 mirrored PR descriptions. */
export function formatImpactMarkdown(
  title: string,
  impact: ProposalImpactCard,
  canvasUrl?: string,
): string {
  const { diff, finops, security } = impact;
  const lines: string[] = [
    `## Ezzo Stack RFC: ${title}`,
    "",
    "### Architecture Diff",
    `- **Nodes**: +${diff.nodesAdded.length} added · ~${diff.nodesModified.length} modified · -${diff.nodesRemoved.length} removed`,
    `- **Connections**: +${diff.edgesAdded.length} added · ~${diff.edgesModified.length} modified · -${diff.edgesRemoved.length} removed`,
    "",
    "### FinOps Cost Impact",
    "| Scale Preset | Before | After | Delta |",
    "| --- | --- | --- | --- |",
    `| Idle | $${finops.idle.before.expected.toFixed(2)}/mo | $${finops.idle.after.expected.toFixed(2)}/mo | **${fmtDelta(finops.idle.diffExpected)}** |`,
    `| Startup | $${finops.startup.before.expected.toFixed(2)}/mo | $${finops.startup.after.expected.toFixed(2)}/mo | **${fmtDelta(finops.startup.diffExpected)}** |`,
    `| Growth | $${finops.growth.before.expected.toFixed(2)}/mo | $${finops.growth.after.expected.toFixed(2)}/mo | **${fmtDelta(finops.growth.diffExpected)}** |`,
    "",
    "### Security & Zero-Trust Impact",
    `- **New blocking findings**: ${security.newBlocking.length}`,
    `- **New warnings**: ${security.newWarnings.length}`,
    `- **Resolved findings**: ${security.resolvedCount}`,
    `- **New SecurityWaivers**: ${security.newWaiversCount}${security.newWaiversCount > 0 ? " *(requires second-person Architect approval)*" : ""}`,
  ];

  if (security.iamIncludeChangedNodeIds.length > 0) {
    lines.push(
      `- **Custom IAM \`link.include\` modified on**: ${security.iamIncludeChangedNodeIds.join(", ")}`,
    );
  }
  if (canvasUrl) {
    lines.push("", `[Open Visual Canvas Diff in Ezzo Cloud](${canvasUrl})`);
  }
  return lines.join("\n");
}
