import { describe, expect, test } from "bun:test";
import {
  ANTHROPIC_HEADERS,
  evaluateCors,
  extractPostProbeResult,
  extractPreflightResult,
  formatMarkdownTable,
  headersAllowed,
  methodAllowed,
  ORIGIN,
  originAllowed,
  type ProviderSpec,
  STANDARD_HEADERS,
} from "../src/cors";

const openaiSpec: ProviderSpec = {
  name: "OpenAI",
  endpoint: "https://api.openai.com/v1/chat/completions",
  requestHeaders: STANDARD_HEADERS,
};

const anthropicSpec: ProviderSpec = {
  name: "Anthropic",
  endpoint: "https://api.anthropic.com/v1/messages",
  requestHeaders: ANTHROPIC_HEADERS,
};

describe("CORS header helpers", () => {
  test("originAllowed matches wildcard or exact origin (case-insensitive)", () => {
    expect(originAllowed("*", ORIGIN)).toBe(true);
    expect(originAllowed("http://localhost:5199", ORIGIN)).toBe(true);
    expect(originAllowed("HTTP://LOCALHOST:5199", ORIGIN)).toBe(true);
    expect(originAllowed("https://example.com", ORIGIN)).toBe(false);
    expect(originAllowed(null, ORIGIN)).toBe(false);
    expect(originAllowed("", ORIGIN)).toBe(false);
  });

  test("methodAllowed checks POST or wildcard", () => {
    expect(methodAllowed("GET, POST, OPTIONS")).toBe(true);
    expect(methodAllowed("post")).toBe(true);
    expect(methodAllowed("*")).toBe(true);
    expect(methodAllowed("GET, HEAD")).toBe(false);
    expect(methodAllowed(null)).toBe(false);
  });

  test("headersAllowed requires explicit authorization per Fetch spec, not just wildcard", () => {
    expect(headersAllowed("authorization, content-type", STANDARD_HEADERS)).toEqual({
      allowed: true,
      wildcardOnlyForAuth: false,
    });
    expect(headersAllowed("Authorization, Content-Type, X-Title", STANDARD_HEADERS)).toEqual({
      allowed: true,
      wildcardOnlyForAuth: false,
    });
    expect(headersAllowed("*, authorization", STANDARD_HEADERS)).toEqual({
      allowed: true,
      wildcardOnlyForAuth: false,
    });
    // Wildcard '*' alone does not cover 'Authorization' in the Fetch specification
    expect(headersAllowed("*", STANDARD_HEADERS)).toEqual({
      allowed: false,
      wildcardOnlyForAuth: true,
    });
    // Wildcard '*' does cover non-Authorization headers
    expect(headersAllowed("*", ["content-type", "x-custom"])).toEqual({
      allowed: true,
      wildcardOnlyForAuth: false,
    });
    // Missing one of the required headers
    expect(headersAllowed("authorization, content-type", ANTHROPIC_HEADERS)).toEqual({
      allowed: false,
      wildcardOnlyForAuth: false,
    });
    expect(headersAllowed(null, STANDARD_HEADERS)).toEqual({
      allowed: false,
      wildcardOnlyForAuth: false,
    });
  });

  test("extractPreflightResult and extractPostProbeResult read Response headers", () => {
    const preflightRes = new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, content-type",
        "Access-Control-Max-Age": "86400",
      },
    });
    expect(extractPreflightResult(preflightRes)).toEqual({
      status: 204,
      allowOrigin: "*",
      allowMethods: "POST, OPTIONS",
      allowHeaders: "authorization, content-type",
      allowCredentials: null,
      maxAge: "86400",
    });

    const postRes = new Response("{}", {
      status: 401,
      headers: { "Access-Control-Allow-Origin": "http://localhost:5199" },
    });
    expect(extractPostProbeResult(postRes)).toEqual({
      status: 401,
      allowOrigin: "http://localhost:5199",
    });
  });
});

describe("evaluateCors verdict logic", () => {
  test("verdict is 'direct' with readable errors when preflight and error response allow origin & headers", () => {
    const res = evaluateCors(
      openaiSpec,
      {
        status: 200,
        allowOrigin: ORIGIN,
        allowMethods: "GET, OPTIONS, POST",
        allowHeaders: "authorization, content-type",
        allowCredentials: null,
        maxAge: "86400",
      },
      {
        status: 401,
        allowOrigin: "*",
      },
    );
    expect(res.verdict).toBe("direct");
    expect(res.allowsOrigin).toBe(true);
    expect(res.allowsAuthHeader).toBe(true);
    expect(res.readableErrors).toBe(true);
  });

  test("verdict is 'direct' with readableErrors=false when POST error lacks ACAO (e.g. Anthropic, Cerebras)", () => {
    const res = evaluateCors(
      anthropicSpec,
      {
        status: 200,
        allowOrigin: "*",
        allowMethods: "POST, OPTIONS",
        allowHeaders:
          "authorization, content-type, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access",
        allowCredentials: "true",
        maxAge: "600",
      },
      {
        status: 401,
        allowOrigin: null,
      },
    );
    expect(res.verdict).toBe("direct");
    expect(res.allowsOrigin).toBe(true);
    expect(res.allowsAuthHeader).toBe(true);
    expect(res.readableErrors).toBe(false);
    expect(res.note).toContain("error unreadable");
  });

  test("verdict is 'needs relay' when ACAH is '*' without explicit Authorization (e.g. xAI)", () => {
    const res = evaluateCors(
      {
        name: "xAI",
        endpoint: "https://api.x.ai/v1/chat/completions",
        requestHeaders: STANDARD_HEADERS,
      },
      {
        status: 200,
        allowOrigin: "*",
        allowMethods: "*",
        allowHeaders: "*",
        allowCredentials: null,
        maxAge: null,
      },
      {
        status: 400,
        allowOrigin: "*",
      },
    );
    expect(res.verdict).toBe("needs relay");
    expect(res.allowsOrigin).toBe(true);
    expect(res.allowsAuthHeader).toBe(false);
    expect(res.readableErrors).toBe(true);
    expect(res.note).toContain("Fetch spec requires explicit 'Authorization'");
  });

  test("verdict is 'needs relay' when preflight omits Access-Control-Allow-Origin or fails status", () => {
    const noOrigin = evaluateCors(
      openaiSpec,
      {
        status: 200,
        allowOrigin: null,
        allowMethods: "POST",
        allowHeaders: "authorization, content-type",
        allowCredentials: null,
        maxAge: null,
      },
      { status: 401, allowOrigin: null },
    );
    expect(noOrigin.verdict).toBe("needs relay");
    expect(noOrigin.allowsOrigin).toBe(false);

    const status403 = evaluateCors(
      openaiSpec,
      {
        status: 403,
        allowOrigin: "*",
        allowMethods: "POST",
        allowHeaders: "authorization, content-type",
        allowCredentials: null,
        maxAge: null,
      },
      { status: 401, allowOrigin: "*" },
    );
    expect(status403.verdict).toBe("needs relay");
  });

  test("verdict is 'unknown' when provider is unreachable (e.g. local server not running)", () => {
    const res = evaluateCors(
      {
        name: "Ollama (local)",
        endpoint: "http://localhost:11434/v1/chat/completions",
        requestHeaders: STANDARD_HEADERS,
        local: true,
      },
      null,
      null,
      "Skipped (local server not running)",
    );
    expect(res.verdict).toBe("unknown");
    expect(res.preflightStatus).toBeNull();
    expect(res.note).toBe("Skipped (local server not running)");

    const table = formatMarkdownTable([res]);
    expect(table).toContain(
      "| Ollama (local) | `http://localhost:11434/v1/chat/completions` | — | — | — | — | **unknown** |",
    );
  });
});
