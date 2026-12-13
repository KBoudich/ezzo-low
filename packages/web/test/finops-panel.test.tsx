import { describe, expect, test } from "bun:test";
import { defaultRateBundle } from "@ezzo-low/finops";
import { emptyGraph } from "@ezzo-low/graph";
import { renderToStaticMarkup } from "react-dom/server";
import { FinOpsPanel } from "../src/FinOpsPanel";

describe("FinOpsPanel", () => {
  test("renders scale tiers, total estimate, component breakdown, and recommendations", () => {
    const g = emptyGraph("demo", "eu-west-1");
    g.nodes = [
      {
        id: "n1",
        kind: "aws.Vpc",
        name: "MainVpc",
        props: { az: 2, nat: "managed" },
        position: { x: 0, y: 0 },
        managed: true,
      },
      {
        id: "n2",
        kind: "aws.Function",
        name: "ApiFn",
        props: { handler: "src/api.handler" },
        position: { x: 260, y: 0 },
        managed: true,
      },
    ];
    const html = renderToStaticMarkup(
      <FinOpsPanel
        graph={g}
        rates={defaultRateBundle("eu-west-1")}
        onUpdateFinOps={() => {}}
        onProposeGraph={() => {}}
        onAskAssistant={() => {}}
        onSelectNode={() => {}}
      />,
    );
    expect(html).toContain("Idle");
    expect(html).toContain("Startup");
    expect(html).toContain("100x");
    expect(html).toContain("MainVpc");
    expect(html).toContain("ApiFn");
    expect(html).toContain("2/2 priced");
    expect(html).toContain("Use EC2 NAT");
  });
});
