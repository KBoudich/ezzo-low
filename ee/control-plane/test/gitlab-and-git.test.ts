import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import { sample } from "@ezzo-low/graph/sample";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import { createGitLabMirror, generateGitLabCiYaml } from "../src/gitlabMirror";
import { createUserGitClient, type GitTokenResolver } from "../src/gitProvider";
import { MemoryControlPlaneStore } from "../src/store";

describe("GitLab Mirror, .gitlab-ci.yml & Unified GitHub/GitLab Repo/CI RPCs", () => {
  test("creates GitLab MR, posts Ezzo Governance commit status, and squash-merges", async () => {
    const calls: Array<{ method: string; url: string }> = [];
    const mirror = createGitLabMirror({
      getToken: async () => "gl-oauth-token",
      fetchImpl: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ method, url });
        if (method === "GET" && url.endsWith("/projects/acme%2Forders")) {
          return Response.json({ default_branch: "main" });
        }
        if (method === "GET" && url.includes("/repository/branches/")) {
          return new Response("Not Found", { status: 404 });
        }
        if (method === "POST" && url.endsWith("/repository/branches")) {
          return Response.json({ name: "ezzo/proposal-1" }, { status: 201 });
        }
        if (method === "GET" && url.includes("/repository/files/")) {
          return new Response("Not Found", { status: 404 });
        }
        if (method === "POST" && url.endsWith("/repository/commits")) {
          return Response.json({ id: "sha_gl_123" }, { status: 201 });
        }
        if (method === "POST" && url.endsWith("/merge_requests")) {
          return Response.json({ iid: 42 }, { status: 201 });
        }
        if (method === "POST" && url.includes("/statuses/sha_gl_123")) {
          return Response.json({ id: 9, status: "success" }, { status: 201 });
        }
        if (method === "PUT" && url.endsWith("/merge_requests/42/merge")) {
          return Response.json({ state: "merged" });
        }
        return new Response("Unexpected", { status: 500 });
      },
    });

    const synced = await mirror.syncPullRequest({
      repoFullName: "acme/orders",
      branch: "ezzo/proposal-1",
      title: "Add receipts bucket",
      bodyMarkdown: "## Impact\n+$2/mo",
      graph: structuredClone(sample),
    });
    expect(synced).toEqual({ prNumber: 42, headSha: "sha_gl_123" });

    await mirror.setGovernanceCheckRun?.({
      repoFullName: "acme/orders",
      headSha: synced.headSha ?? "sha_gl_123",
      mergeable: true,
      reasons: [],
    });
    await mirror.mergePullRequest({ repoFullName: "acme/orders", prNumber: 42 });

    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/merge_requests"))).toBe(true);
    expect(
      calls.some((c) => c.method === "PUT" && c.url.endsWith("/merge_requests/42/merge")),
    ).toBe(true);
  });

  test("generates OIDC + resource_group .gitlab-ci.yml and handles unified /rpc/git/gitlab/* endpoints", async () => {
    const ciYaml = generateGitLabCiYaml({ stackName: "Orders API" });
    expect(ciYaml).toContain('resource_group: "sst-$STAGE"');
    expect(ciYaml).toContain("AWS_OIDC_TOKEN");

    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    store.seedOrg({ id: "org_1", slug: "acme", name: "Acme" });
    store.seedMembership({ orgId: "org_1", userId: "u_arch", role: "architect" });
    store.seedStack({
      id: "stk_1",
      orgId: "org_1",
      workspaceId: "ws_1",
      slug: "orders",
      name: "Orders API",
      protectedMain: false,
      headGraph: structuredClone(sample),
      githubPrMirrorEnabled: false,
    });

    const gitTokens: GitTokenResolver = {
      getLinkedProviders: async () => ["github", "gitlab"],
      getAccessToken: async (_userId, provider) => `${provider}-token`,
    };

    const userGitClient = createUserGitClient({
      fetchImpl: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "POST" && url.endsWith("/projects")) {
          return Response.json(
            {
              path_with_namespace: "acme/orders-api",
              default_branch: "main",
              visibility: "private",
              web_url: "https://gitlab.com/acme/orders-api",
            },
            { status: 201 },
          );
        }
        if (method === "GET" && url.endsWith("/projects/acme%2Forders-api")) {
          return Response.json({ default_branch: "main" });
        }
        if (method === "GET" && url.includes("/repository/files/")) {
          return new Response("Not Found", { status: 404 });
        }
        if (method === "POST" && url.endsWith("/repository/commits")) {
          return Response.json({ id: "gl_commit_99" }, { status: 201 });
        }
        if (method === "POST" && url.endsWith("/pipeline")) {
          return Response.json(
            { id: 777, web_url: "https://gitlab.com/acme/orders-api/-/pipelines/777" },
            { status: 201 },
          );
        }
        return new Response("Unexpected", { status: 500 });
      },
    });

    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };
    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      gitTokens,
      userGitClient,
      resolveActor: async () => ({ userId: "u_arch", name: "Alice" }),
    });

    const acc = (await (await app.request("/rpc/git/accounts")).json()) as { providers: string[] };
    expect(acc.providers).toEqual(["github", "gitlab"]);

    const createRepoRes = await app.request("/rpc/git/gitlab/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "orders-api", isPrivate: true }),
    });
    expect(createRepoRes.status).toBe(201);

    const pushRes = await app.request("/rpc/git/gitlab/stacks/stk_1/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoFullName: "acme/orders-api" }),
    });
    expect(pushRes.status).toBe(200);
    const pushBody = (await pushRes.json()) as { ciFilePath: string; commitSha: string };
    expect(pushBody.ciFilePath).toBe(".gitlab-ci.yml");
    expect(pushBody.commitSha).toBe("gl_commit_99");

    const deployRes = await app.request("/rpc/git/gitlab/stacks/stk_1/deploy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        repoFullName: "acme/orders-api",
        ref: "main",
        stage: "staging",
        action: "deploy",
      }),
    });
    expect(deployRes.status).toBe(200);
    const deployBody = (await deployRes.json()) as { pipelineId: number; triggered: boolean };
    expect(deployBody.triggered).toBe(true);
    expect(deployBody.pipelineId).toBe(777);
  });
});
