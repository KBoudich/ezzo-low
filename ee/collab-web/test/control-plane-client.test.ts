import { describe, expect, test } from "bun:test";
import { ControlPlaneClient } from "../src/controlPlaneClient";

describe("ControlPlaneClient", () => {
  test("calls anchored threads, proposals, challenges, and voting RPC endpoints with auth headers", async () => {
    const calls: Array<{ url: string; method: string; auth?: string | null }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        auth: headers.get("authorization"),
      });
      if (String(input).endsWith("/threads")) return Response.json({ threads: [] });
      if (String(input).endsWith("/votes")) {
        return Response.json({
          quorum: {
            mergeable: true,
            reasons: [],
            freshApprovals: 1,
            freshArchitectApprovals: 1,
            staleApprovals: 0,
            openBlockingChallenges: 0,
            requestChangesCount: 0,
          },
        });
      }
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;

    const client = new ControlPlaneClient({
      baseUrl: "https://api.ezzo.dev/",
      getHeaders: () => ({ authorization: "Bearer test-session" }),
      fetchImpl: mockFetch,
    });

    const threads = await client.listThreads("stack_1");
    expect(threads.threads).toEqual([]);
    const vote = await client.castVote("prop_1", { ballot: "approve", rationale: "LGTM" });
    expect(vote.quorum.mergeable).toBe(true);

    expect(calls).toEqual([
      {
        url: "https://api.ezzo.dev/rpc/stacks/stack_1/threads",
        method: "GET",
        auth: "Bearer test-session",
      },
      {
        url: "https://api.ezzo.dev/rpc/proposals/prop_1/votes",
        method: "POST",
        auth: "Bearer test-session",
      },
    ]);
  });
});
