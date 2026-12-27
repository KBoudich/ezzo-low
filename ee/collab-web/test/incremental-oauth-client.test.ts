import { afterEach, describe, expect, test } from "bun:test";
import { createCloudWorkspaceBackend } from "../src/CloudWorkspaceBackend";

describe("CloudWorkspaceBackend incremental OAuth escalation", () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      // @ts-expect-error restore test global
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  test("identity-only GitHub session reports needsRepoAuth and escalates via /api/auth/link-social", async () => {
    let redirectedTo = "";
    // @ts-expect-error minimal browser window stub for redirect verification
    globalThis.window = {
      location: {
        set href(v: string) {
          redirectedTo = v;
        },
        get href() {
          return redirectedTo || "https://low.ezzo.app/#/stack/stk_1";
        },
      },
    };

    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, method, body });

      if (url.endsWith("/rpc/git/accounts")) {
        return Response.json({
          providers: ["github"],
          accounts: [
            {
              provider: "github",
              scopes: ["read:user", "user:email"],
              hasRepoAccess: false,
              missingScopes: ["repo", "workflow"],
              requiredScopes: ["repo", "workflow"],
            },
          ],
        });
      }
      if (url.endsWith("/api/auth/link-social")) {
        return Response.json({
          url: "https://github.com/login/oauth/authorize?scope=read%3Auser+user%3Aemail+repo+workflow",
          redirect: true,
        });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const backend = createCloudWorkspaceBackend({
      roomBaseUrl: "https://api.ezzo.app",
      controlPlaneBaseUrl: "https://api.ezzo.app",
      localUser: { userId: "u_1", name: "Alice" },
      useRemoteStacks: true,
      fetchRoomToken: async () => ({ token: "t", roomId: "r" }),
    });

    const ghStatus = await backend.api.github();
    expect(ghStatus.connected).toBe(false);
    expect(ghStatus.needsRepoAuth).toBe(true);
    expect(ghStatus.provider).toBe("github");
    expect(ghStatus.missingScopes).toEqual(["repo", "workflow"]);

    const preview = await backend.api.preview("stk_1");
    expect(preview.connected).toBe(false);

    await backend.authorizeGitRepo?.("github");
    const linkCall = requests.find((r) => r.url.endsWith("/api/auth/link-social"));
    expect(linkCall).toBeDefined();
    expect(linkCall?.body).toMatchObject({
      provider: "github",
      scopes: ["repo", "workflow"],
      callbackURL: "https://low.ezzo.app/?cloud=1&git_reconnected=github#/stack/stk_1",
    });
    expect(String((linkCall?.body as { errorCallbackURL?: string })?.errorCallbackURL)).toContain(
      "cloud=1",
    );
    expect(String((linkCall?.body as { errorCallbackURL?: string })?.errorCallbackURL)).toContain(
      "git_oauth_error=access_denied",
    );
    expect(redirectedTo).toContain("github.com/login/oauth/authorize");
  });
});
