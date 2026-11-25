import { describe, expect, test } from "bun:test";
import {
  credentialsFor,
  isRegistryProvider,
  loadProviderIndex,
  PROVIDER_NAMES,
  PROVIDER_ORDER,
  PROVIDER_REGISTRY,
  pulumiProviderOf,
} from "../src";

describe("the provider registry", () => {
  test("lists exactly the providers the index covers, each pinned to the version the index was built from", async () => {
    expect([...PROVIDER_ORDER]).toEqual(PROVIDER_NAMES);
    for (const name of PROVIDER_ORDER) {
      expect(PROVIDER_REGISTRY[name].name).toBe(name);
      expect(PROVIDER_REGISTRY[name].version).toBe((await loadProviderIndex(name)).version);
      // SST wants a plain version in `providers`, without a leading v.
      expect(PROVIDER_REGISTRY[name].version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  test("only SST's own providers go unversioned, the rest must be pinned (SST refuses them otherwise)", () => {
    expect(PROVIDER_ORDER.filter((n) => PROVIDER_REGISTRY[n].builtIn)).toEqual([
      "aws",
      "cloudflare",
    ]);
  });

  test("each provider says how it signs in, and says what it needs", () => {
    expect(PROVIDER_REGISTRY.aws.auth).toBe("oidc");
    expect(PROVIDER_REGISTRY.random.auth).toBe("none");
    expect(PROVIDER_REGISTRY.tls.auth).toBe("none");
    for (const name of PROVIDER_ORDER) {
      const spec = PROVIDER_REGISTRY[name];
      // A provider that signs in with secrets lists them and explains how to get them; the others list none.
      expect(spec.auth === "secrets").toBe(spec.credentials.length > 0);
      if (spec.auth === "secrets") expect(spec.setup.length).toBeGreaterThan(0);
      for (const c of spec.credentials) expect(c.env).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
    expect(PROVIDER_REGISTRY.vercel.credentials.map((c) => c.env)).toEqual(["VERCEL_API_TOKEN"]);
    expect(PROVIDER_REGISTRY.cloudflare.credentials.map((c) => c.env)).toEqual([
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_DEFAULT_ACCOUNT_ID",
    ]);
  });

  test("the secrets a deploy needs are the providers' together, once each, never AWS's", () => {
    expect(credentialsFor(["aws"])).toEqual([]);
    expect(credentialsFor(["random", "tls"])).toEqual([]);
    expect(credentialsFor(["aws", "cloudflare", "vercel", "cloudflare"])).toEqual([
      "CLOUDFLARE_API_TOKEN",
      "CLOUDFLARE_DEFAULT_ACCOUNT_ID",
      "VERCEL_API_TOKEN",
    ]);
    // A name the registry does not know contributes nothing, rather than failing a deploy.
    expect(credentialsFor(["stripe"])).toEqual([]);
  });

  test("a name is a provider only if it is listed, and a Pulumi kind finds its provider", () => {
    expect(isRegistryProvider("vercel")).toBe(true);
    expect(isRegistryProvider("stripe")).toBe(false);
    expect(isRegistryProvider("")).toBe(false);
    expect(pulumiProviderOf("pulumi:vercel.Project")).toBe("vercel");
    expect(pulumiProviderOf("pulumi:random.RandomPassword")).toBe("random");
    expect(pulumiProviderOf("pulumi:stripe.Product")).toBeUndefined();
  });
});
