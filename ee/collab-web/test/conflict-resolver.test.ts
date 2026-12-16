import { describe, expect, test } from "bun:test";
import { sample } from "@ezzo-low/graph/sample";
import { ControlPlaneClient, MergeConflictError } from "../src/controlPlaneClient";
import { applyConflictResolutions } from "../src/MergeConflictResolver";

describe("MergeConflictResolver & ControlPlaneClient 409/Counter-Proposal/Env support", () => {
  test("applyConflictResolutions applies Keep Main vs Keep Proposal choices cleanly", () => {
    const proposalGraph = structuredClone(sample);
    proposalGraph.nodes.find((n) => n.id === "n2")!.props.memory = "2048 MB";
    proposalGraph.nodes.find((n) => n.id === "n2")!.props.timeout = "90 seconds";

    const conflicts = [
      {
        kind: "node_prop" as const,
        targetId: "n2",
        field: "memory",
        baseValue: "512 MB",
        mainValue: "1024 MB",
        proposalValue: "2048 MB",
        message: "Both changed memory",
      },
      {
        kind: "node_prop" as const,
        targetId: "n2",
        field: "timeout",
        baseValue: "30 seconds",
        mainValue: "45 seconds",
        proposalValue: "90 seconds",
        message: "Both changed timeout",
      },
    ];

    const resolved = applyConflictResolutions(proposalGraph, conflicts, {
      "node_prop:n2:memory:0": "main",
      "node_prop:n2:timeout:1": "proposal",
    });

    const n2 = resolved.nodes.find((n) => n.id === "n2")!;
    expect(n2.props.memory).toBe("1024 MB");
    expect(n2.props.timeout).toBe("90 seconds");
  });

  test("ControlPlaneClient throws MergeConflictError on 409 conflicts and parses counter-proposals", async () => {
    const mockFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/merge")) {
        return Response.json(
          {
            error: "Merge conflicts detected",
            conflicts: [
              {
                kind: "node_prop",
                targetId: "n2",
                field: "memory",
                mainValue: "1024 MB",
                proposalValue: "2048 MB",
                message: "Conflict on memory",
              },
            ],
          },
          { status: 409 },
        );
      }
      if (url.endsWith("/counter-proposal")) {
        return Response.json(
          {
            counterProposal: { id: "cp_1", title: "Use DynamoDB" },
            comparison: {
              originalProposalId: "p_1",
              counterProposalId: "cp_1",
              originalNodeCount: 5,
              counterNodeCount: 4,
              startupMonthlyDeltaUsd: -32.5,
              idleMonthlyDeltaUsd: -32.5,
              originalBlockingFindings: 1,
              counterBlockingFindings: 0,
            },
          },
          { status: 201 },
        );
      }
      return Response.json({ ok: true });
    };

    const client = new ControlPlaneClient({
      baseUrl: "https://api.ezzo.dev",
      fetchImpl: mockFetch,
    });

    try {
      await client.mergeProposal("p_1");
      throw new Error("Expected MergeConflictError");
    } catch (err) {
      expect(err).toBeInstanceOf(MergeConflictError);
      expect((err as MergeConflictError).conflicts).toHaveLength(1);
    }

    const counter = await client.createCounterProposal("ch_1", {
      title: "Use DynamoDB",
      headGraph: sample,
    });
    expect(counter.comparison.startupMonthlyDeltaUsd).toBe(-32.5);
  });
});
