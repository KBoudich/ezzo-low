import { describe, expect, test } from "bun:test";
import { sample } from "@ezzo-low/graph/sample";
import {
  createFakeEndpointHandler,
  SIMULATED_LABEL,
  SIMULATED_MODEL_ID,
} from "../scripts/fake-endpoint";
import { modelFrom, runAgent } from "../src/agent";

describe("simulated offline AI endpoint (fake-endpoint.ts)", () => {
  const handler = createFakeEndpointHandler();
  const fakeFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    return handler(req);
  }) as typeof fetch;

  test("GET /models returns the simulated model id for key verification", async () => {
    const res = await handler(new Request("http://localhost:5197/models"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ id: string }> };
    expect(body.data.map((m) => m.id)).toContain(SIMULATED_MODEL_ID);
  });

  test("runAgent produces a valid canvas proposal and labels the reply as simulated", async () => {
    const model = modelFrom({
      provider: "custom",
      baseUrl: "http://localhost:5197",
      apiKey: "unused",
      model: SIMULATED_MODEL_ID,
      fetch: fakeFetch,
    });

    const result = await runAgent({
      model,
      graph: sample,
      focus: { kind: "canvas" },
      request: "Add a web frontend and a GET /orders/{id} handler",
    });

    expect(result.text).toContain(SIMULATED_LABEL);
    expect(result.canvas).toBeDefined();
    expect(result.canvas!.summary.length).toBeGreaterThan(0);
    expect(result.canvas!.graph.nodes.some((n) => n.name === "GetOrder")).toBe(true);
    expect(result.canvas!.graph.nodes.some((n) => n.name === "Web")).toBe(true);
    expect(result.canvas!.graph.nodes.some((n) => n.kind === "aws.Auth")).toBe(true);
  });
});
