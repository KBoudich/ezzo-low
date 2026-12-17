import { describe, expect, test } from "bun:test";
import {
  evaluateSignupGate,
  extractAllowedHostnames,
  isEmailAllowlisted,
  verifyTurnstileToken,
} from "../src/authGuard";

describe("Auth Hardening: Signup Gate & Cloudflare Turnstile Siteverify", () => {
  test("enforces email/domain allowlist, invite codes, and signup disable switch", () => {
    expect(
      isEmailAllowlisted("karim.boudich@gmail.com", "karim.boudich@gmail.com,*@ezzo.app"),
    ).toBe(true);
    expect(isEmailAllowlisted("ALICE@EZZO.APP", "karim.boudich@gmail.com,*@ezzo.app")).toBe(true);
    expect(isEmailAllowlisted("bot@spam.xyz", "karim.boudich@gmail.com,*@ezzo.app")).toBe(false);

    expect(
      evaluateSignupGate({
        email: "bot@spam.xyz",
        allowlistRaw: "karim.boudich@gmail.com,*@ezzo.app",
      }).ok,
    ).toBe(false);

    expect(
      evaluateSignupGate({
        email: "alice@ezzo.app",
        allowlistRaw: "karim.boudich@gmail.com,*@ezzo.app",
        inviteCodeExpected: "BETA-2026",
        inviteCodeProvided: "WRONG",
      }).ok,
    ).toBe(false);

    expect(
      evaluateSignupGate({
        email: "alice@ezzo.app",
        allowlistRaw: "karim.boudich@gmail.com,*@ezzo.app",
        inviteCodeExpected: "BETA-2026",
        inviteCodeProvided: "BETA-2026",
      }).ok,
    ).toBe(true);

    expect(evaluateSignupGate({ email: "alice@ezzo.app", signupDisabled: true }).ok).toBe(false);
  });

  test("verifies Turnstile token with strict action and hostname checks and fails closed", async () => {
    const allowed = extractAllowedHostnames("https://low-staging.ezzo.app,https://low.ezzo.app");
    expect(allowed.has("low-staging.ezzo.app")).toBe(true);
    expect(allowed.has("low.ezzo.app")).toBe(true);

    // Missing token fails closed
    const missing = await verifyTurnstileToken({
      secret: "sec",
      token: null,
      expectedAction: "signup",
      expectedHostnames: allowed,
    });
    expect(missing.ok).toBe(false);

    // Valid token + matching action + matching hostname passes
    const good = await verifyTurnstileToken({
      secret: "sec",
      token: "valid-token",
      remoteIp: "1.2.3.4",
      expectedAction: "signup",
      expectedHostnames: allowed,
      fetchImpl: (async () =>
        Response.json({
          success: true,
          action: "signup",
          hostname: "low-staging.ezzo.app",
        })) as unknown as typeof fetch,
    });
    expect(good.ok).toBe(true);

    // Wrong action rejected
    const badAction = await verifyTurnstileToken({
      secret: "sec",
      token: "valid-token",
      expectedAction: "signup",
      expectedHostnames: allowed,
      fetchImpl: (async () =>
        Response.json({
          success: true,
          action: "signin",
          hostname: "low-staging.ezzo.app",
        })) as unknown as typeof fetch,
    });
    expect(badAction.ok).toBe(false);

    // Wrong hostname rejected
    const badHost = await verifyTurnstileToken({
      secret: "sec",
      token: "valid-token",
      expectedAction: "signup",
      expectedHostnames: allowed,
      fetchImpl: (async () =>
        Response.json({
          success: true,
          action: "signup",
          hostname: "evil.example.com",
        })) as unknown as typeof fetch,
    });
    expect(badHost.ok).toBe(false);

    // Upstream 500 fails closed
    const upstreamErr = await verifyTurnstileToken({
      secret: "sec",
      token: "valid-token",
      expectedAction: "signup",
      expectedHostnames: allowed,
      fetchImpl: (async () => new Response("err", { status: 500 })) as unknown as typeof fetch,
    });
    expect(upstreamErr.ok).toBe(false);
  });
});
