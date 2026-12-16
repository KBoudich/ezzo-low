import type { Graph } from "@ezzo-low/graph";
import { useState } from "react";
import type { TeamMergeConflict } from "./controlPlaneClient";

export type ConflictChoice = "main" | "proposal";

/**
 * Applies a user's per-conflict choices (`main` vs `proposal`) onto a copy of the proposal graph
 * so the proposal snapshot can be updated and cleanly re-merged without overlapping edits.
 */
export function applyConflictResolutions(
  graph: Graph,
  conflicts: TeamMergeConflict[],
  choices: Record<string, ConflictChoice>,
): Graph {
  const next: Graph = structuredClone(graph);
  for (let i = 0; i < conflicts.length; i++) {
    const c = conflicts[i]!;
    const key = `${c.kind}:${c.targetId}:${c.field ?? ""}:${i}`;
    const choice = choices[key] ?? "proposal";
    if (choice === "proposal") continue;

    if (c.kind === "node_prop" && c.field) {
      const node = next.nodes.find((n) => n.id === c.targetId);
      if (node) {
        if (c.mainValue === undefined) delete node.props[c.field];
        else node.props[c.field] = structuredClone(c.mainValue);
      }
    } else if (c.kind === "edge_prop" && c.field) {
      const edge = next.edges.find((e) => e.id === c.targetId);
      if (edge) {
        if (c.mainValue === undefined) delete edge.props[c.field];
        else edge.props[c.field] = structuredClone(c.mainValue);
      }
    } else if (c.kind === "node_field" && c.field) {
      const node = next.nodes.find((n) => n.id === c.targetId);
      if (node && c.mainValue !== undefined) {
        (node as Record<string, unknown>)[c.field] = structuredClone(c.mainValue);
      }
    }
  }
  return next;
}

function fmtVal(v: unknown): string {
  if (v === undefined) return "(unset)";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

export interface MergeConflictResolverProps {
  proposalTitle: string;
  conflicts: TeamMergeConflict[];
  busy: boolean;
  onResolve: (choices: Record<string, ConflictChoice>) => void;
  onCancel: () => void;
}

/**
 * Interactive visual conflict resolver shown when a three-way Proposal merge hits `409 Conflict`.
 */
export function MergeConflictResolver({
  proposalTitle,
  conflicts,
  busy,
  onResolve,
  onCancel,
}: MergeConflictResolverProps) {
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>(() =>
    Object.fromEntries(
      conflicts.map((c, i) => [`${c.kind}:${c.targetId}:${c.field ?? ""}:${i}`, "proposal"]),
    ),
  );

  return (
    <div
      className="ee-conflict-resolver"
      style={{
        border: "1.5px solid #d97706",
        borderRadius: "8px",
        padding: "10px",
        background: "rgba(217, 119, 6, 0.08)",
        display: "flex",
        flexDirection: "column",
        gap: "8px",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <b style={{ color: "#f59e0b" }}>
          Merge Conflicts ({conflicts.length}) · {proposalTitle}
        </b>
        <button type="button" onClick={onCancel} disabled={busy} style={{ fontSize: "10px" }}>
          Dismiss
        </button>
      </div>
      <div className="sub" style={{ fontSize: "11px" }}>
        Both <code>main</code> and this RFC edited the same properties. Pick which value to keep:
      </div>

      {conflicts.map((c, i) => {
        const key = `${c.kind}:${c.targetId}:${c.field ?? ""}:${i}`;
        const picked = choices[key] ?? "proposal";
        return (
          <div
            key={key}
            style={{
              border: "1px solid var(--border, rgba(148,163,184,0.3))",
              borderRadius: "6px",
              padding: "8px",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              fontSize: "11px",
            }}
          >
            <div>
              <b>{c.targetId}</b>
              {c.field ? (
                <>
                  {" "}
                  · <code>{c.field}</code>
                </>
              ) : null}
            </div>
            <div style={{ opacity: 0.8 }}>{c.message}</div>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                className={picked === "main" ? "primary" : undefined}
                onClick={() => setChoices((prev) => ({ ...prev, [key]: "main" }))}
                style={{ flex: 1, fontSize: "10px" }}
              >
                Keep Main: {fmtVal(c.mainValue)}
              </button>
              <button
                type="button"
                className={picked === "proposal" ? "primary" : undefined}
                onClick={() => setChoices((prev) => ({ ...prev, [key]: "proposal" }))}
                style={{ flex: 1, fontSize: "10px" }}
              >
                Keep RFC: {fmtVal(c.proposalValue)}
              </button>
            </div>
          </div>
        );
      })}

      <button type="button" className="primary" disabled={busy} onClick={() => onResolve(choices)}>
        Apply Resolutions & Retry Merge
      </button>
    </div>
  );
}
