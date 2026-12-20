import type { WorkspaceSlotContext } from "@ezzo-low/web/workspaceBackend";
import { useState } from "react";
import {
  type ControlPlaneClient,
  MergeConflictError,
  type TeamAnchor,
  type TeamChallenge,
  type TeamCounterComparison,
  type TeamMergeConflict,
} from "./controlPlaneClient";
import { applyConflictResolutions, MergeConflictResolver } from "./MergeConflictResolver";
import { type GovernanceSubscription, useTeamState } from "./useTeamState";

type Section = "comments" | "proposals" | "review";

function describeAnchor(
  anchor: TeamAnchor,
  nodes: ReadonlyArray<{ id: string; name: string }> = [],
): string {
  const nodeName = (id?: string) =>
    id ? (nodes.find((n) => n.id === id)?.name ?? `Node ${id}`) : "Node";
  if (anchor.kind === "node") return nodeName(anchor.nodeId);
  if (anchor.kind === "node_prop") return `${nodeName(anchor.nodeId)} · ${anchor.propPath}`;
  if (anchor.kind === "edge") return `Connection ${anchor.edgeId}`;
  if (anchor.kind === "code_range") {
    return `${anchor.filePath}:${anchor.fallbackLines?.[0] ?? 1}`;
  }
  if (anchor.kind === "finding") return `${anchor.findingType} · ${anchor.code}`;
  return "Canvas";
}

function fmtUsdDelta(usd: number): string {
  const sign = usd > 0 ? "+" : usd < 0 ? "-" : "";
  return `${sign}$${Math.abs(usd).toFixed(2)}/mo`;
}

export interface TeamSidebarProps {
  ctx: WorkspaceSlotContext;
  client: ControlPlaneClient;
  governanceBus: GovernanceSubscription;
}

/**
 * Real-time Team Sidebar mounted in `@ezzo-low/web`'s right-panel `Team` tab.
 * Uses existing CSS variables (`--border`, `--muted`, `--accent`, `.pill`, `.primary`)
 * and stays live via `0x02` Governance Events over the shared `ProjectRoom` WebSocket.
 */
export function TeamSidebar({ ctx, client, governanceBus }: TeamSidebarProps) {
  const state = useTeamState(ctx.stackId, client, governanceBus);
  const [section, setSection] = useState<Section>("comments");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastAdrPath, setLastAdrPath] = useState<string | null>(null);

  // Comment composer state
  const [commentBody, setCommentBody] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  // Proposal composer state
  const [proposalTitle, setProposalTitle] = useState("");
  const [proposalDesc, setProposalDesc] = useState("");

  // Challenge & vote composer state
  const [challengeLens, setChallengeLens] = useState<TeamChallenge["lens"]>("cost");
  const [challengeSeverity, setChallengeSeverity] = useState<TeamChallenge["severity"]>("blocking");
  const [challengeSummary, setChallengeSummary] = useState("");
  const [voteRationale, setVoteRationale] = useState("");
  const [counterTargetId, setCounterTargetId] = useState<string | null>(null);
  const [counterTitle, setCounterTitle] = useState("");
  const [comparisons, setComparisons] = useState<Record<string, TeamCounterComparison>>({});
  const [showPollComposer, setShowPollComposer] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptALabel, setPollOptALabel] = useState("Option A");
  const [pollOptAProposalId, setPollOptAProposalId] = useState("");
  const [pollOptBLabel, setPollOptBLabel] = useState("Option B");
  const [pollOptBProposalId, setPollOptBProposalId] = useState("");
  const [mergeConflict, setMergeConflict] = useState<{
    proposalId: string;
    proposalTitle: string;
    conflicts: TeamMergeConflict[];
  } | null>(null);

  const activeProposal = state.proposals.find((p) => p.id === state.activeProposalId) ?? null;

  const selectedAnchor: TeamAnchor = ctx.selectedNodeId
    ? { kind: "node", nodeId: ctx.selectedNodeId }
    : ctx.selectedEdgeId
      ? { kind: "edge", edgeId: ctx.selectedEdgeId }
      : { kind: "canvas", x: 0, y: 0 };

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      await state.refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openThreadCount = state.threads.filter((t) => t.status === "open").length;
  const openProposalCount = state.proposals.filter(
    (p) => p.status === "open" || p.status === "draft",
  ).length;
  const blockingCount = state.quorum?.openBlockingChallenges ?? 0;

  return (
    <div
      className="ee-team-sidebar"
      style={{ display: "flex", flexDirection: "column", gap: "10px", fontSize: "12px" }}
    >
      <div style={{ display: "flex", gap: "4px" }} role="tablist" aria-label="Team sections">
        <button
          type="button"
          role="tab"
          aria-selected={section === "comments"}
          className={section === "comments" ? "primary" : undefined}
          onClick={() => setSection("comments")}
          style={{ flex: 1, fontSize: "11px" }}
        >
          Comments ({openThreadCount})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === "proposals"}
          className={section === "proposals" ? "primary" : undefined}
          onClick={() => setSection("proposals")}
          style={{ flex: 1, fontSize: "11px" }}
        >
          RFCs ({openProposalCount})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === "review"}
          className={section === "review" ? "primary" : undefined}
          onClick={() => setSection("review")}
          style={{ flex: 1, fontSize: "11px" }}
        >
          Review{blockingCount > 0 ? ` · ${blockingCount}!` : ""}
        </button>
      </div>

      {(state.error || actionError) && (
        <div
          role="alert"
          style={{
            padding: "6px 8px",
            borderRadius: "6px",
            background: "rgba(220, 38, 38, 0.12)",
            color: "#dc2626",
            fontSize: "11px",
          }}
        >
          {actionError ?? state.error}
        </div>
      )}

      {state.activeDeploys.length > 0 && (
        <div
          role="status"
          className="ee-deploy-lock-banner"
          style={{
            padding: "6px 8px",
            borderRadius: "6px",
            background: "rgba(37, 99, 235, 0.14)",
            border: "1px solid rgba(37, 99, 235, 0.4)",
            color: "#60a5fa",
            fontSize: "11px",
          }}
        >
          {state.activeDeploys.map((lock) => (
            <div key={`${lock.stackId}:${lock.stage}`}>
              <b>{lock.holderName}</b> is deploying <code>{lock.stage}</code> (locked)
            </div>
          ))}
        </div>
      )}

      {mergeConflict && (
        <MergeConflictResolver
          proposalTitle={mergeConflict.proposalTitle}
          conflicts={mergeConflict.conflicts}
          busy={busy}
          onCancel={() => setMergeConflict(null)}
          onResolve={(choices) =>
            void runAction(async () => {
              const resolvedGraph = applyConflictResolutions(
                ctx.graph,
                mergeConflict.conflicts,
                choices,
              );
              await client.updateProposalSnapshot(mergeConflict.proposalId, {
                headGraph: resolvedGraph,
              });
              const res = await client.mergeProposal(mergeConflict.proposalId);
              setMergeConflict(null);
              setLastAdrPath(res.adr.path);
            })
          }
        />
      )}

      {lastAdrPath && (
        <div
          style={{
            padding: "6px 8px",
            borderRadius: "6px",
            background: "rgba(22, 163, 74, 0.12)",
            color: "#15803d",
            fontSize: "11px",
          }}
        >
          Merged & generated ADR: <code>{lastAdrPath}</code>
        </div>
      )}

      {state.loading ? (
        <div className="sub">Loading team workspace…</div>
      ) : section === "comments" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!commentBody.trim() || busy) return;
              void runAction(async () => {
                await client.createThread(ctx.stackId, {
                  anchor: selectedAnchor,
                  body: commentBody.trim(),
                });
                setCommentBody("");
              });
            }}
            style={{ display: "flex", flexDirection: "column", gap: "6px" }}
          >
            <div className="sub" style={{ fontSize: "11px" }}>
              Anchored to: <b>{describeAnchor(selectedAnchor, ctx.graph.nodes)}</b>
            </div>
            <textarea
              rows={2}
              placeholder="Leave a comment on this component or stack…"
              value={commentBody}
              onChange={(e) => setCommentBody(e.target.value)}
              disabled={busy}
            />
            <button type="submit" className="primary" disabled={busy || !commentBody.trim()}>
              Post comment
            </button>
          </form>

          {state.threads.length === 0 ? (
            <div className="sub">No discussions yet. Select a node and start a thread.</div>
          ) : (
            state.threads.map((thread) => (
              <div
                key={thread.id}
                style={{
                  border: "1px solid var(--border, rgba(148,163,184,0.3))",
                  borderRadius: "6px",
                  padding: "8px",
                  opacity: thread.status === "resolved" ? 0.65 : 1,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: "6px",
                  }}
                >
                  <span className="pill" style={{ fontSize: "10px" }}>
                    {describeAnchor(thread.anchor, ctx.graph.nodes)}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        client
                          .setThreadStatus(
                            thread.id,
                            thread.status === "open" ? "resolved" : "open",
                          )
                          .then(() => {}),
                      )
                    }
                    style={{ fontSize: "10px" }}
                  >
                    {thread.status === "open" ? "Resolve" : "Reopen"}
                  </button>
                </div>
                {thread.comments.map((c) => (
                  <div key={c.id} style={{ marginBottom: "4px" }}>
                    <b>{c.authorName}:</b> {c.body}
                  </div>
                ))}
                {thread.status === "open" && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const text = (replyDrafts[thread.id] ?? "").trim();
                      if (!text || busy) return;
                      void runAction(async () => {
                        await client.replyThread(thread.id, text);
                        setReplyDrafts((prev) => ({ ...prev, [thread.id]: "" }));
                      });
                    }}
                    style={{ display: "flex", gap: "4px", marginTop: "6px" }}
                  >
                    <input
                      type="text"
                      placeholder="Reply…"
                      value={replyDrafts[thread.id] ?? ""}
                      onChange={(e) =>
                        setReplyDrafts((prev) => ({ ...prev, [thread.id]: e.target.value }))
                      }
                      style={{ flex: 1, fontSize: "11px" }}
                    />
                    <button type="submit" disabled={busy || !(replyDrafts[thread.id] ?? "").trim()}>
                      Send
                    </button>
                  </form>
                )}
              </div>
            ))
          )}
        </div>
      ) : section === "proposals" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!proposalTitle.trim() || busy) return;
              void runAction(async () => {
                const { proposal } = await client.createProposal(ctx.stackId, {
                  title: proposalTitle.trim(),
                  ...(proposalDesc.trim() ? { description: proposalDesc.trim() } : {}),
                  headGraph: ctx.graph,
                });
                state.setActiveProposalId(proposal.id);
                setProposalTitle("");
                setProposalDesc("");
              });
            }}
            style={{ display: "flex", flexDirection: "column", gap: "6px" }}
          >
            <input
              type="text"
              placeholder="New Stack RFC title…"
              value={proposalTitle}
              onChange={(e) => setProposalTitle(e.target.value)}
              disabled={busy}
            />
            <textarea
              rows={2}
              placeholder="Why this change? (optional)"
              value={proposalDesc}
              onChange={(e) => setProposalDesc(e.target.value)}
              disabled={busy}
            />
            <button type="submit" className="primary" disabled={busy || !proposalTitle.trim()}>
              Create Draft RFC
            </button>
          </form>

          {state.proposals.length === 0 ? (
            <div className="sub">No Change Proposals yet.</div>
          ) : (
            state.proposals.map((p) => (
              <div
                key={p.id}
                style={{
                  border:
                    p.id === state.activeProposalId
                      ? "1.5px solid var(--accent, #2563eb)"
                      : "1px solid var(--border, rgba(148,163,184,0.3))",
                  borderRadius: "6px",
                  padding: "8px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", gap: "6px" }}>
                  <b>{p.title}</b>
                  <span className="pill" style={{ fontSize: "10px" }}>
                    {p.status}
                    {p.githubPrNumber ? ` · PR #${p.githubPrNumber}` : ""}
                  </span>
                </div>
                {p.impact && (
                  <div className="sub" style={{ fontSize: "11px" }}>
                    +{p.impact.diff.nodesAdded.length}/~{p.impact.diff.nodesModified.length}/-
                    {p.impact.diff.nodesRemoved.length} nodes · Startup{" "}
                    <b>{fmtUsdDelta(p.impact.finops.startup.diffExpected)}</b> ·{" "}
                    {p.impact.security.newBlocking.length} sec blocks
                  </div>
                )}
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => {
                      state.setActiveProposalId(p.id);
                      setSection("review");
                    }}
                  >
                    Inspect & Vote
                  </button>
                  {p.status === "draft" && (
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => void runAction(() => client.openProposal(p.id).then(() => {}))}
                    >
                      Open for Review
                    </button>
                  )}
                  {(p.status === "open" || p.status === "approved") && (
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() =>
                        void runAction(async () => {
                          try {
                            const res = await client.mergeProposal(p.id);
                            setMergeConflict(null);
                            setLastAdrPath(res.adr.path);
                          } catch (err) {
                            if (err instanceof MergeConflictError) {
                              setMergeConflict({
                                proposalId: p.id,
                                proposalTitle: p.title,
                                conflicts: err.conflicts,
                              });
                              return;
                            }
                            throw err;
                          }
                        })
                      }
                    >
                      Merge
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      ) : !activeProposal ? (
        <div className="sub">Select or create a Change Proposal in the RFCs tab to review it.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <div>
            <b>{activeProposal.title}</b>{" "}
            <span className="pill" style={{ fontSize: "10px" }}>
              {activeProposal.status}
            </span>
          </div>

          {state.quorum && (
            <div
              style={{
                border: "1px solid var(--border, rgba(148,163,184,0.3))",
                borderRadius: "6px",
                padding: "8px",
              }}
            >
              <div style={{ fontWeight: 600, marginBottom: "4px" }}>
                Quorum: {state.quorum.mergeable ? "Ready to merge" : "Blocked"}
              </div>
              <div className="sub" style={{ fontSize: "11px" }}>
                {state.quorum.freshArchitectApprovals} fresh Architect approval(s) ·{" "}
                {state.quorum.staleApprovals} stale · {state.quorum.openBlockingChallenges} blocking
                challenge(s)
              </div>
              {state.quorum.reasons.length > 0 && (
                <ul
                  style={{ margin: "6px 0 0 16px", padding: 0, color: "#d97706", fontSize: "11px" }}
                >
                  {state.quorum.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <input
              type="text"
              placeholder="Vote rationale (optional)…"
              value={voteRationale}
              onChange={(e) => setVoteRationale(e.target.value)}
              disabled={busy}
            />
            <div style={{ display: "flex", gap: "4px" }}>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await client.castVote(activeProposal.id, {
                      ballot: "approve",
                      rationale: voteRationale.trim(),
                    });
                    setVoteRationale("");
                  })
                }
                style={{ flex: 1 }}
              >
                Approve
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await client.castVote(activeProposal.id, {
                      ballot: "abstain",
                      rationale: voteRationale.trim(),
                    });
                    setVoteRationale("");
                  })
                }
              >
                Abstain
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await client.castVote(activeProposal.id, {
                      ballot: "request_changes",
                      rationale: voteRationale.trim(),
                    });
                    setVoteRationale("");
                  })
                }
              >
                Changes
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!challengeSummary.trim() || busy) return;
              void runAction(async () => {
                await client.createChallenge(activeProposal.id, {
                  lens: challengeLens,
                  severity: challengeSeverity,
                  summary: challengeSummary.trim(),
                  anchor: selectedAnchor,
                });
                setChallengeSummary("");
              });
            }}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              borderTop: "1px solid var(--border, rgba(148,163,184,0.25))",
              paddingTop: "8px",
            }}
          >
            <b>Raise Challenge</b>
            <div style={{ display: "flex", gap: "6px" }}>
              <select
                value={challengeLens}
                onChange={(e) => setChallengeLens(e.target.value as TeamChallenge["lens"])}
                style={{ flex: 1 }}
              >
                <option value="cost">Cost</option>
                <option value="security">Security</option>
                <option value="reliability">Reliability</option>
                <option value="scalability">Scalability</option>
                <option value="simplicity">Simplicity</option>
                <option value="compliance">Compliance</option>
              </select>
              <select
                value={challengeSeverity}
                onChange={(e) => setChallengeSeverity(e.target.value as TeamChallenge["severity"])}
              >
                <option value="blocking">Blocking</option>
                <option value="advisory">Advisory</option>
              </select>
            </div>
            <textarea
              rows={2}
              placeholder="Describe the architectural concern…"
              value={challengeSummary}
              onChange={(e) => setChallengeSummary(e.target.value)}
              disabled={busy}
            />
            <button type="submit" disabled={busy || !challengeSummary.trim()}>
              Submit Challenge
            </button>
          </form>

          {state.challenges.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {state.challenges.map((ch) => (
                <div
                  key={ch.id}
                  style={{
                    border: "1px solid var(--border, rgba(148,163,184,0.3))",
                    borderRadius: "6px",
                    padding: "8px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "6px" }}>
                    <span className="pill" style={{ fontSize: "10px" }}>
                      {ch.lens} · {ch.severity}
                    </span>
                    <span className="sub" style={{ fontSize: "10px" }}>
                      {ch.status}
                    </span>
                  </div>
                  <div style={{ margin: "6px 0" }}>{ch.summary}</div>
                  {comparisons[ch.id] && (
                    <div
                      className="ee-counter-comparison"
                      style={{
                        margin: "6px 0",
                        padding: "6px 8px",
                        borderRadius: "6px",
                        background: "rgba(22, 163, 74, 0.1)",
                        fontSize: "11px",
                      }}
                    >
                      <b>Counter-Proposal Impact:</b> Startup{" "}
                      <b>{fmtUsdDelta(comparisons[ch.id]!.startupMonthlyDeltaUsd)}</b> · Idle{" "}
                      <b>{fmtUsdDelta(comparisons[ch.id]!.idleMonthlyDeltaUsd)}</b> · Nodes{" "}
                      {comparisons[ch.id]!.originalNodeCount} →{" "}
                      {comparisons[ch.id]!.counterNodeCount} · Sec blocks{" "}
                      {comparisons[ch.id]!.originalBlockingFindings} →{" "}
                      {comparisons[ch.id]!.counterBlockingFindings}
                    </div>
                  )}
                  {counterTargetId === ch.id && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!counterTitle.trim() || busy) return;
                        void runAction(async () => {
                          const { comparison } = await client.createCounterProposal(ch.id, {
                            title: counterTitle.trim(),
                            headGraph: ctx.graph,
                          });
                          setComparisons((prev) => ({ ...prev, [ch.id]: comparison }));
                          setCounterTargetId(null);
                          setCounterTitle("");
                        });
                      }}
                      style={{ display: "flex", gap: "4px", margin: "6px 0" }}
                    >
                      <input
                        type="text"
                        placeholder="Counter-proposal title (uses current canvas)…"
                        value={counterTitle}
                        onChange={(e) => setCounterTitle(e.target.value)}
                        style={{ flex: 1, fontSize: "11px" }}
                      />
                      <button
                        type="submit"
                        className="primary"
                        disabled={busy || !counterTitle.trim()}
                      >
                        Attach
                      </button>
                    </form>
                  )}
                  {ch.status !== "verified" && ch.status !== "risk_accepted" && (
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setCounterTargetId(counterTargetId === ch.id ? null : ch.id)}
                      >
                        {counterTargetId === ch.id ? "Cancel" : "Counter-Propose"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(() =>
                            client.updateChallenge(ch.id, { status: "verified" }).then(() => {}),
                          )
                        }
                      >
                        Verify Fixed
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(() =>
                            client
                              .updateChallenge(ch.id, {
                                status: "risk_accepted",
                                resolutionNote: "Risk accepted by Architect",
                              })
                              .then(() => {}),
                          )
                        }
                      >
                        Accept Risk
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              borderTop: "1px solid var(--border, rgba(148,163,184,0.25))",
              paddingTop: "8px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <b>Design Polls ({state.polls.length})</b>
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowPollComposer((prev) => !prev)}
                style={{ fontSize: "10px" }}
              >
                {showPollComposer ? "Cancel" : "+ New Poll"}
              </button>
            </div>

            {showPollComposer && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (
                    !pollQuestion.trim() ||
                    !pollOptALabel.trim() ||
                    !pollOptBLabel.trim() ||
                    busy
                  ) {
                    return;
                  }
                  void runAction(async () => {
                    await client.createPoll(activeProposal.id, {
                      question: pollQuestion.trim(),
                      options: [
                        {
                          id: "opt_a",
                          label: pollOptALabel.trim(),
                          ...(pollOptAProposalId ? { proposalId: pollOptAProposalId } : {}),
                        },
                        {
                          id: "opt_b",
                          label: pollOptBLabel.trim(),
                          ...(pollOptBProposalId ? { proposalId: pollOptBProposalId } : {}),
                        },
                      ],
                    });
                    setPollQuestion("");
                    setPollOptALabel("Option A");
                    setPollOptAProposalId("");
                    setPollOptBLabel("Option B");
                    setPollOptBProposalId("");
                    setShowPollComposer(false);
                  });
                }}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  border: "1px solid var(--border, rgba(148,163,184,0.3))",
                  borderRadius: "6px",
                  padding: "8px",
                }}
              >
                <input
                  type="text"
                  placeholder="Design decision question…"
                  value={pollQuestion}
                  onChange={(e) => setPollQuestion(e.target.value)}
                  disabled={busy}
                />
                <div style={{ display: "flex", gap: "4px" }}>
                  <input
                    type="text"
                    placeholder="Option A label"
                    value={pollOptALabel}
                    onChange={(e) => setPollOptALabel(e.target.value)}
                    disabled={busy}
                    style={{ flex: 1, fontSize: "11px" }}
                  />
                  <select
                    value={pollOptAProposalId}
                    onChange={(e) => setPollOptAProposalId(e.target.value)}
                    disabled={busy}
                    style={{ maxWidth: "110px", fontSize: "11px" }}
                    aria-label="Option A linked RFC"
                  >
                    <option value="">No RFC</option>
                    {state.proposals.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ display: "flex", gap: "4px" }}>
                  <input
                    type="text"
                    placeholder="Option B label"
                    value={pollOptBLabel}
                    onChange={(e) => setPollOptBLabel(e.target.value)}
                    disabled={busy}
                    style={{ flex: 1, fontSize: "11px" }}
                  />
                  <select
                    value={pollOptBProposalId}
                    onChange={(e) => setPollOptBProposalId(e.target.value)}
                    disabled={busy}
                    style={{ maxWidth: "110px", fontSize: "11px" }}
                    aria-label="Option B linked RFC"
                  >
                    <option value="">No RFC</option>
                    {state.proposals.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  className="primary"
                  disabled={
                    busy || !pollQuestion.trim() || !pollOptALabel.trim() || !pollOptBLabel.trim()
                  }
                >
                  Create Poll
                </button>
              </form>
            )}

            {state.polls.map((poll) => {
              const totalVotes = poll.ballots.length;
              return (
                <div
                  key={poll.id}
                  className="ee-poll-card"
                  style={{
                    border: "1px solid var(--border, rgba(148,163,184,0.3))",
                    borderRadius: "6px",
                    padding: "8px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "6px" }}>
                    <b>{poll.question}</b>
                    <span className="pill" style={{ fontSize: "10px" }}>
                      {poll.status}
                    </span>
                  </div>
                  {poll.options.map((opt) => {
                    const count = poll.ballots.filter((b) => b.optionId === opt.id).length;
                    const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
                    const isWinner = poll.status === "closed" && poll.winningOptionId === opt.id;
                    return (
                      <div
                        key={opt.id}
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: "3px",
                          padding: "4px 6px",
                          borderRadius: "4px",
                          background: isWinner
                            ? "rgba(22, 163, 74, 0.14)"
                            : "rgba(148, 163, 184, 0.08)",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: "6px",
                          }}
                        >
                          <span>
                            {opt.label}
                            {isWinner ? " · Winner" : ""}
                          </span>
                          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                            <span className="sub" style={{ fontSize: "10px" }}>
                              {count} ({pct}%)
                            </span>
                            {poll.status === "open" && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(() =>
                                    client.votePoll(poll.id, { optionId: opt.id }).then(() => {}),
                                  )
                                }
                                style={{ fontSize: "10px" }}
                              >
                                Vote
                              </button>
                            )}
                          </div>
                        </div>
                        <div
                          style={{
                            height: "4px",
                            borderRadius: "2px",
                            background: "rgba(148, 163, 184, 0.2)",
                            overflow: "hidden",
                          }}
                        >
                          <div
                            style={{
                              width: `${pct}%`,
                              height: "100%",
                              background: isWinner ? "#16a34a" : "var(--accent, #2563eb)",
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                  {poll.status === "open" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction(() =>
                          client.closePoll(poll.id, { adoptWinner: true }).then(() => {}),
                        )
                      }
                      style={{ fontSize: "11px" }}
                    >
                      Close Poll & Adopt Winner
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
