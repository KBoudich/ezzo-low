import { describe, expect, test } from "bun:test";
import { components } from "@ezzo-low/catalog";
import { emptyGraph, type Graph } from "@ezzo-low/graph";
import { sample, sampleCloudflare, sampleHybrid } from "@ezzo-low/graph/sample";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CloudPill,
  CloudsControl,
  cloudLockReason,
  cloudPillOf,
  isProviderEnabled,
  paletteForClouds,
  toggleCloud,
} from "../src/clouds";
import { StackList } from "../src/Stacks";

const freshEmpty = (): Graph => ({
  ...emptyGraph("demo"),
  app: { name: "demo", region: "eu-west-1", home: "aws", clouds: ["aws", "cloudflare"] },
});

describe("excluding a cloud from the palette", () => {
  test("both clouds on shows both groups and offers both sets of kinds", () => {
    const p = paletteForClouds(components, ["aws", "cloudflare"], "", undefined, undefined);
    expect(p.groups.map((g) => g.cloud)).toEqual(["aws", "cloudflare"]);
    expect(p.allowedKinds).toContain("aws.Function");
    expect(p.allowedKinds).toContain("cloudflare.Worker");
    expect(isProviderEnabled("aws", ["aws", "cloudflare"])).toBe(true);
    expect(isProviderEnabled("cloudflare", ["aws", "cloudflare"])).toBe(true);
  });

  test("turning Cloudflare off removes its group and kinds from the palette", () => {
    const p = paletteForClouds(components, ["aws"], "", undefined, undefined);
    expect(p.groups.map((g) => g.cloud)).toEqual(["aws"]);
    expect(p.allowedKinds.some((k) => k.startsWith("cloudflare."))).toBe(false);
    expect(p.allowedKinds).toContain("aws.Function");
    expect(isProviderEnabled("cloudflare", ["aws"])).toBe(false);
    expect(isProviderEnabled("aws", ["aws"])).toBe(true);
    expect(isProviderEnabled("vercel", ["aws"])).toBe(true);
  });

  test("turning AWS off removes its group and kinds from the palette", () => {
    const p = paletteForClouds(components, ["cloudflare"], "", undefined, undefined);
    expect(p.groups.map((g) => g.cloud)).toEqual(["cloudflare"]);
    expect(p.allowedKinds.some((k) => k.startsWith("aws."))).toBe(false);
    expect(p.allowedKinds).toContain("cloudflare.Worker");
    expect(isProviderEnabled("aws", ["cloudflare"])).toBe(false);
    expect(isProviderEnabled("cloudflare", ["cloudflare"])).toBe(true);
  });
});

describe("refusing to turn off a cloud that has components on the canvas", () => {
  test("refuses to turn off AWS or Cloudflare when its components sit on the canvas, and states why in the control", () => {
    const hybrid: Graph = structuredClone(sampleHybrid);
    const awsRes = toggleCloud(hybrid, "aws");
    expect(awsRes.ok).toBe(false);
    if (!awsRes.ok) {
      expect(awsRes.reason).toContain("Cannot turn off AWS");
      expect(awsRes.reason).toContain("Api");
    }

    const cfRes = toggleCloud(hybrid, "cloudflare");
    expect(cfRes.ok).toBe(false);
    if (!cfRes.ok) {
      expect(cfRes.reason).toContain("Cannot turn off Cloudflare");
      expect(cfRes.reason).toContain("EdgeApi and EdgeCache");
    }

    const html = renderToStaticMarkup(<CloudsControl graph={hybrid} onChange={() => {}} />);
    expect(html).toContain("Cannot turn off AWS");
    expect(html).toContain("EdgeApi and EdgeCache");
    expect((html.match(/aria-disabled="true"/g) ?? []).length).toBe(2);
  });

  test("also counts Pulumi resources of that cloud on the canvas", () => {
    const g: Graph = {
      ...freshEmpty(),
      nodes: [
        {
          id: "p1",
          kind: "pulumi:aws.s3.BucketV2",
          name: "Archive",
          props: {},
          position: { x: 0, y: 0 },
          managed: true,
        },
      ],
    };
    expect(cloudLockReason(g, "aws")).toContain("Archive");
    expect(cloudLockReason(g, "cloudflare")).toBeUndefined();
  });

  test("toggles clouds on an empty canvas, updates home when needed, and keeps at least one cloud on", () => {
    const start = freshEmpty();
    const onlyCf = toggleCloud(start, "aws");
    expect(onlyCf.ok).toBe(true);
    if (!onlyCf.ok) return;
    expect(onlyCf.graph.app.clouds).toEqual(["cloudflare"]);
    expect(onlyCf.graph.app.home).toBe("cloudflare");

    // Cannot turn off the last remaining cloud.
    const noneLeft = toggleCloud(onlyCf.graph, "cloudflare");
    expect(noneLeft.ok).toBe(false);
    if (!noneLeft.ok) expect(noneLeft.reason).toContain("At least one cloud must stay on");

    // Turning AWS back on on an empty canvas restores both clouds and default AWS state home.
    const bothAgain = toggleCloud(onlyCf.graph, "aws");
    expect(bothAgain.ok).toBe(true);
    if (bothAgain.ok) {
      expect(bothAgain.graph.app.clouds).toEqual(["aws", "cloudflare"]);
      expect(bothAgain.graph.app.home).toBe("aws");
    }
  });

  test("turning AWS on in a populated Cloudflare stack keeps state in Cloudflare", () => {
    const links: Graph = {
      ...structuredClone(sampleCloudflare),
      app: { ...sampleCloudflare.app, clouds: ["cloudflare"] },
    };
    const res = toggleCloud(links, "aws");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.graph.app.clouds).toEqual(["aws", "cloudflare"]);
      expect(res.graph.app.home).toBe("cloudflare");
    }
  });
});

describe("the header cloud pill and starter form", () => {
  test("shows AWS, Cloudflare, or AWS + Cloudflare to match the clouds in use", () => {
    const orders: Graph = {
      ...structuredClone(sample),
      app: { ...sample.app, clouds: ["aws"] },
    };
    expect(cloudPillOf(orders).text).toBe("AWS");
    expect(renderToStaticMarkup(<CloudPill graph={orders} />)).toContain(">AWS<");

    const links: Graph = {
      ...structuredClone(sampleCloudflare),
      app: { ...sampleCloudflare.app, clouds: ["cloudflare"] },
    };
    expect(cloudPillOf(links).text).toBe("Cloudflare");
    expect(cloudPillOf(links).title).toContain("state in Cloudflare");
    expect(renderToStaticMarkup(<CloudPill graph={links} />)).toContain(">Cloudflare<");

    const both = freshEmpty();
    expect(cloudPillOf(both).text).toBe("AWS + Cloudflare");
    expect(cloudPillOf(both).title).toContain("AWS and Cloudflare");
    expect(renderToStaticMarkup(<CloudPill graph={both} />)).toContain(">AWS + Cloudflare<");
  });

  test("the creation form offers the four starters and no Cloud dropdown", () => {
    const html = renderToStaticMarkup(<StackList onOpen={() => {}} onServerDown={() => {}} />);
    expect(html).not.toContain('aria-label="Cloud"');
    expect(html).not.toContain("State in AWS");
    expect(html).toContain('aria-label="Starter"');
    expect(html).toContain("Orders (AWS)");
    expect(html).toContain("Links (Cloudflare)");
    expect(html).toContain("Hybrid (AWS + Cloudflare)");
    expect(html).toContain(">Empty<");
  });
});
