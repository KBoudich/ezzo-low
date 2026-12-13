import type { Node } from "@ezzo-low/graph";

export interface DiffNodeBadge {
  id: string;
  name: string;
  kind: string;
  position: { x: number; y: number };
  status: "added" | "modified" | "removed";
  detail?: string;
}

/**
 * Renders visual canvas diff indicators inside React Flow's `<ViewportPortal>` during
 * Change Proposal review: green `+Added`, amber `~Modified (N props)`, and dashed red `-Removed` ghosts.
 */
export function ProposalDiffOverlay({
  added,
  modified,
  removed,
}: {
  added: Node[];
  modified: Array<{ node: Node; propCount: number }>;
  removed: Node[];
}) {
  const badges: DiffNodeBadge[] = [
    ...added.map((n) => ({
      id: n.id,
      name: n.name,
      kind: n.kind,
      position: n.position,
      status: "added" as const,
      detail: "+ Added",
    })),
    ...modified.map(({ node, propCount }) => ({
      id: node.id,
      name: node.name,
      kind: node.kind,
      position: node.position,
      status: "modified" as const,
      detail: propCount > 0 ? `~ ${propCount} prop${propCount === 1 ? "" : "s"}` : "~ Updated",
    })),
    ...removed.map((n) => ({
      id: n.id,
      name: n.name,
      kind: n.kind,
      position: n.position,
      status: "removed" as const,
      detail: "- Removed",
    })),
  ];

  return (
    <>
      {badges.map((b) => {
        const colors =
          b.status === "added"
            ? { bg: "#16a34a", border: "#22c55e" }
            : b.status === "modified"
              ? { bg: "#d97706", border: "#f59e0b" }
              : { bg: "#dc2626", border: "#ef4444" };

        return (
          <div
            key={`${b.status}-${b.id}`}
            className={`ee-diff-badge ee-diff-${b.status}`}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              transform: `translate3d(${b.position.x}px, ${b.position.y - 22}px, 0)`,
              pointerEvents: "none",
              zIndex: 40,
            }}
          >
            <span
              style={{
                display: "inline-block",
                padding: "1px 7px",
                borderRadius: "999px",
                background: colors.bg,
                color: "#fff",
                fontSize: "10px",
                fontWeight: 700,
                letterSpacing: "0.02em",
                boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
              }}
            >
              {b.detail}
            </span>
            {b.status === "removed" && (
              <div
                style={{
                  marginTop: "4px",
                  minWidth: "140px",
                  padding: "8px 10px",
                  borderRadius: "8px",
                  border: `1.5px dashed ${colors.border}`,
                  background: "rgba(220, 38, 38, 0.08)",
                  color: "#dc2626",
                  fontSize: "11px",
                  fontWeight: 600,
                  textDecoration: "line-through",
                }}
              >
                {b.name}
                <div style={{ fontSize: "10px", opacity: 0.8 }}>{b.kind}</div>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
