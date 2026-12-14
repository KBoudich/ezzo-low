import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import type { GovernanceEvent } from "@ezzo-low/collab/protocol";
import { collabNodeId, type Graph } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { createControlPlaneApp, type GitHubMirrorAdapter, type RoomBroadcaster } from "../src/app";
import { diffGraphs, graphHash, threeWayMergeGraph } from "../src/graphDiff";
import { computeProposalImpact, formatImpactMarkdown } from "../src/impact";
import { MemoryControlPlaneStore } from "../src/store";

describe("semantic GraphDiff, Impact Cards, and three-way merge", () => {
  test("diffGraphs detects added/modified/removed nodes, IAM link.include changes, and new SecurityWaivers", () => {
    const target: Graph = structuredClone(sample);
    // Modify n2 memory
    const n2 = target.nodes.find((n) => n.id === "n2")!;
    n2.props = { ...n2.props, memory: "1024 MB", timeout: "60 seconds" };
    // Add a new Pulumi node with custom IAM link.include
    const addedId = collabNodeId(target);
    target.nodes.push({
      id: addedId,
      kind: "pulumi:aws:s3/bucket:Bucket",
      name: "AuditBucket",
      props: { bucket: "audit-logs" },
      position: { x: 500, y: 120 },
      managed: true,
      link: {
        outputs: ["arn"],
        include: '[{ actions: ["s3:PutObject"], resources: [auditBucket.arn] }]',
      },
    });
    // Add a security waiver
    target.security = {
      waivers: [
        {
          target: "n1",
          code: "public-route",
          category: "webhook-signed",
          reason: "Verified via HMAC",
        },
      ],
    };

    const diff = diffGraphs(sample, target);
    expect(diff.nodesAdded.map((n) => n.id)).toEqual([addedId]);
    expect(diff.nodesModified).toHaveLength(1);
    expect(diff.nodesModified[0]?.propsChanged.map((p) => p.key)).toEqual(["memory", "timeout"]);
    expect(diff.iamIncludeChangedNodeIds).toEqual([addedId]);
    expect(diff.waiversAdded).toHaveLength(1);
  });

  test("computeProposalImpact attaches FinOps costDelta across idle/startup/growth and formats PR Markdown", () => {
    const target: Graph = structuredClone(sample);
    target.nodes.push({
      id: "n_vpc_nat",
      kind: "aws.Vpc",
      name: "MainVpc",
      props: { nat: "managed" },
      position: { x: 400, y: 400 },
      managed: true,
    });

    const impact = computeProposalImpact(sample, target);
    expect(impact.finops.idle.diffExpected).toBeGreaterThan(0);
    expect(impact.finops.startup.diffExpected).toBeGreaterThan(0);

    const md = formatImpactMarkdown("Add Managed VPC", impact, "https://app.ezzo.dev/p/1");
    expect(md).toContain("## Ezzo Stack RFC: Add Managed VPC");
    expect(md).toContain("FinOps Cost Impact");
    expect(md).toContain("Security & Zero-Trust Impact");
    expect(md).toContain("https://app.ezzo.dev/p/1");
  });

  test("threeWayMergeGraph auto-merges non-overlapping edits and flags overlapping prop conflicts", () => {
    const main: Graph = structuredClone(sample);
    const proposal: Graph = structuredClone(sample);

    // Non-overlapping: main changes n1 position, proposal changes n2 memory
    main.nodes.find((n) => n.id === "n1")!.position = { x: 99, y: 88 };
    proposal.nodes.find((n) => n.id === "n2")!.props.memory = "2048 MB";

    const clean = threeWayMergeGraph(sample, main, proposal);
    expect(clean.ok).toBe(true);
    expect(clean.merged?.nodes.find((n) => n.id === "n1")?.position).toEqual({ x: 99, y: 88 });
    expect(clean.merged?.nodes.find((n) => n.id === "n2")?.props.memory).toBe("2048 MB");

    // Overlapping conflict: both main and proposal change n2.props.memory to different values
    main.nodes.find((n) => n.id === "n2")!.props.memory = "768 MB";
    const conflicted = threeWayMergeGraph(sample, main, proposal);
    expect(conflicted.ok).toBe(false);
    expect(conflicted.conflicts).toHaveLength(1);
    expect(conflicted.conflicts[0]?.kind).toBe("node_prop");
    expect(conflicted.conflicts[0]?.field).toBe("memory");
  });

  test("graphHash is order-insensitive and changes on semantic edits", async () => {
    const reordered: Graph = {
      ...sample,
      nodes: [...sample.nodes].reverse(),
      edges: [...sample.edges].reverse(),
    };
    expect(await graphHash(sample)).toBe(await graphHash(reordered));

    const mutated = structuredClone(sample);
    mutated.nodes[0]!.name = "RenamedApi";
    expect(await graphHash(sample)).not.toBe(await graphHash(mutated));
  });
});

describe("Change Proposals RPC & opt-in 1:1 GitHub PR mirroring", () => {
  test("stays cloud-native in draft, mirrors 1:1 to GitHub PR on open, and merges via three-way merge", async () => {
    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    store.seedOrg({ id: "org_1", slug: "acme", name: "Acme" }, { plan: "team", status: "active" });
    store.seedMembership({ orgId: "org_1", userId: "u_builder", role: "builder" });
    store.seedMembership({ orgId: "org_1", userId: "u_architect", role: "architect" });
    store.seedStack({
      id: "stack_1",
      orgId: "org_1",
      workspaceId: "ws_1",
      slug: "orders",
      name: "Orders",
      protectedMain: true,
      headGraph: structuredClone(sample),
      githubRepoFullName: "acme/orders-infra",
      githubPrMirrorEnabled: true,
    });

    const broadcasts: Array<{ roomId: string; event: GovernanceEvent }> = [];
    const rooms: RoomBroadcaster = {
      async broadcast(roomId, event) {
        broadcasts.push({ roomId, event });
      },
      async evict() {},
    };

    const syncedPrs: Array<{ title: string; bodyMarkdown: string; existingPrNumber?: number }> = [];
    const mergedPrs: number[] = [];
    const githubMirror: GitHubMirrorAdapter = {
      async syncPullRequest(input) {
        syncedPrs.push({
          title: input.title,
          bodyMarkdown: input.bodyMarkdown,
          ...(input.existingPrNumber ? { existingPrNumber: input.existingPrNumber } : {}),
        });
        return { prNumber: input.existingPrNumber ?? 17 };
      },
      async mergePullRequest(input) {
        mergedPrs.push(input.prNumber);
      },
    };

    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      githubMirror,
      resolveActor: async (req) => {
        const userId = req.headers.get("x-test-user");
        return userId ? { userId, name: userId } : null;
      },
    });

    // 1. Builder creates a draft proposal -> NO GitHub PR created yet
    const proposedGraph = structuredClone(sample);
    proposedGraph.nodes.find((n) => n.id === "n2")!.props.memory = "1024 MB";

    const createRes = await app.request("/rpc/stacks/stack_1/proposals", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_builder" },
      body: JSON.stringify({ title: "Bump OrderWorker memory", headGraph: proposedGraph }),
    });
    expect(createRes.status).toBe(201);
    const { proposal } = (await createRes.json()) as {
      proposal: { id: string; status: string; githubPrNumber?: number };
    };
    expect(proposal.status).toBe("draft");
    expect(proposal.githubPrNumber).toBeUndefined();
    expect(syncedPrs).toHaveLength(0);

    // 2. Builder opens proposal -> mirrors 1:1 to GitHub PR #17 with Impact Card Markdown
    const openRes = await app.request(`/rpc/proposals/${proposal.id}/open`, {
      method: "POST",
      headers: { "x-test-user": "u_builder" },
    });
    expect(openRes.status).toBe(200);
    const opened = (await openRes.json()) as {
      proposal: { status: string; githubPrNumber?: number };
    };
    expect(opened.proposal.status).toBe("open");
    expect(opened.proposal.githubPrNumber).toBe(17);
    expect(syncedPrs).toHaveLength(1);
    expect(syncedPrs[0]?.bodyMarkdown).toContain("FinOps Cost Impact");

    // 3. Builder cannot merge (Architect+ required)
    const builderMerge = await app.request(`/rpc/proposals/${proposal.id}/merge`, {
      method: "POST",
      headers: { "x-test-user": "u_builder" },
    });
    expect(builderMerge.status).toBe(403);

    // 4. Architect approves and merges -> updates stack.headGraph, merges GitHub PR #17, generates ADR
    const voteRes = await app.request(`/rpc/proposals/${proposal.id}/votes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_architect" },
      body: JSON.stringify({ ballot: "approve", rationale: "LGTM, memory bump is justified" }),
    });
    expect(voteRes.status).toBe(201);

    const archMerge = await app.request(`/rpc/proposals/${proposal.id}/merge`, {
      method: "POST",
      headers: { "x-test-user": "u_architect" },
    });
    expect(archMerge.status).toBe(200);
    const mergeBody = (await archMerge.json()) as { adr: { path: string; markdown: string } };
    expect(mergeBody.adr.path).toBe("lowcode/decisions/0001-bump-orderworker-memory.md");
    expect(mergeBody.adr.markdown).toContain("# ADR-0001: Bump OrderWorker memory");
    expect(mergedPrs).toEqual([17]);
    const updatedStack = await store.getStack("stack_1");
    expect(updatedStack?.headGraph?.nodes.find((n) => n.id === "n2")?.props.memory).toBe("1024 MB");
    expect(broadcasts.some((b) => b.event.type === "proposal.merged")).toBe(true);
  });
});
