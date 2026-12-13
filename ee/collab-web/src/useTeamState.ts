import type { GovernanceEvent } from "@ezzo-low/collab/protocol";
import { useCallback, useEffect, useState } from "react";
import type {
  ControlPlaneClient,
  TeamChallenge,
  TeamCommentThread,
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
  quorum: TeamQuorum | null;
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
  const [quorum, setQuorum] = useState<TeamQuorum | null>(null);

  const loadProposalDetails = useCallback(
    async (proposalId: string | null) => {
      if (!proposalId) {
        setChallenges([]);
        setQuorum(null);
        return;
      }
      const [chRes, qRes] = await Promise.all([
        client.listChallenges(proposalId),
        client.getQuorum(proposalId),
      ]);
      setChallenges(chRes.challenges);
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

  // Real-time `0x02` Governance WebSocket push -> instant UI refresh
  useEffect(() => {
    return governanceBus.subscribeGovernance((event) => {
      if (
        event.type.startsWith("comment.") ||
        event.type.startsWith("proposal.") ||
        event.type.startsWith("challenge.") ||
        event.type === "vote.cast"
      ) {
        void refresh();
      }
    });
  }, [governanceBus, refresh]);

  return {
    loading,
    error,
    threads,
    proposals,
    activeProposalId,
    setActiveProposalId,
    challenges,
    quorum,
    refresh,
  };
}
