import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import type { GovernanceEvent } from "@ezzo-low/collab/protocol";
import type { Graph } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import { MemoryControlPlaneStore } from "../src/store";

describe("Design Decision Polls (Option A vs Option B Voting & Winner Adoption)", () => {
  test("creates poll, tallies votes, closes as Architect, and adopts winning Counter-Proposal graph into parent RFC", async () => {
    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    store.seedOrg({ id: "org_1", slug: "acme", name: "Acme" }, { plan: "team", status: "active" });
    store.seedMembership({ orgId: "org_1", userId: "u_arch", role: "architect" });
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

    // Original RFC adds expensive VPC; Counter-Proposal keeps serverless + bumps Lambda memory
    const origGraph: Graph = structuredClone(sample);
    origGraph.nodes.push({
      id: "n_vpc_a",
      kind: "aws.Vpc",
      name: "VpcA",
      props: { nat: "managed" },
      position: { x: 400, y: 200 },
      managed: true,
    });
    const counterGraph: Graph = structuredClone(sample);
    counterGraph.nodes.find((n) => n.id === "n2")!.props.memory = "1024 MB";

    const { proposal: orig } = (await (
      await app.request("/rpc/stacks/stack_1/proposals", {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "u_builder" },
        body: JSON.stringify({ title: "Option A: Managed VPC", headGraph: origGraph }),
      })
    ).json()) as { proposal: { id: string } };

    const { challenge } = (await (
      await app.request(`/rpc/proposals/${orig.id}/challenges`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "u_reviewer" },
        body: JSON.stringify({ lens: "cost", severity: "blocking", summary: "NAT too expensive" }),
      })
    ).json()) as { challenge: { id: string } };

    const { counterProposal } = (await (
      await app.request(`/rpc/challenges/${challenge.id}/counter-proposal`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "u_reviewer" },
        body: JSON.stringify({ title: "Option B: Serverless 1024 MB", headGraph: counterGraph }),
      })
    ).json()) as { counterProposal: { id: string } };

    // Create poll comparing Option A vs Option B
    const createPollRes = await app.request(`/rpc/proposals/${orig.id}/polls`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch" },
      body: JSON.stringify({
        question: "Which architecture should we ship?",
        options: [
          { id: "opt_a", label: "Option A: Managed VPC", proposalId: orig.id },
          { id: "opt_b", label: "Option B: Serverless 1024 MB", proposalId: counterProposal.id },
        ],
      }),
    });
    expect(createPollRes.status).toBe(201);
    const { poll } = (await createPollRes.json()) as { poll: { id: string } };

    // Builder votes A, Reviewer & Architect vote B -> B wins 2-1
    await app.request(`/rpc/polls/${poll.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ optionId: "opt_a", rationale: "Want private subnets" }),
    });
    await app.request(`/rpc/polls/${poll.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_reviewer" },
      body: JSON.stringify({ optionId: "opt_b", rationale: "Saves $32/mo idle" }),
    });
    await app.request(`/rpc/polls/${poll.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch" },
      body: JSON.stringify({ optionId: "opt_b", rationale: "Simpler and cheaper" }),
    });

    // Builder cannot close poll -> 403
    const builderClose = await app.request(`/rpc/polls/${poll.id}/close`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ adoptWinner: true }),
    });
    expect(builderClose.status).toBe(403);

    // Architect closes poll -> Option B wins & its headGraph is adopted into the parent RFC!
    const closeRes = await app.request(`/rpc/polls/${poll.id}/close`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_arch" },
      body: JSON.stringify({ adoptWinner: true }),
    });
    expect(closeRes.status).toBe(200);
    const closedBody = (await closeRes.json()) as {
      poll: { status: string; winningOptionId: string };
      adoptedProposalId: string;
    };
    expect(closedBody.poll.status).toBe("closed");
    expect(closedBody.poll.winningOptionId).toBe("opt_b");
    expect(closedBody.adoptedProposalId).toBe(counterProposal.id);

    const updatedParent = await store.getProposal(orig.id);
    expect(updatedParent?.headGraph.nodes.some((n) => n.id === "n_vpc_a")).toBe(false);
    expect(updatedParent?.headGraph.nodes.find((n) => n.id === "n2")?.props.memory).toBe("1024 MB");
    expect(broadcasts.some((b) => b.event.type === "poll.closed")).toBe(true);
  });
});
