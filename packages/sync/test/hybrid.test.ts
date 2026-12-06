import { describe, expect, test } from "bun:test";
import type { Graph } from "@ezzo-low/graph";
import { emitConfig, emitFile, parse, providersOf } from "../src";

const n = (id: string, kind: string, name: string, props: Record<string, unknown> = {}) => ({
  id,
  kind,
  name,
  props,
  position: { x: 0, y: 0 },
  managed: true,
});

/** SST keeps a stack's state in one cloud (`home`) and lets its components live in several. */
describe("a stack can mix AWS and Cloudflare", () => {
  for (const home of ["aws", "cloudflare"] as const) {
    const g: Graph = {
      version: 1,
      app: { name: "hybrid", region: "eu-west-1", home },
      nodes: [
        n("n1", "aws.Function", "Api", { handler: "packages/functions/src/a.handler" }),
        n("n2", "cloudflare.Worker", "Edge", { handler: "src/e.ts" }),
        n("n3", "aws.Bucket", "Files"),
        n("n4", "cloudflare.D1", "Db"),
      ],
      edges: [],
    };

    test(`state in ${home}: both providers are configured, and the code reads back unchanged`, () => {
      expect(providersOf(g)).toEqual(["aws", "cloudflare"]);
      const config = emitConfig(g);
      expect(config).toContain(`home: "${home}"`);
      expect(config).toContain("aws: { region");
      expect(config).toContain("cloudflare: {}");
      expect(parse(emitFile(g), g).graph.nodes.map((x) => x.kind)).toEqual(
        g.nodes.map((x) => x.kind),
      );
    });
  }

  test("a stack with state in Cloudflare and only AWS components still configures both", () => {
    const g: Graph = {
      version: 1,
      app: { name: "h", region: "eu-west-1", home: "cloudflare" },
      nodes: [n("n1", "aws.Bucket", "Files")],
      edges: [],
    };
    expect(providersOf(g)).toEqual(["aws", "cloudflare"]);
  });

  test("each cloud combination (AWS only, Cloudflare only, both) configures only its own providers and valid home", () => {
    const awsOnly: Graph = {
      version: 1,
      app: { name: "orders", region: "eu-west-1", home: "aws", clouds: ["aws"] },
      nodes: [],
      edges: [],
    };
    expect(providersOf(awsOnly)).toEqual(["aws"]);
    const awsConfig = emitConfig(awsOnly);
    expect(awsConfig).toContain('home: "aws"');
    expect(awsConfig).toContain('providers: { aws: { region: "eu-west-1" } }');
    expect(awsConfig).not.toContain("cloudflare");

    const cfOnly: Graph = {
      version: 1,
      app: { name: "links", region: "eu-west-1", home: "cloudflare", clouds: ["cloudflare"] },
      nodes: [],
      edges: [],
    };
    expect(providersOf(cfOnly)).toEqual(["cloudflare"]);
    const cfConfig = emitConfig(cfOnly);
    expect(cfConfig).toContain('home: "cloudflare"');
    expect(cfConfig).toContain("providers: { cloudflare: {} }");
    expect(cfConfig).not.toContain("aws:");

    const both: Graph = {
      version: 1,
      app: { name: "h", region: "eu-west-1", home: "aws", clouds: ["aws", "cloudflare"] },
      nodes: [],
      edges: [],
    };
    expect(providersOf(both)).toEqual(["aws", "cloudflare"]);
    const bothConfig = emitConfig(both);
    expect(bothConfig).toContain('home: "aws"');
    expect(bothConfig).not.toContain('home: "hybrid"');
    expect(bothConfig).toContain('providers: { aws: { region: "eu-west-1" }, cloudflare: {} }');
  });

  test("a legacy stack with no clouds field configures only its home and components", () => {
    const g: Graph = {
      version: 1,
      app: { name: "h", region: "eu-west-1", home: "aws" },
      nodes: [],
      edges: [],
    };
    expect(providersOf(g)).toEqual(["aws"]);
  });
});
