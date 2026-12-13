import { describe, expect, test } from "bun:test";
import { emptyGraph } from "@ezzo-low/graph";
import { MockLanguageModelV4 } from "ai/test";
import { runAgent } from "../src";

type Step = { tool: string; input: unknown }[] | string;

function scripted(steps: Step[]) {
  let i = 0;
  const prompts: unknown[] = [];
  const finish = (reason: "tool-calls" | "stop") => ({
    type: "finish",
    finishReason: { unified: reason, raw: reason },
    usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } },
  });
  const model = new MockLanguageModelV4({
    doStream: async (options: { prompt: unknown }) => {
      prompts.push(options.prompt);
      const step = steps[i++] ?? "done";
      const chunks: unknown[] = [{ type: "stream-start", warnings: [] }];
      if (typeof step === "string") {
        chunks.push(
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: step },
          { type: "text-end", id: "t" },
          finish("stop"),
        );
      } else {
        for (const [n, call] of step.entries()) {
          chunks.push({
            type: "tool-call",
            toolCallId: `c${i}-${n}`,
            toolName: call.tool,
            input: JSON.stringify(call.input),
          });
        }
        chunks.push(finish("tool-calls"));
      }
      return {
        stream: new ReadableStream({
          start(c) {
            for (const x of chunks) c.enqueue(x);
            c.close();
          },
        }),
      };
    },
  } as never);
  return { model, prompts };
}

describe("canvas FinOps tools", () => {
  test("estimate_stack_cost and compare_stack_variants run deterministically without mutating canvas", async () => {
    const g = emptyGraph("shop", "eu-west-1");
    g.nodes = [
      {
        id: "n1",
        kind: "aws.Vpc",
        name: "Net",
        props: { az: 2, nat: "managed" },
        position: { x: 0, y: 0 },
        managed: true,
      },
    ];
    const { model, prompts } = scripted([
      [{ tool: "estimate_stack_cost", input: { preset: "startup" } }],
      [
        {
          tool: "compare_stack_variants",
          input: {
            preset: "startup",
            variants: [
              {
                label: "EC2 NAT",
                operations: [{ op: "setProp", name: "Net", prop: "nat", value: "ec2" }],
              },
              {
                label: "No NAT",
                operations: [{ op: "setProp", name: "Net", prop: "nat", value: false }],
              },
            ],
          },
        },
      ],
      "Switching Net to EC2 NAT or disabling NAT cuts your idle bill significantly.",
    ]);

    const res = await runAgent({
      model,
      graph: g,
      focus: { kind: "canvas" },
      request: "How much does this cost and how can I make it cheaper?",
    });

    expect(res.canvas).toBeUndefined();
    expect(res.steps).toContain("Estimated stack cost across scales");
    expect(res.steps).toContain("Compared 2 stack variant(s)");
    const secondPrompt = JSON.stringify(prompts[1]);
    expect(secondPrompt).toContain("scaleMatrixUsd");
    const thirdPrompt = JSON.stringify(prompts[2]);
    expect(thirdPrompt).toContain("EC2 NAT");
    expect(thirdPrompt).toContain("No NAT");
  });

  test("propose_canvas_changes attaches costDelta to CanvasProposal", async () => {
    const g = emptyGraph("shop", "eu-west-1");
    g.nodes = [
      {
        id: "n1",
        kind: "aws.Vpc",
        name: "Net",
        props: { az: 2, nat: "managed" },
        position: { x: 0, y: 0 },
        managed: true,
      },
    ];
    const { model } = scripted([
      [
        {
          tool: "propose_canvas_changes",
          input: { operations: [{ op: "setProp", name: "Net", prop: "nat", value: "ec2" }] },
        },
      ],
    ]);

    const res = await runAgent({
      model,
      graph: g,
      focus: { kind: "canvas" },
      request: "Switch NAT to ec2",
    });

    expect(res.canvas).toBeDefined();
    expect(res.canvas?.costDelta).toBeDefined();
    expect(res.canvas?.costDelta?.diffExpected).toBeLessThan(0);
    expect(res.canvas?.costDelta?.idleDiff).toBeLessThan(0);
  });
});
