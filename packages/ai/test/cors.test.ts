import { describe, expect, test } from "bun:test";
import {
  ANTHROPIC_HEADERS,
  ANTHROPIC_NON_SECRET_HEADERS,
  buildPostProbeHeaders,
  evaluateCors,
  extractPostProbeResult,
  extractPreflightResult,
  formatHeaderEvidence,
  formatMarkdownTable,
  headersAllowed,
  methodAllowed,
  ORIGIN,
  originAllowed,
  PROVIDERS,
  type ProviderSpec,
  SECRET_HEADER_NAMES,
  STANDARD_HEADERS,
  STANDARD_NON_SECRET_HEADERS,
  USER_AGENT,
} from "../scripts/cors";

const openaiSpec: ProviderSpec = {
  name: "OpenAI",
  endpoint: "https://api.openai.com/v1/chat/completions",
  requestHeaders: STANDARD_HEADERS,
  nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
};

const anthropicSpec: ProviderSpec = {
  name: "Anthropic",
  endpoint: "https://api.anthropic.com/v1/messages",
  requestHeaders: ANTHROPIC_HEADERS,
  nonSecretHeaders: ANTHROPIC_NON_SECRET_HEADERS,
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

  test("buildPostProbeHeaders includes every non-secret header from requestHeaders and never sends secrets", () => {
    for (const spec of PROVIDERS) {
      const postHeaders = buildPostProbeHeaders(spec, ORIGIN, USER_AGENT);
      expect(postHeaders.Origin).toBe(ORIGIN);
      expect(postHeaders["User-Agent"]).toBe(USER_AGENT);
      for (const reqHdr of spec.requestHeaders) {
        const lower = reqHdr.toLowerCase();
        if (SECRET_HEADER_NAMES.has(lower)) {
          expect(postHeaders[lower]).toBeUndefined();
        } else {
          expect(postHeaders[lower]).toBeDefined();
          expect(postHeaders[lower]).toBe(spec.nonSecretHeaders[lower]);
        }
      }
    }

    const anthropicPost = buildPostProbeHeaders(anthropicSpec);
    expect(anthropicPost).toEqual({
      Origin: ORIGIN,
      "User-Agent": USER_AGENT,
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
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
      headers: {
        "Access-Control-Allow-Origin": "http://localhost:5199",
        "Access-Control-Allow-Credentials": "true",
      },
    });
    expect(extractPostProbeResult(postRes)).toEqual({
      status: 401,
      allowOrigin: "http://localhost:5199",
      allowCredentials: "true",
    });
  });
});

describe("evaluateCors verdict logic", () => {
  test("verdict is 'direct', canCallDirectly='yes', errorsReadable='yes' when preflight and POST error allow origin & headers (e.g. OpenAI, Anthropic with required headers)", () => {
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
        allowOrigin: "*",
        allowCredentials: "true",
      },
    );
    expect(res.verdict).toBe("direct");
    expect(res.canCallDirectly).toBe("yes");
    expect(res.errorsReadable).toBe("yes");
    expect(res.allowsOrigin).toBe(true);
    expect(res.allowsAuthHeader).toBe(true);
  });

  test("errorsReadable is 'unknown (needs a real key to test)' when unauthenticated POST lacks ACAO (e.g. Cerebras)", () => {
    const res = evaluateCors(
      {
        name: "Cerebras",
        endpoint: "https://api.cerebras.ai/v1/chat/completions",
        requestHeaders: STANDARD_HEADERS,
        nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
      },
      {
        status: 200,
        allowOrigin: "*",
        allowMethods: "POST, OPTIONS",
        allowHeaders: "authorization, content-type",
        allowCredentials: null,
        maxAge: "600",
      },
      {
        status: 401,
        allowOrigin: null,
        allowCredentials: null,
      },
    );
    expect(res.verdict).toBe("direct");
    expect(res.canCallDirectly).toBe("yes");
    expect(res.errorsReadable).toBe("unknown (needs a real key to test)");
    expect(res.allowsOrigin).toBe(true);
    expect(res.allowsAuthHeader).toBe(true);
    expect(res.note).toContain("needs a real key to test");
  });

  test("errorsReadable is 'no' when POST returns a non-matching ACAO origin", () => {
    const res = evaluateCors(
      openaiSpec,
      {
        status: 200,
        allowOrigin: ORIGIN,
        allowMethods: "POST",
        allowHeaders: "authorization, content-type",
        allowCredentials: null,
        maxAge: null,
      },
      {
        status: 401,
        allowOrigin: "https://console.example.com",
        allowCredentials: null,
      },
    );
    expect(res.verdict).toBe("direct");
    expect(res.canCallDirectly).toBe("yes");
    expect(res.errorsReadable).toBe("no");
  });

  test("verdict is 'needs relay' and canCallDirectly='no' when ACAH is '*' without explicit Authorization (e.g. xAI)", () => {
    const res = evaluateCors(
      {
        name: "xAI",
        endpoint: "https://api.x.ai/v1/chat/completions",
        requestHeaders: STANDARD_HEADERS,
        nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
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
        allowCredentials: null,
      },
    );
    expect(res.verdict).toBe("needs relay");
    expect(res.canCallDirectly).toBe("no");
    expect(res.errorsReadable).toBe("yes");
    expect(res.allowsOrigin).toBe(true);
    expect(res.allowsAuthHeader).toBe(false);
    expect(res.note).toContain(
      "WHATWG Fetch spec § 4.9 / § 3.2.2 requires explicit 'Authorization'",
    );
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
      { status: 401, allowOrigin: null, allowCredentials: null },
    );
    expect(noOrigin.verdict).toBe("needs relay");
    expect(noOrigin.canCallDirectly).toBe("no");
    expect(noOrigin.allowsOrigin).toBe(false);
    expect(noOrigin.errorsReadable).toBe("unknown (needs a real key to test)");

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
      { status: 401, allowOrigin: "*", allowCredentials: null },
    );
    expect(status403.verdict).toBe("needs relay");
    expect(status403.canCallDirectly).toBe("no");
    expect(status403.errorsReadable).toBe("yes");
  });

  test("verdict, canCallDirectly, and errorsReadable are 'unknown' when provider is unreachable", () => {
    const res = evaluateCors(
      {
        name: "Ollama (local)",
        endpoint: "http://localhost:11434/v1/chat/completions",
        requestHeaders: STANDARD_HEADERS,
        nonSecretHeaders: STANDARD_NON_SECRET_HEADERS,
        local: true,
      },
      null,
      null,
      "Skipped (local server not running)",
    );
    expect(res.verdict).toBe("unknown");
    expect(res.canCallDirectly).toBe("unknown");
    expect(res.errorsReadable).toBe("unknown");
    expect(res.preflightStatus).toBeNull();
    expect(res.note).toBe("Skipped (local server not running)");

    const table = formatMarkdownTable([res]);
    expect(table).toContain(
      "| Ollama (local) | `http://localhost:11434/v1/chat/completions` | — | — | — | unknown | unknown | **unknown** |",
    );
  });

  test("formatHeaderEvidence outputs only ACAO/ACAH/ACAM/ACAC/max-age lines", () => {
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
        allowOrigin: "*",
        allowCredentials: "true",
      },
    );
    const evidence = formatHeaderEvidence([res]);
    expect(evidence).toContain("access-control-allow-origin: *");
    expect(evidence).toContain(
      "access-control-allow-headers: authorization, content-type, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access",
    );
    expect(evidence).toContain("access-control-allow-methods: POST, OPTIONS");
    expect(evidence).toContain("access-control-allow-credentials: true");
    expect(evidence).toContain("access-control-max-age: 600");
  });
});
