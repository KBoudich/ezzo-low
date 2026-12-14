import type { Graph } from "@ezzo-low/graph";

export interface TeamAnchor {
  kind: "node" | "node_prop" | "edge" | "canvas" | "code_range" | "finding";
  nodeId?: string;
  propPath?: string;
  edgeId?: string;
  x?: number;
  y?: number;
  filePath?: string;
  fallbackLines?: [number, number];
  findingType?: "security" | "finops";
  target?: string;
  code?: string;
}

export interface TeamComment {
  id: string;
  threadId: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface TeamCommentThread {
  id: string;
  stackId: string;
  proposalId?: string;
  authorId: string;
  anchor: TeamAnchor;
  status: "open" | "resolved";
  createdAt: string;
  updatedAt: string;
  comments: TeamComment[];
}

export interface TeamProposal {
  id: string;
  stackId: string;
  authorId: string;
  title: string;
  description: string;
  status: "draft" | "open" | "approved" | "merged" | "closed";
  headHash: string;
  githubPrNumber?: number;
  impact?: {
    diff: {
      nodesAdded: unknown[];
      nodesRemoved: unknown[];
      nodesModified: unknown[];
    };
    finops: {
      startup: { diffExpected: number };
      idle: { diffExpected: number };
    };
    security: {
      newBlocking: unknown[];
      newWarnings: unknown[];
      newWaiversCount: number;
    };
  };
  createdAt: string;
  updatedAt: string;
}

export interface TeamChallenge {
  id: string;
  stackId: string;
  proposalId: string;
  authorId: string;
  lens: "security" | "cost" | "reliability" | "scalability" | "simplicity" | "compliance";
  severity: "blocking" | "advisory";
  status: "open" | "counter_proposed" | "addressed" | "risk_accepted" | "verified";
  summary: string;
  anchor?: TeamAnchor;
  resolutionNote?: string;
  createdAt: string;
}

export interface TeamQuorum {
  mergeable: boolean;
  reasons: string[];
  freshApprovals: number;
  freshArchitectApprovals: number;
  staleApprovals: number;
  openBlockingChallenges: number;
  requestChangesCount: number;
}

export interface ControlPlaneClientOptions {
  baseUrl: string;
  getHeaders?: () => Promise<Record<string, string>> | Record<string, string>;
  fetchImpl?: typeof fetch;
}

export class ControlPlaneClient {
  private readonly baseUrl: string;
  private readonly fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

  constructor(private readonly options: ControlPlaneClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetcher = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const authHeaders = this.options.getHeaders ? await this.options.getHeaders() : {};
    const res = await this.fetcher(`${this.baseUrl}${path}`, {
      credentials: "include",
      ...init,
      headers: {
        "content-type": "application/json",
        ...authHeaders,
        ...init.headers,
      },
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? `Control plane request failed (${res.status})`);
    }
    return data;
  }

  listThreads(stackId: string): Promise<{ threads: TeamCommentThread[] }> {
    return this.request(`/rpc/stacks/${encodeURIComponent(stackId)}/threads`);
  }

  createThread(
    stackId: string,
    input: { anchor: TeamAnchor; body: string; proposalId?: string },
  ): Promise<{ thread: TeamCommentThread }> {
    return this.request(`/rpc/stacks/${encodeURIComponent(stackId)}/threads`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  replyThread(threadId: string, body: string): Promise<{ comment: TeamComment }> {
    return this.request(`/rpc/threads/${encodeURIComponent(threadId)}/comments`, {
      method: "POST",
      body: JSON.stringify({ body }),
    });
  }

  setThreadStatus(
    threadId: string,
    status: "open" | "resolved",
  ): Promise<{ thread: TeamCommentThread }> {
    return this.request(`/rpc/threads/${encodeURIComponent(threadId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
  }

  listProposals(stackId: string): Promise<{ proposals: TeamProposal[] }> {
    return this.request(`/rpc/stacks/${encodeURIComponent(stackId)}/proposals`);
  }

  createProposal(
    stackId: string,
    input: { title: string; description?: string; headGraph: Graph },
  ): Promise<{ proposal: TeamProposal }> {
    return this.request(`/rpc/stacks/${encodeURIComponent(stackId)}/proposals`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  openProposal(proposalId: string): Promise<{ proposal: TeamProposal }> {
    return this.request(`/rpc/proposals/${encodeURIComponent(proposalId)}/open`, {
      method: "POST",
    });
  }

  mergeProposal(proposalId: string): Promise<{
    proposal: TeamProposal;
    adr: { path: string; markdown: string };
  }> {
    return this.request(`/rpc/proposals/${encodeURIComponent(proposalId)}/merge`, {
      method: "POST",
    });
  }

  listChallenges(proposalId: string): Promise<{ challenges: TeamChallenge[] }> {
    return this.request(`/rpc/proposals/${encodeURIComponent(proposalId)}/challenges`);
  }

  createChallenge(
    proposalId: string,
    input: {
      lens: TeamChallenge["lens"];
      severity: TeamChallenge["severity"];
      summary: string;
      anchor?: TeamAnchor;
    },
  ): Promise<{ challenge: TeamChallenge }> {
    return this.request(`/rpc/proposals/${encodeURIComponent(proposalId)}/challenges`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  updateChallenge(
    challengeId: string,
    input: { status: TeamChallenge["status"]; resolutionNote?: string },
  ): Promise<{ challenge: TeamChallenge }> {
    return this.request(`/rpc/challenges/${encodeURIComponent(challengeId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  }

  castVote(
    proposalId: string,
    input: { ballot: "approve" | "abstain" | "request_changes"; rationale?: string },
  ): Promise<{ quorum: TeamQuorum }> {
    return this.request(`/rpc/proposals/${encodeURIComponent(proposalId)}/votes`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  getQuorum(proposalId: string): Promise<{ quorum: TeamQuorum }> {
    return this.request(`/rpc/proposals/${encodeURIComponent(proposalId)}/quorum`);
  }
}
