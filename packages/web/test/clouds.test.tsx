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
  stepCloudToggle,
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

  test("toggles clouds on an empty canvas, flags home moves, and keeps current home on turn-on", () => {
    const start = freshEmpty();
    const onlyCf = toggleCloud(start, "aws");
    expect(onlyCf.ok).toBe(true);
    if (!onlyCf.ok) return;
    expect(onlyCf.graph.app.clouds).toEqual(["cloudflare"]);
    expect(onlyCf.graph.app.home).toBe("cloudflare");
    expect(onlyCf.movesHome).toMatchObject({
      cloud: "aws",
      from: "aws",
      to: "cloudflare",
    });
    expect(onlyCf.movesHome?.message).toBe(
      "Turning off AWS moves SST's state to Cloudflare. If this stack was ever deployed, its existing resources become orphaned. Move state anyway?",
    );

    // Cannot turn off the last remaining cloud.
    const noneLeft = toggleCloud(onlyCf.graph, "cloudflare");
    expect(noneLeft.ok).toBe(false);
    if (!noneLeft.ok) expect(noneLeft.reason).toContain("At least one cloud must stay on");

    // Turning AWS back on on an empty canvas keeps state in Cloudflare (never silently resets to AWS).
    const bothAgain = toggleCloud(onlyCf.graph, "aws");
    expect(bothAgain.ok).toBe(true);
    if (bothAgain.ok) {
      expect(bothAgain.graph.app.clouds).toEqual(["aws", "cloudflare"]);
      expect(bothAgain.graph.app.home).toBe("cloudflare");
      expect(bothAgain.movesHome).toBeUndefined();
    }
  });

  test("moving home requires inline confirmation; cancel changes nothing, confirm moves home, non-home toggles are instant", () => {
    const start = freshEmpty();

    // Non-home toggle: turning Cloudflare off while home is AWS applies immediately.
    const cfOff = stepCloudToggle(
      { graph: start, pending: null },
      { type: "toggle", cloud: "cloudflare" },
    );
    expect(cfOff.state.pending).toBeNull();
    expect(cfOff.committed?.app.clouds).toEqual(["aws"]);
    expect(cfOff.committed?.app.home).toBe("aws");

    // Non-home toggle: turning Cloudflare back on applies immediately.
    const cfOn = stepCloudToggle(cfOff.state, { type: "toggle", cloud: "cloudflare" });
    expect(cfOn.state.pending).toBeNull();
    expect(cfOn.committed?.app.clouds).toEqual(["aws", "cloudflare"]);
    expect(cfOn.committed?.app.home).toBe("aws");

    // Home-changing toggle: turning AWS off pauses in pending and does not commit yet.
    const askMove = stepCloudToggle(cfOn.state, { type: "toggle", cloud: "aws" });
    expect(askMove.committed).toBeUndefined();
    expect(askMove.state.graph.app.home).toBe("aws");
    expect(askMove.state.graph.app.clouds).toEqual(["aws", "cloudflare"]);
    expect(askMove.state.pending?.to).toBe("cloudflare");
    expect(askMove.state.pending?.message).toContain(
      "Turning off AWS moves SST's state to Cloudflare.",
    );

    // Inline confirmation renders inside the Clouds panel without window.confirm.
    const dialogHtml = renderToStaticMarkup(
      <CloudsControl
        graph={askMove.state.graph}
        initialPending={askMove.state.pending}
        onChange={() => {}}
      />,
    );
    expect(dialogHtml).toContain('role="alertdialog"');
    expect(dialogHtml).toContain("Move state anyway?");
    expect(dialogHtml).toContain(">Move state<");
    expect(dialogHtml).toContain(">Cancel<");

    // Cancel keeps everything as it was.
    const cancelled = stepCloudToggle(askMove.state, { type: "cancel" });
    expect(cancelled.committed).toBeUndefined();
    expect(cancelled.state.pending).toBeNull();
    expect(cancelled.state.graph.app.home).toBe("aws");
    expect(cancelled.state.graph.app.clouds).toEqual(["aws", "cloudflare"]);

    // Confirm applies the move to Cloudflare.
    const askAgain = stepCloudToggle(cancelled.state, { type: "toggle", cloud: "aws" });
    const confirmed = stepCloudToggle(askAgain.state, { type: "confirm" });
    expect(confirmed.state.pending).toBeNull();
    expect(confirmed.committed?.app.home).toBe("cloudflare");
    expect(confirmed.committed?.app.clouds).toEqual(["cloudflare"]);

    // Turning AWS back on after moving home to Cloudflare is instant and keeps home in Cloudflare.
    const awsBackOn = stepCloudToggle(confirmed.state, { type: "toggle", cloud: "aws" });
    expect(awsBackOn.state.pending).toBeNull();
    expect(awsBackOn.committed?.app.clouds).toEqual(["aws", "cloudflare"]);
    expect(awsBackOn.committed?.app.home).toBe("cloudflare");

    // Turning Cloudflare off when home is Cloudflare asks before moving state back to AWS.
    const moveBack = stepCloudToggle(awsBackOn.state, { type: "toggle", cloud: "cloudflare" });
    expect(moveBack.committed).toBeUndefined();
    expect(moveBack.state.pending?.message).toBe(
      "Turning off Cloudflare moves SST's state to AWS. If this stack was ever deployed, its existing resources become orphaned. Move state anyway?",
    );
    const movedBack = stepCloudToggle(moveBack.state, { type: "confirm" });
    expect(movedBack.committed?.app.home).toBe("aws");
    expect(movedBack.committed?.app.clouds).toEqual(["aws"]);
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

    const hybrid: Graph = structuredClone(sampleHybrid);
    expect(cloudPillOf(hybrid).text).toBe("AWS + Cloudflare");
    expect(cloudPillOf(hybrid).title).toContain("AWS and Cloudflare");
    expect(renderToStaticMarkup(<CloudPill graph={hybrid} />)).toContain(">AWS + Cloudflare<");

    // An empty stack with both clouds enabled only uses its home cloud until components are added.
    const empty = freshEmpty();
    expect(cloudPillOf(empty).text).toBe("AWS");
    expect(renderToStaticMarkup(<CloudPill graph={empty} />)).toContain(">AWS<");
  });

  test("the creation form offers the four starters, 16 reference architecture templates, and no Cloud dropdown", () => {
    const html = renderToStaticMarkup(<StackList onOpen={() => {}} onServerDown={() => {}} />);
    expect(html).not.toContain('aria-label="Cloud"');
    expect(html).not.toContain("State in AWS");
    expect(html).toContain('aria-label="Starter"');
    expect(html).toContain("Orders (AWS)");
    expect(html).toContain("Links (Cloudflare)");
    expect(html).toContain("Hybrid (AWS + Cloudflare)");
    expect(html).toContain(">Empty<");
    expect(html).toContain("YouTube / Netflix (AWS)");
    expect(html).toContain("WhatsApp / Telegram (Hybrid)");
    expect(html).toContain("Shopify SaaS (Hybrid)");
    expect(html).toContain("URL Shortener (Hybrid)");
  });
});
