import { describe, expect, test } from "bun:test";
import { CUSTOM_KIND } from "@ezzo-low/graph";
import { assessConnection, detourViaFunction } from "../src";

const m = (kind: string) => ({ kind, managed: true });
const custom = { kind: CUSTOM_KIND, managed: false };

describe("judging a connection before it is made", () => {
  test("says which kind each valid pairing would make", () => {
    const kinds = (a: string, b: string) => {
      const r = assessConnection(m(a), m(b));
      return r.ok ? r.kind : `refused: ${r.hint}`;
    };
    expect(kinds("aws.Function", "aws.Bucket")).toBe("link");
    expect(kinds("aws.Function", "aws.Dynamo")).toBe("link");
    expect(kinds("aws.ApiGatewayV2", "aws.Function")).toBe("route");
    expect(kinds("aws.Queue", "aws.Function")).toBe("subscribe");
    expect(kinds("aws.Bucket", "aws.Function")).toBe("subscribe");
    expect(kinds("aws.Cron", "aws.Function")).toBe("schedule");
    expect(kinds("aws.StaticSite", "aws.ApiGatewayV2")).toBe("url");
    expect(kinds("aws.StaticSite", "aws.Auth")).toBe("url");
  });

  test("an API to a bucket is refused, with the way through a function", () => {
    const r = assessConnection(m("aws.ApiGatewayV2"), m("aws.Bucket"));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.detour).toBe(true);
    expect(r.reverse).toBe(false);
    expect(r.hint).toContain("through a function");
  });

  test("a queue or a cron to a table or a bucket also goes through a function", () => {
    for (const from of ["aws.Queue", "aws.Cron"])
      for (const to of ["aws.Bucket", "aws.Dynamo"]) {
        const r = assessConnection(m(from), m(to));
        // A queue can feed a bucket? No: only a function. A cron cannot use a table directly.
        expect(r.ok === false && r.detour).toBe(true);
      }
  });

  test("no detour into an API or a site, or from a function", () => {
    expect(detourViaFunction(m("aws.Queue"), m("aws.ApiGatewayV2"))).toBe(false);
    expect(detourViaFunction(m("aws.Queue"), m("aws.StaticSite"))).toBe(false);
    expect(detourViaFunction(m("aws.Function"), m("aws.Bucket"))).toBe(false);
    expect(detourViaFunction(custom, m("aws.Bucket"))).toBe(false);
  });

  test("when only the other way works it says so", () => {
    const r = assessConnection(m("aws.ApiGatewayV2"), m("aws.StaticSite"));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reverse).toBe(true);
    expect(r.hint).toContain("the other way works");
  });

  test("custom code is locked as a source and unknown as a target", () => {
    const from = assessConnection(custom, m("aws.Bucket"));
    expect(from.ok).toBe(false);
    if (!from.ok) expect(from.hint).toContain("locked");
    const to = assessConnection(m("aws.Function"), custom);
    expect(to.ok).toBe(true);
    if (to.ok) expect(to.unknown).toBe(true);
    const managed = assessConnection(m("aws.Function"), m("aws.Bucket"));
    if (managed.ok) expect(managed.unknown).toBe(false);
  });

  test("a connection that is a single value says when it would replace the old one", () => {
    const api1 = { kind: "url", props: {}, target: m("aws.ApiGatewayV2") };
    const again = assessConnection(m("aws.StaticSite"), m("aws.ApiGatewayV2"), [api1]);
    expect(again.ok && again.replaces).toBe(true);
    // The sign-in URL is a different value in the same object: it does not replace the API's.
    const auth = assessConnection(m("aws.StaticSite"), m("aws.Auth"), [api1]);
    expect(auth.ok && auth.replaces).toBe(false);
    // Links are a list: a new one never replaces.
    const link = assessConnection(m("aws.Function"), m("aws.Bucket"), [
      { kind: "link", props: {}, target: m("aws.Dynamo") },
    ]);
    expect(link.ok && link.replaces).toBe(false);
  });
});

describe("Cloudflare", () => {
  test("a site can be pointed at a Worker, the way an AWS site is pointed at an API", () => {
    for (const site of [
      "cloudflare.StaticSite",
      "cloudflare.StaticSiteV2",
      "cloudflare.Astro",
      "cloudflare.ReactRouter",
    ]) {
      const a = assessConnection(m(site), m("cloudflare.Worker"));
      expect(a.ok && a.kind).toBe("url");
    }
  });

  test("a Worker uses storage and queues through links, and is fed by a queue or a cron", () => {
    for (const to of [
      "cloudflare.Kv",
      "cloudflare.D1",
      "cloudflare.Bucket",
      "cloudflare.Hyperdrive",
    ]) {
      const a = assessConnection(m("cloudflare.Worker"), m(to));
      expect(a.ok && a.kind).toBe("link");
    }
    expect(assessConnection(m("cloudflare.Queue"), m("cloudflare.Worker")).ok).toBe(true);
    expect(assessConnection(m("cloudflare.Cron"), m("cloudflare.Worker")).ok).toBe(true);
    // Storage does not call anything.
    expect(assessConnection(m("cloudflare.Kv"), m("cloudflare.Worker")).ok).toBe(false);
  });
});

test("Dynamo subscriptions warn when stream is missing", () => {
  const missing = assessConnection(
    { kind: "aws.Dynamo", managed: true, props: {} },
    m("aws.Function"),
  );
  expect(missing.ok && missing.hint).toContain("stream");
  const enabled = assessConnection(
    { kind: "aws.Dynamo", managed: true, props: { stream: "new-image" } },
    m("aws.Function"),
  );
  expect(enabled.ok && enabled.hint).toBeUndefined();
});
