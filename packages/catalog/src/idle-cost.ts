/** Components that can keep billing in the user's AWS account while nothing is using them. */
const IDLE_COST: Readonly<Record<string, string>> = {
  "aws.Vpc": "A VPC can include a NAT gateway or bastion host, which bill by the hour.",
  "aws.Postgres": "A database instance runs and bills around the clock.",
  "aws.Mysql": "A database instance runs and bills around the clock.",
  "aws.Aurora": "An Aurora cluster bills for as long as it exists.",
  "aws.Redis": "A cache node runs and bills around the clock.",
  "aws.OpenSearch": "A search domain runs and bills around the clock.",
  "aws.Alb": "A load balancer bills by the hour.",
  "aws.Service": "A container service keeps its tasks running and billing.",
  "aws.KinesisStream": "A stream can bill for its capacity even with no traffic.",
};

export type IdleCostWarning = { name: string; kind: string; reason: string };

/**
 * What in this design may cost money while idle. A preview lives for hours, so the designer shows
 * this before deploying one. Wording says "can" on purpose: the real bill depends on the settings.
 * Hand-written (unmanaged) nodes are skipped: we do not know what they create.
 */
export function idleCostWarnings(
  nodes: readonly { kind: string; name: string; managed?: boolean }[],
): IdleCostWarning[] {
  return nodes.flatMap((node) => {
    const reason = node.managed === false ? undefined : IDLE_COST[node.kind];
    return reason ? [{ name: node.name, kind: node.kind, reason }] : [];
  });
}
