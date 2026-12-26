import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import { sample } from "@ezzo-low/graph/sample";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import { createControlPlaneAuth } from "../src/auth";
import {
  createUserGitClient,
  GIT_IDENTITY_SCOPES,
  GIT_REPO_SCOPES,
  type GitProviderKind,
  type GitTokenResolver,
  generateGitHubActionsYaml,
  missingGitScopes,
  parseOAuthScopes,
} from "../src/gitProvider";
import { MemoryControlPlaneStore } from "../src/store";

function createTestEnv(opts: {
  scopesByProvider: Partial<Record<GitProviderKind, string[] | null>>;
  linkedProviders?: GitProviderKind[];
  upstreamFetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}) {
  const store = new MemoryControlPlaneStore();
  store.seedOrg({ id: "org_1", slug: "acme", name: "Acme" });
  store.seedMembership({ orgId: "org_1", userId: "u_dev", role: "architect" });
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

  const scopesMap = { ...opts.scopesByProvider };
  const linked = opts.linkedProviders ?? (Object.keys(scopesMap) as GitProviderKind[]);

  const gitTokens: GitTokenResolver = {
    getLinkedProviders: async () => linked,
    getAccessToken: async (_userId, provider) =>
      linked.includes(provider) ? `${provider}-access-token` : null,
    getAccountScopes: async (_userId, provider) =>
      provider in scopesMap ? (scopesMap[provider] ?? null) : null,
  };

  const upstreamCalls: Array<{ method: string; url: string }> = [];
  const defaultFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    upstreamCalls.push({ method, url });
    if (opts.upstreamFetch) return opts.upstreamFetch(input, init);
    if (method === "GET" && url.includes("/user/repos")) {
      return Response.json([
        {
          full_name: "acme/orders-api",
          default_branch: "main",
          private: true,
          html_url: "https://github.com/acme/orders-api",
        },
      ]);
    }
    if (method === "POST" && url.endsWith("/user/repos")) {
      return Response.json(
        {
          full_name: "acme/orders-api",
          default_branch: "main",
          private: true,
          html_url: "https://github.com/acme/orders-api",
        },
        { status: 201 },
      );
    }
    if (method === "GET" && url.endsWith("/repos/acme/orders-api")) {
      return Response.json({ default_branch: "main" });
    }
    if (method === "GET" && url.includes("/contents/")) {
      return new Response("Not Found", { status: 404 });
    }
    if (method === "PUT" && url.includes("/contents/")) {
      return Response.json({ commit: { sha: "gh_sha_123" } }, { status: 200 });
    }
    if (method === "POST" && url.includes("/dispatches")) {
      return new Response(null, { status: 204 });
    }
    // GitLab
    if (method === "GET" && url.includes("/projects?membership=true")) {
      return Response.json([
        {
          path_with_namespace: "acme/orders-api",
          default_branch: "main",
          visibility: "private",
          web_url: "https://gitlab.com/acme/orders-api",
        },
      ]);
    }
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
      return Response.json({ id: "gl_sha_123" }, { status: 201 });
    }
    if (method === "POST" && url.endsWith("/pipeline")) {
      return Response.json(
        { id: 99, web_url: "https://gitlab.com/acme/orders-api/-/pipelines/99" },
        { status: 201 },
      );
    }
    return new Response(`Unexpected ${method} ${url}`, { status: 500 });
  };

  return { store, gitTokens, scopesMap, upstreamCalls, defaultFetch };
}

describe("Incremental OAuth authorization (least-privilege sign-in -> explicit repo escalation)", () => {
  test("initial OAuth scope constants are strictly identity-only", () => {
    expect(GIT_IDENTITY_SCOPES.github).toEqual(["read:user", "user:email"]);
    expect(GIT_IDENTITY_SCOPES.github).not.toContain("repo");
    expect(GIT_IDENTITY_SCOPES.github).not.toContain("workflow");
    expect(GIT_IDENTITY_SCOPES.gitlab).toEqual(["read_user"]);
    expect(GIT_IDENTITY_SCOPES.gitlab).not.toContain("api");

    expect(GIT_REPO_SCOPES.github).toEqual(["read:user", "user:email", "repo", "workflow"]);
    expect(GIT_REPO_SCOPES.gitlab).toEqual(["read_user", "api"]);

    const awsWorkflow = generateGitHubActionsYaml("Orders API", {
      awsRegion: "eu-west-1",
      usesAws: true,
    });
    expect(awsWorkflow).toContain("aws-actions/configure-aws-credentials@v4");
    expect(awsWorkflow).toContain(`role-to-assume: \${{ vars.AWS_ROLE_ARN }}`);
    expect(awsWorkflow).toContain("aws-region: eu-west-1");
    expect(awsWorkflow).toContain("vars.AWS_ROLE_ARN == ''");

    const cfWorkflow = generateGitHubActionsYaml("Links App", { usesAws: false });
    expect(cfWorkflow).not.toContain("configure-aws-credentials");
  });

  test("parseOAuthScopes handles comma and space delimiters and legacy null", () => {
    expect(parseOAuthScopes(null)).toBeNull();
    expect(parseOAuthScopes("")).toBeNull();
    expect(parseOAuthScopes("read:user,user:email")).toEqual(["read:user", "user:email"]);
    expect(parseOAuthScopes("read:user user:email repo workflow")).toEqual([
      "read:user",
      "user:email",
      "repo",
      "workflow",
    ]);
    expect(missingGitScopes("github", ["read:user", "user:email"], "workflow")).toEqual([
      "repo",
      "workflow",
    ]);
    expect(missingGitScopes("github", ["read:user", "repo"], "list")).toEqual([]);
    expect(missingGitScopes("github", ["read:user", "repo"], "workflow")).toEqual(["workflow"]);
    expect(missingGitScopes("gitlab", ["read_user"], "list")).toEqual(["api"]);
    expect(missingGitScopes("gitlab", ["read_user", "read_api"], "list")).toEqual([]);
    expect(missingGitScopes("gitlab", ["read_user", "read_api"], "write")).toEqual(["api"]);
    // Legacy sessions with null stored scopes are not falsely blocked pre-flight
    expect(missingGitScopes("github", null, "workflow")).toEqual([]);
  });

  test("fresh identity-only GitHub user can browse workspace, is blocked on repo/workflow actions until escalating scopes", async () => {
    const keys = await generateRoomSigningKeyPair();
    const { store, gitTokens, scopesMap, upstreamCalls, defaultFetch } = createTestEnv({
      scopesByProvider: { github: ["read:user", "user:email"] },
    });
    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };
    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      gitTokens,
      userGitClient: createUserGitClient({ fetchImpl: defaultFetch }),
      resolveActor: async () => ({ userId: "u_dev", name: "Dev" }),
    });

    // 1. User can browse workspace stacks without repository permissions
    const stacksRes = await app.request("/rpc/orgs/org_1/stacks");
    expect(stacksRes.status).toBe(200);
    const stacksBody = (await stacksRes.json()) as { stacks: Array<{ id: string }> };
    expect(stacksBody.stacks.some((s) => s.id === "stk_1")).toBe(true);
    expect((await app.request("/rpc/stacks/stk_1")).status).toBe(200);

    // 2. /rpc/git/accounts reports identity-only account with missingScopes
    const accRes = await app.request("/rpc/git/accounts");
    expect(accRes.status).toBe(200);
    const accBody = (await accRes.json()) as {
      providers: string[];
      accounts: Array<{
        provider: string;
        hasRepoAccess: boolean;
        missingScopes: string[];
        requiredScopes: string[];
      }>;
    };
    expect(accBody.providers).toEqual(["github"]);
    expect(accBody.accounts[0]).toMatchObject({
      provider: "github",
      hasRepoAccess: false,
      missingScopes: ["repo", "workflow"],
      requiredScopes: ["repo", "workflow"],
    });

    // 3. List, create, push, and deploy all return 403 GIT_SCOPE_REQUIRED without hitting GitHub
    const listRes = await app.request("/rpc/git/github/repos");
    expect(listRes.status).toBe(403);
    expect(await listRes.json()).toMatchObject({
      code: "GIT_SCOPE_REQUIRED",
      provider: "github",
      requiredScopes: ["repo", "workflow"],
      missingScopes: ["repo"],
    });

    const createRes = await app.request("/rpc/git/github/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "orders-api" }),
    });
    expect(createRes.status).toBe(403);
    expect(await createRes.json()).toMatchObject({
      code: "GIT_SCOPE_REQUIRED",
      provider: "github",
    });

    const pushRes = await app.request("/rpc/git/github/stacks/stk_1/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoFullName: "acme/orders-api" }),
    });
    expect(pushRes.status).toBe(403);
    expect(await pushRes.json()).toMatchObject({
      code: "GIT_SCOPE_REQUIRED",
      provider: "github",
      missingScopes: ["repo", "workflow"],
    });

    const deployRes = await app.request("/rpc/git/github/stacks/stk_1/deploy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        repoFullName: "acme/orders-api",
        ref: "main",
        stage: "staging",
        action: "deploy",
      }),
    });
    expect(deployRes.status).toBe(403);
    expect(await deployRes.json()).toMatchObject({
      code: "GIT_SCOPE_REQUIRED",
      provider: "github",
      missingScopes: ["repo", "workflow"],
    });
    expect(upstreamCalls.length).toBe(0);

    // 4. Simulate incremental OAuth escalation completing (/api/auth/link-social updates baAccount.scope)
    scopesMap.github = [...GIT_REPO_SCOPES.github];

    const accAfter = (await (await app.request("/rpc/git/accounts")).json()) as {
      accounts: Array<{ hasRepoAccess: boolean; missingScopes: string[] }>;
    };
    expect(accAfter.accounts[0]?.hasRepoAccess).toBe(true);
    expect(accAfter.accounts[0]?.missingScopes).toEqual([]);

    expect((await app.request("/rpc/git/github/repos")).status).toBe(200);
    expect(
      (
        await app.request("/rpc/git/github/repos", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "orders-api" }),
        })
      ).status,
    ).toBe(201);
    const pushOkRes = await app.request("/rpc/git/github/stacks/stk_1/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoFullName: "acme/orders-api" }),
    });
    expect(pushOkRes.status).toBe(200);
    const pushOkBody = (await pushOkRes.json()) as { filesWritten: number };
    expect(pushOkBody.filesWritten).toBeGreaterThanOrEqual(5);
    const pushedPaths = upstreamCalls
      .filter((c) => c.method === "PUT" && c.url.includes("/contents/"))
      .map((c) => c.url.split("/contents/")[1]);
    expect(pushedPaths).toContain("infra/app.ts");
    expect(pushedPaths).toContain("sst.config.ts");
    expect(pushedPaths).toContain("package.json");
    expect(pushedPaths).toContain("lowcode/app.graph.json");
    expect(pushedPaths).toContain(".github/workflows/ezzo-deploy.yml");
    expect(
      (
        await app.request("/rpc/git/github/stacks/stk_1/deploy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            repoFullName: "acme/orders-api",
            ref: "main",
            stage: "staging",
            action: "deploy",
          }),
        })
      ).status,
    ).toBe(200);
  });

  test("fresh identity-only GitLab user requires explicit `api` scope escalation", async () => {
    const keys = await generateRoomSigningKeyPair();
    const { store, gitTokens, scopesMap, defaultFetch } = createTestEnv({
      scopesByProvider: { gitlab: ["read_user"] },
    });
    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };
    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      gitTokens,
      userGitClient: createUserGitClient({ fetchImpl: defaultFetch }),
      resolveActor: async () => ({ userId: "u_dev", name: "Dev" }),
    });

    const createBlocked = await app.request("/rpc/git/gitlab/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "orders-api" }),
    });
    expect(createBlocked.status).toBe(403);
    expect(await createBlocked.json()).toMatchObject({
      code: "GIT_SCOPE_REQUIRED",
      provider: "gitlab",
      missingScopes: ["api"],
    });

    // After explicit escalation
    scopesMap.gitlab = [...GIT_REPO_SCOPES.gitlab];
    const createOk = await app.request("/rpc/git/gitlab/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "orders-api" }),
    });
    expect(createOk.status).toBe(201);
  });

  test("revoked token mid-session returns structured GIT_TOKEN_REVOKED while preserving workspace access", async () => {
    const keys = await generateRoomSigningKeyPair();
    const { store, gitTokens } = createTestEnv({
      scopesByProvider: { github: [...GIT_REPO_SCOPES.github] },
      upstreamFetch: async () => new Response("Bad credentials", { status: 401 }),
    });
    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };
    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      gitTokens,
      userGitClient: createUserGitClient({
        fetchImpl: async () => new Response("Bad credentials", { status: 401 }),
      }),
      resolveActor: async () => ({ userId: "u_dev", name: "Dev" }),
    });

    const pushRes = await app.request("/rpc/git/github/stacks/stk_1/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoFullName: "acme/orders-api" }),
    });
    expect(pushRes.status).toBe(401);
    expect(await pushRes.json()).toMatchObject({
      code: "GIT_TOKEN_REVOKED",
      provider: "github",
      requiredScopes: ["repo", "workflow"],
    });

    // Workspace browsing remains unaffected
    expect((await app.request("/rpc/orgs/org_1/stacks")).status).toBe(200);
  });

  test("existing legacy sessions with null stored scopes continue working seamlessly", async () => {
    const keys = await generateRoomSigningKeyPair();
    const { store, gitTokens, defaultFetch } = createTestEnv({
      scopesByProvider: { github: null },
      linkedProviders: ["github"],
    });
    const rooms: RoomBroadcaster = { async broadcast() {}, async evict() {} };
    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      gitTokens,
      userGitClient: createUserGitClient({ fetchImpl: defaultFetch }),
      resolveActor: async () => ({ userId: "u_dev", name: "Dev" }),
    });

    const acc = (await (await app.request("/rpc/git/accounts")).json()) as {
      accounts: Array<{ hasRepoAccess: boolean; scopes: string[] | null }>;
    };
    expect(acc.accounts[0]?.hasRepoAccess).toBe(true);
    expect(acc.accounts[0]?.scopes).toBeNull();
    expect((await app.request("/rpc/git/github/repos")).status).toBe(200);
  });

  test("Better Auth E2E: least-privilege sign-in, denied escalation preserves session, approved escalation upgrades account scopes", async () => {
    const dbData = {
      user: [] as unknown[],
      session: [] as unknown[],
      account: [] as Array<{ accessToken?: string; scope?: string }>,
      verification: [] as unknown[],
      organization: [] as unknown[],
      member: [] as unknown[],
      invitation: [] as unknown[],
    };
    const auth = createControlPlaneAuth({
      database: memoryAdapter(dbData),
      secret: "test-secret-at-least-32-characters-long-for-better-auth",
      baseURL: "http://127.0.0.1:8787",
      trustedOrigins: ["http://localhost:5199"],
      github: { clientId: "gh_client_id", clientSecret: "gh_client_secret" },
      gitlab: { clientId: "gl_client_id", clientSecret: "gl_client_secret" },
    });

    // Helper to extract cookies from Set-Cookie headers
    const mergeCookies = (existing: string, res: Response): string => {
      const map = new Map<string, string>();
      for (const pair of existing.split(";")) {
        const idx = pair.indexOf("=");
        if (idx > 0) map.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
      }
      const setCookies =
        typeof res.headers.getSetCookie === "function"
          ? res.headers.getSetCookie()
          : res.headers.get("set-cookie")
            ? [res.headers.get("set-cookie")!]
            : [];
      for (const sc of setCookies) {
        const first = sc.split(";")[0] ?? "";
        const idx = first.indexOf("=");
        if (idx > 0) map.set(first.slice(0, idx).trim(), first.slice(idx + 1).trim());
      }
      return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    };

    // 1. Initial GitLab sign-in requests ONLY `read_user` (never `api`)
    const glSignInRes = await auth.handler(
      new Request("http://127.0.0.1:8787/api/auth/sign-in/social", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:5199" },
        body: JSON.stringify({ provider: "gitlab", callbackURL: "http://localhost:5199" }),
      }),
    );
    expect(glSignInRes.status).toBe(200);
    const glSignInBody = (await glSignInRes.json()) as { url: string };
    const glScopes = parseOAuthScopes(new URL(glSignInBody.url).searchParams.get("scope"));
    expect(glScopes).toEqual(["read_user"]);
    expect(glScopes).not.toContain("api");

    // 2. Initial GitHub sign-in requests ONLY `read:user` + `user:email` (never `repo` or `workflow`)
    const ghSignInRes = await auth.handler(
      new Request("http://127.0.0.1:8787/api/auth/sign-in/social", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:5199" },
        body: JSON.stringify({ provider: "github", callbackURL: "http://localhost:5199" }),
      }),
    );
    expect(ghSignInRes.status).toBe(200);
    let cookies = mergeCookies("", ghSignInRes);
    const ghSignInBody = (await ghSignInRes.json()) as { url: string };
    const ghAuthUrl = new URL(ghSignInBody.url);
    const initialGhScopes = parseOAuthScopes(ghAuthUrl.searchParams.get("scope"));
    expect(initialGhScopes).toEqual(["read:user", "user:email"]);
    expect(initialGhScopes).not.toContain("repo");
    expect(initialGhScopes).not.toContain("workflow");
    const initialState = ghAuthUrl.searchParams.get("state")!;

    // 3. Complete initial GitHub OAuth callback with identity-only token
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes("github.com/login/oauth/access_token")) {
          return Response.json({
            access_token: "gho_identity_only_token",
            token_type: "bearer",
            scope: "read:user,user:email",
          });
        }
        if (u.endsWith("/user")) {
          return Response.json({
            id: 4242,
            login: "alice",
            name: "Alice",
            email: "alice@example.com",
            avatar_url: "https://avatars.githubusercontent.com/u/4242",
          });
        }
        if (u.endsWith("/user/emails")) {
          return Response.json([{ email: "alice@example.com", primary: true, verified: true }]);
        }
        return origFetch(input);
      }) as typeof fetch;

      const cbRes = await auth.handler(
        new Request(
          `http://127.0.0.1:8787/api/auth/callback/github?code=init_code&state=${encodeURIComponent(initialState)}`,
          { headers: { cookie: cookies } },
        ),
      );
      expect(cbRes.status).toBe(302);
      cookies = mergeCookies(cookies, cbRes);

      // Verify session is active and stored account has identity-only scopes
      const sessRes = await auth.handler(
        new Request("http://127.0.0.1:8787/api/auth/get-session", {
          headers: { cookie: cookies },
        }),
      );
      expect(sessRes.status).toBe(200);
      const sessBody = (await sessRes.json()) as { user?: { email: string } };
      expect(sessBody.user?.email).toBe("alice@example.com");
      const accRowBefore = dbData.account[0] as { accessToken?: string; scope?: string };
      expect(accRowBefore.accessToken).toBe("gho_identity_only_token");
      expect(parseOAuthScopes(accRowBefore.scope)).toEqual(["read:user", "user:email"]);

      // 4. Start incremental OAuth escalation via /api/auth/link-social
      const linkRes = await auth.handler(
        new Request("http://127.0.0.1:8787/api/auth/link-social", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:5199",
            cookie: cookies,
          },
          body: JSON.stringify({
            provider: "github",
            scopes: [...GIT_REPO_SCOPES.github],
            callbackURL: "http://localhost:5199/#/stack/stk_1",
            errorCallbackURL: "http://localhost:5199/?git_oauth_error=access_denied#/stack/stk_1",
          }),
        }),
      );
      expect(linkRes.status).toBe(200);
      cookies = mergeCookies(cookies, linkRes);
      const linkBody = (await linkRes.json()) as { url: string };
      const linkUrl = new URL(linkBody.url);
      const escalatedScopes = parseOAuthScopes(linkUrl.searchParams.get("scope"));
      expect(escalatedScopes).toContain("repo");
      expect(escalatedScopes).toContain("workflow");

      // 5. Denied/cancelled escalation redirects to errorCallbackURL and preserves the identity-only session
      const deniedState = linkUrl.searchParams.get("state")!;
      const deniedRes = await auth.handler(
        new Request(
          `http://127.0.0.1:8787/api/auth/callback/github?error=access_denied&state=${encodeURIComponent(deniedState)}`,
          { headers: { cookie: cookies } },
        ),
      );
      expect(deniedRes.status).toBe(302);
      expect(deniedRes.headers.get("location")).toContain("git_oauth_error=access_denied");
      const sessAfterDeny = (await (
        await auth.handler(
          new Request("http://127.0.0.1:8787/api/auth/get-session", {
            headers: { cookie: cookies },
          }),
        )
      ).json()) as { user?: { email: string } };
      expect(sessAfterDeny.user?.email).toBe("alice@example.com");
      expect(parseOAuthScopes((dbData.account[0] as { scope?: string }).scope)).toEqual([
        "read:user",
        "user:email",
      ]);

      // 6. Retry escalation and approve -> updates existing account token + merged scopes
      const linkRes2 = await auth.handler(
        new Request("http://127.0.0.1:8787/api/auth/link-social", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:5199",
            cookie: cookies,
          },
          body: JSON.stringify({
            provider: "github",
            scopes: [...GIT_REPO_SCOPES.github],
            callbackURL: "http://localhost:5199/#/stack/stk_1",
          }),
        }),
      );
      expect(linkRes2.status).toBe(200);
      cookies = mergeCookies(cookies, linkRes2);
      const approveState = new URL(
        ((await linkRes2.json()) as { url: string }).url,
      ).searchParams.get("state")!;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes("github.com/login/oauth/access_token")) {
          return Response.json({
            access_token: "gho_repo_workflow_token",
            token_type: "bearer",
            scope: "read:user,user:email,repo,workflow",
          });
        }
        if (u.endsWith("/user")) {
          return Response.json({
            id: 4242,
            login: "alice",
            name: "Alice",
            email: "alice@example.com",
            avatar_url: "https://avatars.githubusercontent.com/u/4242",
          });
        }
        if (u.endsWith("/user/emails")) {
          return Response.json([{ email: "alice@example.com", primary: true, verified: true }]);
        }
        return origFetch(input);
      }) as typeof fetch;

      const approveRes = await auth.handler(
        new Request(
          `http://127.0.0.1:8787/api/auth/callback/github?code=upgrade_code&state=${encodeURIComponent(approveState)}`,
          { headers: { cookie: cookies } },
        ),
      );
      expect(approveRes.status).toBe(302);
      expect(approveRes.headers.get("location")).toBe("http://localhost:5199/#/stack/stk_1");

      // Existing account row updated in place (still 1 account, upgraded token + scopes)
      expect(dbData.account.length).toBe(1);
      const accRowAfter = dbData.account[0] as { accessToken?: string; scope?: string };
      expect(accRowAfter.accessToken).toBe("gho_repo_workflow_token");
      const finalScopes = parseOAuthScopes(accRowAfter.scope);
      expect(finalScopes).toContain("repo");
      expect(finalScopes).toContain("workflow");
      expect(missingGitScopes("github", finalScopes, "workflow")).toEqual([]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
