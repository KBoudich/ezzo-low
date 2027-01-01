import type { Graph } from "@ezzo-low/graph";
import type { StarterId } from "@ezzo-low/graph/templates";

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

export interface TeamMergeConflict {
  kind: "node_prop" | "node_field" | "node_delete_modify" | "edge_prop" | "edge_dangling";
  targetId: string;
  field?: string;
  baseValue?: unknown;
  mainValue?: unknown;
  proposalValue?: unknown;
  message: string;
}

export interface TeamCounterComparison {
  originalProposalId: string;
  counterProposalId: string;
  originalNodeCount: number;
  counterNodeCount: number;
  startupMonthlyDeltaUsd: number;
  idleMonthlyDeltaUsd: number;
  originalBlockingFindings: number;
  counterBlockingFindings: number;
}

export interface TeamDeployLock {
  stackId: string;
  stage: string;
  holderUserId: string;
  holderName: string;
  runId: string;
  graphHash: string;
  startedAt: string;
  expiresAt: string;
}

export interface TeamEnvironmentConfig {
  workspaceId: string;
  stage: string;
  awsAccountId?: string;
  oidcRoleArn?: string;
  cloudflareAccountId?: string;
  minDeployRole: "owner" | "admin" | "architect" | "builder" | "reviewer";
  updatedBy: string;
  updatedAt: string;
}

export interface TeamPollOption {
  id: string;
  label: string;
  proposalId?: string;
  description?: string;
}

export interface TeamPollBallot {
  userId: string;
  optionId: string;
  rationale?: string;
  votedAt: string;
}

export interface TeamPoll {
  id: string;
  stackId: string;
  proposalId: string;
  question: string;
  status: "open" | "closed";
  winningOptionId?: string;
  options: TeamPollOption[];
  ballots: TeamPollBallot[];
  createdBy: string;
  createdAt: string;
  closedAt?: string;
}

export interface TeamStackSummary {
  id: string;
  slug: string;
  name: string;
  protectedMain: boolean;
  nodeCount: number;
  previewPhase?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface TeamStackRecord {
  id: string;
  orgId: string;
  workspaceId: string;
  slug: string;
  name: string;
  protectedMain: boolean;
  headGraph: Graph;
  createdAt?: string;
  updatedAt?: string;
}

export class MergeConflictError extends Error {
  constructor(
    message: string,
    public readonly conflicts: TeamMergeConflict[],
  ) {
    super(message);
    this.name = "MergeConflictError";
  }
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
    const data = (await res.json().catch(() => ({}))) as T & {
      error?: string;
      conflicts?: TeamMergeConflict[];
    };
    if (!res.ok) {
      if (res.status === 409 && Array.isArray(data.conflicts) && data.conflicts.length > 0) {
        throw new MergeConflictError(data.error ?? "Merge conflicts detected", data.conflicts);
      }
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

  updateProposalSnapshot(
    proposalId: string,
    input: { headGraph: Graph; title?: string; description?: string },
  ): Promise<{ proposal: TeamProposal }> {
    return this.request(`/rpc/proposals/${encodeURIComponent(proposalId)}/snapshot`, {
      method: "PATCH",
      body: JSON.stringify(input),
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

  createCounterProposal(
    challengeId: string,
    input: { title: string; description?: string; headGraph: Graph },
  ): Promise<{ counterProposal: TeamProposal; comparison: TeamCounterComparison }> {
    return this.request(`/rpc/challenges/${encodeURIComponent(challengeId)}/counter-proposal`, {
      method: "POST",
      body: JSON.stringify(input),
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

  getEnvironment(
    stackId: string,
    stage: string,
  ): Promise<{ environment: TeamEnvironmentConfig | null; activeLock: TeamDeployLock | null }> {
    return this.request(
      `/rpc/stacks/${encodeURIComponent(stackId)}/environments/${encodeURIComponent(stage)}`,
    );
  }

  upsertEnvironment(
    stackId: string,
    stage: string,
    input: {
      awsAccountId?: string;
      oidcRoleArn?: string;
      cloudflareAccountId?: string;
      minDeployRole?: TeamEnvironmentConfig["minDeployRole"];
    },
  ): Promise<{ environment: TeamEnvironmentConfig }> {
    return this.request(
      `/rpc/stacks/${encodeURIComponent(stackId)}/environments/${encodeURIComponent(stage)}`,
      {
        method: "PUT",
        body: JSON.stringify(input),
      },
    );
  }

  acquireDeploy(
    stackId: string,
    input: {
      stage: string;
      callerAwsAccountId?: string;
      callerCloudflareAccountId?: string;
    },
  ): Promise<{ lock: TeamDeployLock; environment: TeamEnvironmentConfig | null }> {
    return this.request(`/rpc/stacks/${encodeURIComponent(stackId)}/deploys/acquire`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  releaseDeploy(
    stackId: string,
    input: { stage: string; runId?: string; outcome?: "succeeded" | "failed" | "cancelled" },
  ): Promise<{ ok: boolean; released: boolean }> {
    return this.request(`/rpc/stacks/${encodeURIComponent(stackId)}/deploys/release`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  listPolls(proposalId: string): Promise<{ polls: TeamPoll[] }> {
    return this.request(`/rpc/proposals/${encodeURIComponent(proposalId)}/polls`);
  }

  createPoll(
    proposalId: string,
    input: {
      question: string;
      options: Array<{ id?: string; label: string; proposalId?: string; description?: string }>;
    },
  ): Promise<{ poll: TeamPoll }> {
    return this.request(`/rpc/proposals/${encodeURIComponent(proposalId)}/polls`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  votePoll(
    pollId: string,
    input: { optionId: string; rationale?: string },
  ): Promise<{ poll: TeamPoll }> {
    return this.request(`/rpc/polls/${encodeURIComponent(pollId)}/vote`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  closePoll(
    pollId: string,
    input: { adoptWinner?: boolean } = { adoptWinner: true },
  ): Promise<{ poll: TeamPoll; adoptedProposalId?: string }> {
    return this.request(`/rpc/polls/${encodeURIComponent(pollId)}/close`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  bootstrapOrg(): Promise<{ orgId: string; workspaceId: string; role: string }> {
    return this.request("/rpc/orgs/bootstrap", { method: "POST" });
  }

  listStacks(orgId: string): Promise<{ stacks: TeamStackSummary[] }> {
    return this.request(`/rpc/orgs/${encodeURIComponent(orgId)}/stacks`);
  }

  createStack(
    orgId: string,
    input: { name: string; starter?: StarterId; headGraph?: Graph },
  ): Promise<{ stack: TeamStackRecord }> {
    return this.request(`/rpc/orgs/${encodeURIComponent(orgId)}/stacks`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  getStack(
    stackId: string,
  ): Promise<{ stack: TeamStackRecord; userFiles?: Record<string, string> }> {
    return this.request(`/rpc/stacks/${encodeURIComponent(stackId)}`);
  }

  saveStack(
    stackId: string,
    input: { graph: Graph; name?: string; userFiles?: Record<string, string> },
  ): Promise<{ stack: TeamStackRecord }> {
    return this.request(`/rpc/stacks/${encodeURIComponent(stackId)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  }

  deleteStack(stackId: string, force = false): Promise<{ ok: boolean }> {
    const qs = force ? "?force=1" : "";
    return this.request(`/rpc/stacks/${encodeURIComponent(stackId)}${qs}`, {
      method: "DELETE",
    });
  }
}
