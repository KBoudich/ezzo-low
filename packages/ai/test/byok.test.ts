import { describe, expect, test } from "bun:test";
import {
  AI_KEY_COOKIE,
  buildHttpOnlyCookie,
  buildOpenRouterAuthUrl,
  decryptAiKeyPayload,
  decryptAiKeyVault,
  encryptAiKeyPayload,
  encryptAiKeyVault,
  formatKeyHint,
  generatePkcePair,
  handleAiByokRequest,
  parseCookieHeader,
  sanitizeUpstreamBaseUrl,
} from "../src/byok";
import {
  bedrockBaseUrl,
  inferProviderFromBaseUrl,
  normalizeModelsResponse,
  PROVIDERS,
} from "../src/providers";

describe("BYOK AES-256-GCM HttpOnly cookie & OpenRouter PKCE helpers", () => {
  const secret = "test-worker-secret-32-bytes-minimum-key";

  test("encrypts and decrypts AI key payloads and rejects tampering or wrong secrets", async () => {
    const encrypted = await encryptAiKeyPayload(
      {
        apiKey: "sk-or-v1-secret-test-key-1234",
        baseUrl: "https://openrouter.ai/api/v1",
        source: "oauth",
      },
      secret,
    );
    expect(encrypted.startsWith("v1.")).toBe(true);
    expect(encrypted).not.toContain("sk-or-v1");

    const decrypted = await decryptAiKeyPayload(encrypted, secret);
    expect(decrypted).toEqual({
      apiKey: "sk-or-v1-secret-test-key-1234",
      baseUrl: "https://openrouter.ai/api/v1",
      source: "oauth",
    });

    // Transparently migrates legacy v1 cookie into v2 multi-provider vault
    const migrated = await decryptAiKeyVault(encrypted, secret);
    expect(migrated).toEqual({
      v: 2,
      keys: {
        openrouter: {
          apiKey: "sk-or-v1-secret-test-key-1234",
          baseUrl: "https://openrouter.ai/api/v1",
          source: "oauth",
        },
      },
    });

    // Wrong secret fails cleanly
    expect(await decryptAiKeyPayload(encrypted, "different-secret")).toBeNull();
    // Tampered ciphertext fails authentication tag check
    const tampered = `${encrypted.slice(0, -2)}AA`;
    expect(await decryptAiKeyPayload(tampered, secret)).toBeNull();
  });

  test("encrypts and decrypts multi-provider v2 vault and supports per-provider proxy routing", async () => {
    const vaultToken = await encryptAiKeyVault(
      {
        v: 2,
        keys: {
          openrouter: { apiKey: "sk-or-v1-111122223333", source: "oauth" },
          anthropic: { apiKey: "sk-ant-api03-abcdef9876", source: "manual" },
          openai: { apiKey: "sk-proj-openai-5555", source: "manual" },
        },
      },
      secret,
    );
    expect(vaultToken.startsWith("v2.")).toBe(true);
    const decoded = await decryptAiKeyVault(vaultToken, secret);
    expect(Object.keys(decoded?.keys ?? {}).sort()).toEqual(["anthropic", "openai", "openrouter"]);

    const seen: { url: string; headers: Record<string, string> }[] = [];
    const mockFetch: typeof fetch = (async (input, init) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      seen.push({ url: String(input), headers });
      if (String(input).endsWith("/models")) {
        return Response.json({
          data: [{ id: "models/gemini-2.5-pro" }, { id: "claude-sonnet-4-5-20250929" }],
        });
      }
      return Response.json({ id: "msg_1", content: [] });
    }) as typeof fetch;

    const opts = {
      prefix: "/rpc/ai",
      secret,
      allowLocalhost: false,
      secureCookie: true,
      sameSite: "None" as const,
      defaultReturnUrl: "https://low-staging.ezzo.app",
      fetchImpl: mockFetch,
    };

    // GET /key returns per-provider statuses without leaking secrets
    const statusRes = await handleAiByokRequest(
      new Request("https://api.ezzo.app/rpc/ai/key", {
        headers: { cookie: `${AI_KEY_COOKIE}=${encodeURIComponent(vaultToken)}` },
      }),
      opts,
    );
    const status = (await statusRes!.json()) as {
      connected: boolean;
      allowLocalhost: boolean;
      providers: Record<string, { connected: boolean; hint?: string }>;
    };
    expect(status.connected).toBe(true);
    expect(status.allowLocalhost).toBe(false);
    expect(status.providers.anthropic?.connected).toBe(true);
    expect(status.providers.anthropic?.hint).toBe("sk-ant…9876");
    expect(status.providers.openai?.connected).toBe(true);
    expect(status.providers.ollama?.connected).toBe(false);

    // POST /p/anthropic/messages injects x-api-key + anthropic-version
    const antRes = await handleAiByokRequest(
      new Request("https://api.ezzo.app/rpc/ai/p/anthropic/messages", {
        method: "POST",
        headers: {
          cookie: `${AI_KEY_COOKIE}=${encodeURIComponent(vaultToken)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "claude-sonnet-4-5-20250929", messages: [] }),
      }),
      opts,
    );
    expect(antRes?.status).toBe(200);
    expect(seen[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen[0]?.headers["x-api-key"]).toBe("sk-ant-api03-abcdef9876");
    expect(seen[0]?.headers["anthropic-version"]).toBe("2023-06-01");

    // Blocking local-only provider in Cloud mode
    const ollamaCloud = await handleAiByokRequest(
      new Request("https://api.ezzo.app/rpc/ai/key", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "ollama", baseUrl: "http://localhost:11434/v1" }),
      }),
      opts,
    );
    expect(ollamaCloud?.status).toBe(400);

    // Local OSS mode enables Ollama keyless out of the box
    const localOllamaRes = await handleAiByokRequest(
      new Request("http://localhost:3000/api/ai/p/ollama/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "qwen2.5-coder:14b", messages: [] }),
      }),
      { ...opts, prefix: "/api/ai", allowLocalhost: true, secureCookie: false, sameSite: "Lax" },
    );
    expect(localOllamaRes?.status).toBe(200);
    expect(seen[1]?.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(seen[1]?.headers.authorization).toBeUndefined();
  });

  test("normalizes provider models and infers providers from base URLs", () => {
    expect(PROVIDERS.length).toBeGreaterThanOrEqual(11);
    expect(inferProviderFromBaseUrl("https://api.anthropic.com/v1")).toBe("anthropic");
    expect(inferProviderFromBaseUrl("https://api.openai.com/v1")).toBe("openai");
    expect(
      inferProviderFromBaseUrl("https://generativelanguage.googleapis.com/v1beta/openai"),
    ).toBe("google");
    expect(inferProviderFromBaseUrl("http://localhost:11434/v1")).toBe("ollama");

    const googleModels = normalizeModelsResponse("google", {
      data: [{ id: "models/gemini-2.5-pro" }, { id: "models/gemini-2.5-flash" }],
    });
    expect(googleModels).toEqual([
      { id: "gemini-2.5-flash", vision: true, recommended: true },
      { id: "gemini-2.5-pro", vision: true, recommended: true },
    ]);

    const openaiModels = normalizeModelsResponse("openai", {
      data: [{ id: "gpt-4.1" }, { id: "o3" }, { id: "text-embedding-3-small" }, { id: "tts-1" }],
    });
    expect(openaiModels).toEqual([
      { id: "gpt-4.1", vision: true, recommended: true },
      { id: "o3", vision: true, reasoning: true },
    ]);
  });

  test("verifies provider API keys on save and via /key/verify, rejecting 401/403 keys", async () => {
    const mockFetch: typeof fetch = (async (input, init) => {
      const headers = new Headers(init?.headers);
      const url = String(input);
      if (url === "https://api.anthropic.com/v1/models") {
        if (headers.get("x-api-key") === "sk-ant-valid-12345") {
          return Response.json({ data: [{ id: "claude-sonnet-4-5-20250929" }] });
        }
        return Response.json({ error: "invalid_api_key" }, { status: 401 });
      }
      if (url === "https://openrouter.ai/api/v1/auth/key") {
        return headers.get("authorization") === "Bearer sk-or-valid-12345"
          ? Response.json({ data: { label: "ok" } })
          : Response.json({ error: "unauthorized" }, { status: 401 });
      }
      return Response.json({ data: [] });
    }) as typeof fetch;

    const opts = {
      prefix: "/rpc/ai",
      secret,
      allowLocalhost: false,
      secureCookie: true,
      sameSite: "None" as const,
      defaultReturnUrl: "https://low-staging.ezzo.app",
      fetchImpl: mockFetch,
    };

    // Invalid Anthropic key is rejected with 400 before setting cookie
    const badRes = await handleAiByokRequest(
      new Request("https://api.ezzo.app/rpc/ai/key", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "anthropic", apiKey: "sk-ant-bad" }),
      }),
      opts,
    );
    expect(badRes?.status).toBe(400);
    expect(badRes?.headers.get("set-cookie")).toBeNull();

    // Valid Anthropic key is verified, saved, and returns model count
    const goodRes = await handleAiByokRequest(
      new Request("https://api.ezzo.app/rpc/ai/key", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "anthropic", apiKey: "sk-ant-valid-12345" }),
      }),
      opts,
    );
    expect(goodRes?.status).toBe(200);
    const saved = (await goodRes!.json()) as {
      verification?: { ok: boolean; verified: boolean; modelCount?: number };
    };
    expect(saved.verification?.ok).toBe(true);
    expect(saved.verification?.verified).toBe(true);
    expect(saved.verification?.modelCount).toBe(1);

    // POST /key/verify checks OpenRouter key via /auth/key
    const vaultToken = await encryptAiKeyVault(
      { v: 2, keys: { openrouter: { apiKey: "sk-or-valid-12345", source: "manual" } } },
      secret,
    );
    const verifyRes = await handleAiByokRequest(
      new Request("https://api.ezzo.app/rpc/ai/key/verify", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${AI_KEY_COOKIE}=${encodeURIComponent(vaultToken)}`,
        },
        body: JSON.stringify({ provider: "openrouter" }),
      }),
      opts,
    );
    expect(verifyRes?.status).toBe(200);
    const verified = (await verifyRes!.json()) as { ok: boolean; verified: boolean };
    expect(verified.ok).toBe(true);
    expect(verified.verified).toBe(true);
  });

  test("supports AWS Bedrock regional endpoint and Azure OpenAI api-key + /openai/v1 normalization", async () => {
    expect(PROVIDERS.length).toBe(18);
    expect(bedrockBaseUrl("eu-central-1")).toBe(
      "https://bedrock-runtime.eu-central-1.amazonaws.com/openai/v1",
    );
    expect(
      inferProviderFromBaseUrl("https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1"),
    ).toBe("bedrock");
    expect(inferProviderFromBaseUrl("https://acme.openai.azure.com/openai/v1")).toBe("azure");

    const seen: { url: string; headers: Record<string, string> }[] = [];
    const mockFetch: typeof fetch = (async (input, init) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      seen.push({ url: String(input), headers });
      return Response.json({ data: [{ id: "gpt-4.1" }] });
    }) as typeof fetch;

    const opts = {
      prefix: "/rpc/ai",
      secret,
      allowLocalhost: false,
      secureCookie: true,
      sameSite: "None" as const,
      defaultReturnUrl: "https://low-staging.ezzo.app",
      fetchImpl: mockFetch,
    };

    // Saving Azure OpenAI with bare resource URL auto-appends /openai/v1 and uses api-key header
    const putAzure = await handleAiByokRequest(
      new Request("https://api.ezzo.app/rpc/ai/key", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "azure",
          apiKey: "azure-secret-key-9999",
          baseUrl: "https://acme.openai.azure.com",
        }),
      }),
      opts,
    );
    expect(putAzure?.status).toBe(200);
    expect(seen[0]?.url).toBe("https://acme.openai.azure.com/openai/v1/models");
    expect(seen[0]?.headers["api-key"]).toBe("azure-secret-key-9999");
    expect(seen[0]?.headers.authorization).toBeUndefined();

    // Extract cookie and call /p/azure/chat/completions
    const setCookie = putAzure!.headers.get("set-cookie") ?? "";
    const cookieVal = /ezzo_ai_key=([^;]+)/.exec(setCookie)?.[1] ?? "";
    const chatAzure = await handleAiByokRequest(
      new Request("https://api.ezzo.app/rpc/ai/p/azure/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${AI_KEY_COOKIE}=${cookieVal}`,
        },
        body: JSON.stringify({ model: "gpt-4.1", messages: [] }),
      }),
      opts,
    );
    expect(chatAzure?.status).toBe(200);
    expect(seen[1]?.url).toBe("https://acme.openai.azure.com/openai/v1/chat/completions");
    expect(seen[1]?.headers["api-key"]).toBe("azure-secret-key-9999");

    // AWS Bedrock uses regional OpenAI-compat endpoint with Bearer token
    const putBedrock = await handleAiByokRequest(
      new Request("https://api.ezzo.app/rpc/ai/key", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "bedrock",
          apiKey: "ABSK-bedrock-key-1234",
          baseUrl: bedrockBaseUrl("eu-west-1"),
        }),
      }),
      opts,
    );
    expect(putBedrock?.status).toBe(200);
    expect(seen[2]?.url).toBe("https://bedrock-runtime.eu-west-1.amazonaws.com/openai/v1/models");
    expect(seen[2]?.headers.authorization).toBe("Bearer ABSK-bedrock-key-1234");
  });

  test("generates PKCE S256 pair and builds OpenRouter authorization URL", async () => {
    const pair = await generatePkcePair();
    expect(pair.verifier.length).toBeGreaterThanOrEqual(40);
    expect(pair.challenge.length).toBeGreaterThanOrEqual(40);
    expect(pair.challenge).not.toBe(pair.verifier);

    const authUrl = new URL(
      buildOpenRouterAuthUrl(
        "https://low-staging-api.ezzo.app/rpc/ai/oauth/openrouter/callback",
        pair.challenge,
      ),
    );
    expect(authUrl.origin).toBe("https://openrouter.ai");
    expect(authUrl.pathname).toBe("/auth");
    expect(authUrl.searchParams.get("code_challenge")).toBe(pair.challenge);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
  });

  test("enforces HttpOnly cookie flags, key masking, and SSRF protection", () => {
    const cookie = buildHttpOnlyCookie("ezzo_ai_key", "v1.abc.def", {
      maxAge: 86400,
      secure: true,
      sameSite: "None",
    });
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=None");
    expect(parseCookieHeader(`foo=1; ezzo_ai_key=v1.abc.def; bar=2`, "ezzo_ai_key")).toBe(
      "v1.abc.def",
    );
    expect(formatKeyHint("sk-or-v1-abcdefghij1234")).toBe("sk-or-…1234");

    expect(
      sanitizeUpstreamBaseUrl("https://openrouter.ai/api/v1/", { allowLocalhost: false }),
    ).toBe("https://openrouter.ai/api/v1");
    expect(() =>
      sanitizeUpstreamBaseUrl("http://169.254.169.254/latest", { allowLocalhost: false }),
    ).toThrow();
    expect(() =>
      sanitizeUpstreamBaseUrl("http://localhost:11434/v1", { allowLocalhost: false }),
    ).toThrow();
    expect(sanitizeUpstreamBaseUrl("http://localhost:11434/v1", { allowLocalhost: true })).toBe(
      "http://localhost:11434/v1",
    );
  });
});
