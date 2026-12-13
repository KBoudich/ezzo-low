import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  components,
  connectionRule,
  frontends,
  isSingle,
  kindByCtor,
  label,
  noStarterNote,
  rulesFor,
  sstVersion,
} from "../src";

const end = (kind: string, managed = true) => ({ kind, managed });

test("the catalog describes a pinned SST version and has no duplicate kinds", () => {
  expect(sstVersion).toMatch(/^4\./);
  expect(components.size).toBeGreaterThan(40);
  expect(kindByCtor.get("sst.aws.Function")).toBe("aws.Function");
  expect(kindByCtor.size).toBe(components.size);
});

test("props carry what a form needs", () => {
  const fn = components.get("aws.Function")!;
  expect(fn.props.find((p) => p.name === "memory")?.control).toBe("size");
  expect(fn.props.find((p) => p.name === "runtime")?.options).toContain("nodejs22.x");
  expect(fn.props.some((p) => p.name.startsWith("_"))).toBe(false);
});

test("connection rules", () => {
  expect(connectionRule(end("aws.Function"), end("aws.Bucket"))?.kind).toBe("link");
  expect(connectionRule(end("aws.ApiGatewayV2"), end("aws.Function"))?.kind).toBe("route");
  expect(connectionRule(end("aws.Queue"), end("aws.Function"))?.kind).toBe("subscribe");
  expect(connectionRule(end("aws.Cron"), end("aws.Function"))?.kind).toBe("schedule");
  expect(connectionRule(end("aws.Bucket"), end("aws.Queue"))).toBeUndefined();
  expect(connectionRule(end("custom", false), end("aws.Bucket"))).toBeUndefined();
  // A function may link to hand-written code: we cannot know it is not linkable.
  expect(connectionRule(end("aws.Function"), end("custom", false))?.kind).toBe("link");
  expect(rulesFor("cloudflare.Worker")[0]?.kind).toBe("link");
  expect(connectionRule(end("cloudflare.Worker"), end("cloudflare.Bucket"))?.kind).toBe("link");
  expect(connectionRule(end("cloudflare.Worker"), end("cloudflare.D1"))?.kind).toBe("link");
  expect(connectionRule(end("cloudflare.Worker"), end("cloudflare.Kv"))?.kind).toBe("link");
  expect(connectionRule(end("cloudflare.Worker"), end("cloudflare.Queue"))?.kind).toBe("link");
  expect(connectionRule(end("cloudflare.Queue"), end("cloudflare.Worker"))?.kind).toBe("subscribe");
  expect(connectionRule(end("cloudflare.Cron"), end("cloudflare.Worker"))?.kind).toBe("schedule");
  expect(isSingle(rulesFor("cloudflare.Queue").find((rule) => rule.kind === "subscribe")!)).toBe(
    true,
  );
});

test("frontends are in the catalog and connect to an API by URL before falling back to link", () => {
  for (const kind of ["aws.Astro", "aws.Nextjs", "aws.StaticSite", "cloudflare.Astro"]) {
    expect(components.has(kind)).toBe(true);
  }
  const toApi = connectionRule(end("aws.Astro"), end("aws.ApiGatewayV2"));
  expect(toApi).toMatchObject({ kind: "url", env: "PUBLIC_API_URL" });
  expect(connectionRule(end("aws.StaticSite"), end("aws.ApiGatewayV2"))).toMatchObject({
    kind: "url",
    env: "VITE_API_URL",
  });
  // An SSR frontend can also link to resources directly; a static site cannot.
  expect(connectionRule(end("aws.Astro"), end("aws.Bucket"))?.kind).toBe("link");
  expect(connectionRule(end("aws.StaticSite"), end("aws.Bucket"))).toBeUndefined();
});

// Every component SST ships for Cloudflare must be in the catalog. The sources only exist where `bun run extract`
// installed SST's platform, so this test is reported as skipped (not passed) where they are missing.

const SST_CLOUDFLARE = join(
  import.meta.dir,
  "../sst-project/.sst/platform/src/components/cloudflare",
);
// Files in that folder that are not components: helpers, DNS and account plumbing, the experimental area.
const NOT_COMPONENTS = new Set([
  "account-id",
  "binding",
  "dns",
  "experimental",
  "helpers",
  "index",
  "providers",
  "queue-worker-subscriber",
  "ssr-site",
]);
test.if(existsSync(SST_CLOUDFLARE))(
  "every Cloudflare component in SST's sources has a catalog entry",
  () => {
    const shipped = readdirSync(SST_CLOUDFLARE)
      .map((f) => f.replace(/\.ts$/, ""))
      .filter((f) => !NOT_COMPONENTS.has(f))
      // durable-object.ts -> DurableObject, static-site-v2.ts -> StaticSiteV2
      .map((f) => f.replace(/(^|-)(\w)/g, (_, __, c: string) => c.toUpperCase()));
    const inCatalog = new Set(
      [...components.keys()].filter((k) => k.startsWith("cloudflare.")).map(label),
    );
    expect(shipped.filter((name) => !inCatalog.has(name))).toEqual([]);
  },
);

describe("frontends without a starter", () => {
  test("Remix points to React Router; other languages are out of scope by design", () => {
    expect(noStarterNote("aws.Remix")).toContain("React Router");
    for (const kind of ["aws.SvelteKit", "aws.Nuxt", "aws.SolidStart", "aws.Analog"])
      expect(noStarterNote(kind)).toContain("React and Astro sites only");
  });
  test("a frontend with a starter, or a kind that is not a frontend, has no note", () => {
    for (const kind of [
      "aws.Astro",
      "cloudflare.Astro",
      "aws.TanStackStart",
      "cloudflare.ReactRouter",
    ])
      expect(noStarterNote(kind)).toBeUndefined();
    expect(noStarterNote("aws.Function")).toBeUndefined();
  });
  test("every SST frontend has a starter or a reason", () => {
    for (const f of Object.values(frontends))
      expect(Boolean(f.template) !== Boolean(f.instead)).toBe(true);
  });
});
