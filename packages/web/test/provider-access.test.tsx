import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProviderAccess } from "../src/CloudPreview";

const html = (providers: Parameters<typeof ProviderAccess>[0]["providers"]) =>
  renderToStaticMarkup(<ProviderAccess providers={providers} />);

describe("the credentials checklist", () => {
  test("a stack with only AWS, or with providers that need nothing, shows none", () => {
    expect(html(["aws"])).toBe("");
    expect(html(["aws", "random", "tls"])).toBe("");
  });

  test("Vercel: its own step, the shared steps and its one secret, numbered after AWS's step", () => {
    const out = html(["aws", "vercel"]);
    expect(out).toContain("2b · Give GitHub access to Vercel");
    expect(out).toContain("access token");
    expect(out).toContain("<code>VERCEL_API_TOKEN</code>");
    expect(out).toContain("the secret ");
    expect(out).toContain("<b>preview</b>");
    expect(out).toContain("<b>production</b>");
    // Nothing of Cloudflare's.
    expect(out).not.toContain("CLOUDFLARE");
    expect(out).not.toContain("Workers");
  });

  test("Cloudflare keeps the steps and the two secrets it always had", () => {
    const out = html(["cloudflare"]);
    expect(out).toContain("2 · Give GitHub access to Cloudflare");
    expect(out).toContain("Edit Cloudflare Workers");
    expect(out).toContain("<code>CLOUDFLARE_API_TOKEN</code>");
    expect(out).toContain("<code>CLOUDFLARE_DEFAULT_ACCOUNT_ID</code>");
    expect(out).toContain("the secrets ");
  });

  test("several providers are named together, each step says whose it is, and the secrets are listed once", () => {
    const out = html(["cloudflare", "random", "vercel"]);
    expect(out).toContain("Give GitHub access to Cloudflare and Vercel");
    expect(out).toContain("<b>Cloudflare: </b>");
    expect(out).toContain("<b>Vercel: </b>");
    expect(out).toContain("These cannot");
    expect(out.match(/CLOUDFLARE_API_TOKEN/g)).toHaveLength(1);
    expect(out).toContain("VERCEL_API_TOKEN");
  });

  test("says it cannot read the secrets, so it cannot say whether they are set", () => {
    expect(html(["vercel"])).toContain("cannot read secrets");
  });
});
