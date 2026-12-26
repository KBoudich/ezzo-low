import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  blockingFindings,
  components,
  connectionRule,
  missingPrerequisites,
  securityFindings,
} from "@ezzo-low/catalog";
import { Graph } from "@ezzo-low/graph";
import {
  ARCHITECTURE_TEMPLATES,
  createStarterGraph,
  isStarterId,
  REFERENCE_TEMPLATES,
  STARTER_IDS,
  STARTER_TEMPLATES,
} from "@ezzo-low/graph/templates";
import { emitConfig, emitFile, parse } from "../src";

const repoRoot = join(import.meta.dir, "../../..");

describe("architecture templates catalog", () => {
  test("exposes 4 quick starters and 16 reference architectures (8 AWS + 8 Hybrid)", () => {
    expect(STARTER_TEMPLATES).toHaveLength(4);
    expect(REFERENCE_TEMPLATES).toHaveLength(16);
    expect(ARCHITECTURE_TEMPLATES).toHaveLength(20);
    expect(new Set(STARTER_IDS).size).toBe(20);

    const awsRef = REFERENCE_TEMPLATES.filter((t) => t.variant === "aws");
    const hybridRef = REFERENCE_TEMPLATES.filter((t) => t.variant === "hybrid");
    expect(awsRef).toHaveLength(8);
    expect(hybridRef).toHaveLength(8);

    for (const tpl of REFERENCE_TEMPLATES) {
      expect(isStarterId(tpl.id)).toBe(true);
      expect(tpl.diagramRef).toBeDefined();
      expect(existsSync(join(repoRoot, tpl.diagramRef!))).toBe(true);
    }
    expect(isStarterId("sample")).toBe(true);
    expect(isStarterId("not-a-template")).toBe(false);
  });

  for (const tpl of ARCHITECTURE_TEMPLATES) {
    test(`${tpl.id}: valid schema, catalog rules, prerequisites, security posture, and lossless SST round-trip`, () => {
      const graph = createStarterGraph(tpl.id, `stack-${tpl.id}`);
      const parsedGraph = Graph.parse(graph);
      expect(parsedGraph.app.name).toBe(`stack-${tpl.id}`);

      const nodesById = new Map(parsedGraph.nodes.map((n) => [n.id, n]));
      for (const node of parsedGraph.nodes) {
        expect(components.has(node.kind)).toBe(true);
      }

      for (const edge of parsedGraph.edges) {
        const from = nodesById.get(edge.from);
        const to = nodesById.get(edge.to);
        expect(from).toBeDefined();
        expect(to).toBeDefined();
        const rule = connectionRule(from!, to!);
        expect(rule).toBeDefined();
      }

      expect(missingPrerequisites(parsedGraph)).toEqual([]);

      if (tpl.category !== "starter") {
        expect(parsedGraph.nodes.length).toBeGreaterThanOrEqual(7);
        const findings = securityFindings(parsedGraph);
        expect(blockingFindings(findings)).toEqual([]);

        // Every configured security waiver must actively match a real finding (no stale waivers).
        for (const waiver of parsedGraph.security?.waivers ?? []) {
          expect(
            findings.some(
              (f) =>
                f.target === waiver.target &&
                f.code === waiver.code &&
                f.about === waiver.about &&
                f.waived,
            ),
          ).toBe(true);
        }

        // Every visual group must enclose all of its member nodes, and Hybrid CF vs AWS zones must not overlap.
        const shapes = parsedGraph.diagram?.shapes ?? [];
        const members = parsedGraph.diagram?.members ?? {};
        for (const shape of shapes) {
          if (shape.type !== "group") continue;
          const groupNodes = parsedGraph.nodes.filter((n) => members[n.id] === shape.id);
          for (const n of groupNodes) {
            expect(n.position.x).toBeGreaterThan(shape.position.x);
            expect(n.position.y).toBeGreaterThan(shape.position.y);
            expect(n.position.x + 180).toBeLessThan(shape.position.x + shape.size.width);
            expect(n.position.y + 88).toBeLessThan(shape.position.y + shape.size.height);
          }
        }
        const cfGroup = shapes.find((s) => s.id === "g_cf");
        const awsGroup = shapes.find((s) => s.id === "g_aws");
        if (cfGroup && awsGroup) {
          expect(cfGroup.position.x + cfGroup.size.width).toBeLessThan(awsGroup.position.x);
        }
      }

      const code = emitFile(parsedGraph);
      const config = emitConfig(parsedGraph);
      expect(config).toContain(`name: "stack-${tpl.id}"`);

      // Inlined Cloudflare Workers (Queue consumers / Cron targets) are not top-level exports in infra/app.ts
      // and must never be referenced as app.<varName> in sst.config.ts outputs.
      for (const match of config.matchAll(/\bapp\.([A-Za-z0-9_$]+)\b/g)) {
        const exportedVar = match[1]!;
        expect(code).toContain(`export const ${exportedVar} =`);
      }

      const roundTrip = parse(code, parsedGraph);
      expect(roundTrip.graph.nodes).toHaveLength(parsedGraph.nodes.length);
      expect(roundTrip.graph.edges).toHaveLength(parsedGraph.edges.length);
      expect(emitFile(roundTrip.graph)).toBe(code);
    });
  }
});
