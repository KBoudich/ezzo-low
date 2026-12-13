import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import type { GovernanceEvent } from "@ezzo-low/collab/protocol";
import type { Graph } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import type { CounterProposalComparison, QuorumEvaluation } from "../src/governance";
import { MemoryControlPlaneStore } from "../src/store";

describe("Phase 4: Challenges, Counter-Proposals, Quorum Voting & Auto-ADRs", () => {
  async function setup(budgetApprovalThresholdUsd?: number) {
    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    store.seedOrg(
      { id: "org_1", slug: "acme", name: "Acme" },
      {
        plan: "team",
        status: "active",
        policyDefaults: {
          minArchitectApprovals: 1,
          requireSecondPersonForSecurityWaiver: true,
          dismissStaleApprovals: true,
          ...(budgetApprovalThresholdUsd !== undefined ? { budgetApprovalThresholdUsd } : {}),
        },
      },
    );
    store.seedMembership({ orgId: "org_1", userId: "u_admin", role: "admin" });
    store.seedMembership({ orgId: "org_1", userId: "u_arch1", role: "architect" });
    store.seedMembership({ orgId: "org_1", userId: "u_arch2", role: "architect" });
    store.seedMembership({ orgId: "org_1", userId: "u_builder", role: "builder" });
    store.seedMembership({ orgId: "org_1", userId: "u_reviewer", role: "reviewer" });
    store.seedStack({
      id: "stack_1",
      orgId: "org_1",
      workspaceId: "ws_1",
      slug: "orders",
      name: "Orders",
      protectedMain: true,
      headGraph: structuredClone(sample),
      githubPrMirrorEnabled: false,
    });

    const broadcasts: Array<{ roomId: string; event: GovernanceEvent }> = [];
    const rooms: RoomBroadcaster = {
      async broadcast(roomId, event) {
        broadcasts.push({ roomId, event });
      },
      async evict() {},
    };

    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      resolveActor: async (req) => {
        const userId = req.headers.get("x-test-user");
        return userId ? { userId, name: userId } : null;
      },
    });
    return { app, store, broadcasts };
  }

  test("blocking challenge halts merge, supports counter-proposal FinOps comparison, and unblocks when verified", async () => {
    const { app } = await setup();

    // Builder proposes adding an expensive managed VPC NAT
    const expensive: Graph = structuredClone(sample);
    expensive.nodes.push({
      id: "n_vpc",
      kind: "aws.Vpc",
      name: "OrdersVpc",
      props: { nat: "managed" },
      position: { x: 400, y: 300 },
      managed: true,
    });

    const createRes = await app.request("/rpc/stacks/stack_1/proposals", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ title: "Add Orders VPC", headGraph: expensive }),
    });
    const { proposal } = (await createRes.json()) as { proposal: { id: string } };
    await app.request(`/rpc/proposals/${proposal.id}/open`, {
      method: "POST",
      headers: { "x-test-user": "u_builder" },
    });

    // Architect approves, then Reviewer raises a blocking cost Challenge
    await app.request(`/rpc/proposals/${proposal.id}/votes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch1" },
      body: JSON.stringify({ ballot: "approve", rationale: "Looks clean" }),
    });

    const challengeRes = await app.request(`/rpc/proposals/${proposal.id}/challenges`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_reviewer" },
      body: JSON.stringify({
        lens: "cost",
        severity: "blocking",
        summary: "Managed NAT Gateway adds ~$35/mo idle; use EC2 NAT or stay serverless",
        anchor: { kind: "node", nodeId: "n_vpc" },
      }),
    });
    expect(challengeRes.status).toBe(201);
    const { challenge } = (await challengeRes.json()) as { challenge: { id: string } };

    // Merge is blocked (412 Precondition Failed)
    const blockedMerge = await app.request(`/rpc/proposals/${proposal.id}/merge`, {
      method: "POST",
      headers: { "x-test-user": "u_arch1" },
    });
    expect(blockedMerge.status).toBe(412);
    const blockedBody = (await blockedMerge.json()) as { quorum: QuorumEvaluation };
    expect(blockedBody.quorum.openBlockingChallenges).toBe(1);

    // Reviewer attaches a cheaper Counter-Proposal (drops managed NAT VPC)
    const counterRes = await app.request(`/rpc/challenges/${challenge.id}/counter-proposal`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_reviewer" },
      body: JSON.stringify({
        title: "Keep serverless without NAT VPC",
        headGraph: structuredClone(sample),
      }),
    });
    expect(counterRes.status).toBe(201);
    const { comparison } = (await counterRes.json()) as { comparison: CounterProposalComparison };
    expect(comparison.idleMonthlyDeltaUsd).toBeLessThan(0);

    // Challenger verifies resolution -> merge now succeeds and emits ADR with challenge record
    const verifyRes = await app.request(`/rpc/challenges/${challenge.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-test-user": "u_reviewer" },
      body: JSON.stringify({ status: "verified", resolutionNote: "Agreed to monitor NAT spend" }),
    });
    expect(verifyRes.status).toBe(200);

    const mergeRes = await app.request(`/rpc/proposals/${proposal.id}/merge`, {
      method: "POST",
      headers: { "x-test-user": "u_arch1" },
    });
    expect(mergeRes.status).toBe(200);
    const merged = (await mergeRes.json()) as { adr: { path: string; markdown: string } };
    expect(merged.adr.markdown).toContain("## Challenges Addressed");
    expect(merged.adr.markdown).toContain("Managed NAT Gateway");
  });

  test("dismisses stale approvals when headGraph changes after vote", async () => {
    const { app } = await setup();
    const g1 = structuredClone(sample);
    g1.nodes.find((n) => n.id === "n2")!.props.memory = "1024 MB";

    const { proposal } = (await (
      await app.request("/rpc/stacks/stack_1/proposals", {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "u_builder" },
        body: JSON.stringify({ title: "Memory tweak", headGraph: g1 }),
      })
    ).json()) as { proposal: { id: string } };

    await app.request(`/rpc/proposals/${proposal.id}/open`, {
      method: "POST",
      headers: { "x-test-user": "u_builder" },
    });

    await app.request(`/rpc/proposals/${proposal.id}/votes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch1" },
      body: JSON.stringify({ ballot: "approve" }),
    });

    // Builder force-edits the proposal after approval -> previous vote becomes stale
    const g2 = structuredClone(g1);
    g2.nodes.find((n) => n.id === "n2")!.props.memory = "4096 MB";
    await app.request(`/rpc/proposals/${proposal.id}/snapshot`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ headGraph: g2 }),
    });

    const mergeRes = await app.request(`/rpc/proposals/${proposal.id}/merge`, {
      method: "POST",
      headers: { "x-test-user": "u_arch1" },
    });
    expect(mergeRes.status).toBe(412);
    const { quorum } = (await mergeRes.json()) as { quorum: QuorumEvaluation };
    expect(quorum.staleApprovals).toBe(1);
    expect(quorum.freshArchitectApprovals).toBe(0);
  });

  test("enforces second-person Architect approval for new SecurityWaiver (no self-approval) and Admin approval above budget threshold", async () => {
    const { app } = await setup(10); // $10/mo FinOps threshold requires Admin approval

    const escalated: Graph = structuredClone(sample);
    escalated.nodes.push({
      id: "n_vpc_big",
      kind: "aws.Vpc",
      name: "BigVpc",
      props: { nat: "managed" },
      position: { x: 200, y: 200 },
      managed: true,
    });
    escalated.security = {
      waivers: [
        {
          target: "n1",
          code: "public-route",
          category: "webhook-signed",
          reason: "Signed webhook",
        },
      ],
    };

    // Architect 1 authors the proposal AND tries to self-approve
    const { proposal } = (await (
      await app.request("/rpc/stacks/stack_1/proposals", {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "u_arch1" },
        body: JSON.stringify({ title: "VPC + Webhook Waiver", headGraph: escalated }),
      })
    ).json()) as { proposal: { id: string } };

    await app.request(`/rpc/proposals/${proposal.id}/open`, {
      method: "POST",
      headers: { "x-test-user": "u_arch1" },
    });

    await app.request(`/rpc/proposals/${proposal.id}/votes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch1" },
      body: JSON.stringify({ ballot: "approve" }),
    });

    const selfBlocked = await app.request(`/rpc/proposals/${proposal.id}/merge`, {
      method: "POST",
      headers: { "x-test-user": "u_arch1" },
    });
    expect(selfBlocked.status).toBe(412);
    const selfBody = (await selfBlocked.json()) as { quorum: QuorumEvaluation };
    expect(selfBody.quorum.reasons.some((r) => r.includes("second-person"))).toBe(true);
    expect(selfBody.quorum.reasons.some((r) => r.includes("Admin/Owner"))).toBe(true);

    // Admin (a different person AND Admin role) approves -> satisfies both second-person waiver and budget threshold!
    await app.request(`/rpc/proposals/${proposal.id}/votes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_admin" },
      body: JSON.stringify({ ballot: "approve", rationale: "Approved budget and waiver" }),
    });

    const okMerge = await app.request(`/rpc/proposals/${proposal.id}/merge`, {
      method: "POST",
      headers: { "x-test-user": "u_admin" },
    });
    expect(okMerge.status).toBe(200);
  });
});
