import type { GovernanceEvent } from "@ezzo-low/collab/protocol";
import { useCallback, useEffect, useState } from "react";
import type {
  ControlPlaneClient,
  TeamChallenge,
  TeamCommentThread,
  TeamDeployLock,
  TeamPoll,
  TeamProposal,
  TeamQuorum,
} from "./controlPlaneClient";

export interface GovernanceSubscription {
  subscribeGovernance(listener: (event: GovernanceEvent) => void): () => void;
}

export interface TeamState {
  loading: boolean;
  error: string | null;
  threads: TeamCommentThread[];
  proposals: TeamProposal[];
  activeProposalId: string | null;
  setActiveProposalId: (id: string | null) => void;
  challenges: TeamChallenge[];
  polls: TeamPoll[];
  quorum: TeamQuorum | null;
  activeDeploys: TeamDeployLock[];
  refresh: () => Promise<void>;
}

/**
 * Loads team Comments, Proposals, Challenges, and Quorum from `ee/control-plane`
 * and stays in real-time sync via `0x02` Governance Events pushed over the `ProjectRoom` WebSocket.
 */
export function useTeamState(
  stackId: string,
  client: ControlPlaneClient,
  governanceBus: GovernanceSubscription,
): TeamState {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [threads, setThreads] = useState<TeamCommentThread[]>([]);
  const [proposals, setProposals] = useState<TeamProposal[]>([]);
  const [activeProposalId, setActiveProposalId] = useState<string | null>(null);
  const [challenges, setChallenges] = useState<TeamChallenge[]>([]);
  const [polls, setPolls] = useState<TeamPoll[]>([]);
  const [quorum, setQuorum] = useState<TeamQuorum | null>(null);
  const [activeDeploys, setActiveDeploys] = useState<TeamDeployLock[]>([]);

  const loadProposalDetails = useCallback(
    async (proposalId: string | null) => {
      if (!proposalId) {
        setChallenges([]);
        setPolls([]);
        setQuorum(null);
        return;
      }
      const [chRes, pollRes, qRes] = await Promise.all([
        client.listChallenges(proposalId),
        client.listPolls(proposalId),
        client.getQuorum(proposalId),
      ]);
      setChallenges(chRes.challenges);
      setPolls(pollRes.polls);
      setQuorum(qRes.quorum);
    },
    [client],
  );

  const refresh = useCallback(async () => {
    try {
      setError(null);
      const [tRes, pRes] = await Promise.all([
        client.listThreads(stackId),
        client.listProposals(stackId),
      ]);
      setThreads(tRes.threads);
      setProposals(pRes.proposals);
      const nextActive =
        activeProposalId && pRes.proposals.some((p) => p.id === activeProposalId)
          ? activeProposalId
          : (pRes.proposals.find((p) => p.status === "open" || p.status === "draft")?.id ??
            pRes.proposals[0]?.id ??
            null);
      setActiveProposalId(nextActive);
      await loadProposalDetails(nextActive);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [stackId, client, activeProposalId, loadProposalDetails]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    void loadProposalDetails(activeProposalId).catch((err) =>
      setError(err instanceof Error ? err.message : String(err)),
    );
  }, [activeProposalId, loadProposalDetails]);

  // Real-time `0x02` Governance WebSocket push -> instant UI refresh & live deploy lock banner
  useEffect(() => {
    return governanceBus.subscribeGovernance((event) => {
      if (event.type === "deploy.started") {
        const lock = event.payload.lock as TeamDeployLock | undefined;
        if (lock && lock.stackId === stackId) {
          setActiveDeploys((prev) => [...prev.filter((d) => d.stage !== lock.stage), lock]);
        }
        return;
      }
      if (event.type === "deploy.finished") {
        const stage = event.payload.stage as string | undefined;
        if (stage) {
          setActiveDeploys((prev) => prev.filter((d) => d.stage !== stage));
        }
        return;
      }
      if (
        event.type.startsWith("comment.") ||
        event.type.startsWith("proposal.") ||
        event.type.startsWith("challenge.") ||
        event.type.startsWith("poll.") ||
        event.type === "vote.cast"
      ) {
        void refresh();
      }
    });
  }, [governanceBus, refresh, stackId]);

  return {
    loading,
    error,
    threads,
    proposals,
    activeProposalId,
    setActiveProposalId,
    challenges,
    polls,
    quorum,
    activeDeploys,
    refresh,
  };
}
