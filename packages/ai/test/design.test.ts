import { expect, test } from "bun:test";
import { emptyGraph } from "@ezzo-low/graph";
import {
  askToDesign,
  checkDesign,
  collapseSkipped,
  type Design,
  rebaseDesign,
} from "../src/design";
import { applyOps } from "../src/ops";

type Call = { name: string; args: unknown };

/** A scripted model: each answer is the tool calls it makes on its turn. */
function scripted(turns: Call[][]) {
  const seen: { messages: { role: string; content?: string }[] }[] = [];
  let turn = 0;
  const fetch = async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    seen.push({ messages: body.messages });
    const calls = turns[Math.min(turn++, turns.length - 1)] ?? [];
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: null,
              tool_calls: calls.map((c, i) => ({
                id: `c${turn}-${i}`,
                type: "function",
                function: { name: c.name, arguments: JSON.stringify(c.args) },
              })),
            },
          },
        ],
      }),
    );
  };
  return { fetch: fetch as typeof globalThis.fetch, seen };
}

const uber = {
  summary:
    "Container ingest and matching, a stream into a function and a table, a bucket for the lake.",
  variant: "container",
  components: [
    { name: "Edge", kind: "aws.Router", why: "Public entry with a WAF.", props: { waf: true } },
    { name: "AppVpc", kind: "aws.Vpc", why: "Network for the Service." },
    { name: "AppCluster", kind: "aws.Cluster", why: "Where the Service runs." },
    {
      name: "DriverIngest",
      kind: "aws.Service",
      why: "Always-on fleet replacing the EC2 groups.",
      caveat: "Cell sharding is application routing.",
    },
    { name: "LocationStream", kind: "aws.KinesisStream", why: "Ingest buffer." },
    {
      name: "ProcessLocation",
      kind: "aws.Function",
      why: "Consumes the stream.",
      props: { handler: "packages/functions/src/process-location.handler" },
    },
    {
      name: "RideData",
      kind: "aws.Dynamo",
      why: "Driver and ride state by cell.",
      props: {
        fields: { cellId: "string", driverId: "string" },
        primaryIndex: { hashKey: "cellId", rangeKey: "driverId" },
      },
    },
    { name: "DataLake", kind: "aws.Bucket", why: "Location history." },
    {
      name: "LakeDelivery",
      kind: "aws.kinesis.FirehoseDeliveryStream",
      why: "Managed delivery to the lake.",
    },
  ],
  connections: [
    { from: "Edge", to: "DriverIngest", route: "/", why: "The Router fronts the service." },
    { from: "AppCluster", to: "AppVpc", why: "The cluster lives in the network." },
    { from: "DriverIngest", to: "AppCluster", why: "The service runs in the cluster." },
    { from: "LocationStream", to: "ProcessLocation", why: "The function consumes the stream." },
    { from: "ProcessLocation", to: "RideData", why: "Writes state." },
    { from: "LocationStream", to: "LakeDelivery", why: "Feeds Firehose." },
  ],
  dropped: [{ what: "DAX", why: "No equivalent.", loss: "No microsecond reads." }],
  questions: [{ question: "Cache needed?", default: "Drop DAX", options: ["Drop DAX", "Redis"] }],
  tradeoffs: ["Service costs money while idle."],
};

test("searches Pulumi, is told what a dry run refused, repairs, and keeps Pulumi links apart", async () => {
  const bad = {
    ...uber,
    connections: [...uber.connections, { from: "RideData", to: "Nope", why: "x" }],
  };
  const model = scripted([
    [{ name: "search_pulumi", args: { query: "firehose" } }],
    [{ name: "propose_design", args: bad }],
    [{ name: "propose_design", args: uber }],
  ]);
  const result = await askToDesign({
    apiKey: "k",
    model: "m",
    baseUrl: "https://provider.test/v1",
    reading: "boxes and arrows",
    fetch: model.fetch,
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  // The Pulumi search result reached the model before it answered, and the refusal came back as a tool message.
  const second = JSON.stringify(model.seen[1]?.messages);
  expect(second).toContain("FirehoseDeliveryStream");
  expect(JSON.stringify(model.seen[2]?.messages)).toContain("not a component");
  expect(result.remaining).toEqual([]);
  const pulumi = result.design.components.find((c) => c.name === "LakeDelivery");
  expect(pulumi?.pulumi).toBe(true);
  expect(pulumi?.kind).toBe("pulumi:aws.kinesis.FirehoseDeliveryStream");
  // Never applied by an AI call: the stream -> Firehose link is held for approval.
  expect(result.pulumiLinks).toEqual([
    { from: "LocationStream", to: "LakeDelivery", why: "Feeds Firehose." },
  ]);
  expect(result.operations.some((o) => o.op === "addNode" && o.name === "LakeDelivery")).toBe(
    false,
  );
  const applied = applyOps(emptyGraph(), result.operations);
  expect(applied.errors).toEqual([]);
  expect(applied.graph.nodes.map((n) => n.name)).toContain("DriverIngest");
});

test("a design the model cannot fix is returned with what is still refused, not hidden", async () => {
  const stuck = {
    ...uber,
    components: [...uber.components, { name: "Mystery", kind: "aws.Teleporter", why: "x" }],
  };
  const model = scripted([[{ name: "propose_design", args: stuck }]]);
  const result = await askToDesign({ apiKey: "k", model: "m", reading: "r", fetch: model.fetch });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.remaining.join(" ")).toContain("is not a Pulumi class");
});

test("checkDesign and rebaseDesign", () => {
  const design = {
    summary: "s",
    components: [
      { name: "Api", kind: "aws.ApiGatewayV2", why: "", covers: [], props: {}, pulumi: false },
      { name: "Api", kind: "aws.Function", why: "", covers: [], props: {}, pulumi: false },
    ],
    connections: [],
    dropped: [],
    questions: [],
    tradeoffs: [],
    decisions: [],
    cost: "",
    answer: "",
  } as Design;
  expect(checkDesign(design).join(" ")).toContain('two components are named "Api"');
  const rebased = rebaseDesign({ ...design, components: [design.components[0]!] }, ["Api", "Api2"]);
  expect(rebased.components[0]?.name).toBe("Api3");
});

test("a provider failure is reported with the host, not hidden", async () => {
  const result = await askToDesign({
    apiKey: "k",
    model: "m",
    baseUrl: "https://provider.test/v1",
    reading: "r",
    fetch: async () => {
      throw new Error("offline");
    },
  });
  expect(result).toEqual({ ok: false, error: "Could not reach provider.test." });
});

test("a missing Vpc or Cluster is not the model's mistake: the dry run accepts it", () => {
  const bare = {
    summary: "s",
    components: [
      { name: "Fleet", kind: "aws.Service", why: "", covers: [], props: {}, pulumi: false },
    ],
    connections: [],
    dropped: [],
    questions: [],
    tradeoffs: [],
    decisions: [],
    cost: "",
    answer: "",
  } as Design;
  expect(checkDesign(bare)).toEqual([]);
});

test("a Router described with a WAF must set the waf prop", () => {
  const router = (props: Record<string, unknown>) =>
    ({
      summary: "s",
      components: [
        {
          name: "Edge",
          kind: "aws.Router",
          why: "Public entry; the WAF is set on it.",
          covers: [],
          props,
          pulumi: false,
        },
      ],
      connections: [],
      dropped: [],
      questions: [],
      tradeoffs: [],
      decisions: [],
      cost: "",
      answer: "",
    }) as Design;
  expect(checkDesign(router({})).join(" ")).toContain('"waf": true');
  expect(checkDesign(router({ waf: true }))).toEqual([]);
});

test("a challenge revises the design: the model sees the previous design and the question, answers, and keeps decisions", async () => {
  const revised = {
    ...uber,
    answer: "Moved ingest to a function: no always-on Service is needed at this scale.",
    components: uber.components.filter(
      (c) => c.kind !== "aws.Service" && c.kind !== "aws.Cluster" && c.kind !== "aws.Vpc",
    ),
    connections: uber.connections.filter(
      (e) => e.from !== "AppCluster" && e.from !== "DriverIngest",
    ),
    decisions: ["Ingest: aws.Function, pay per use"],
    cost: "Nothing here bills while idle.",
  };
  const model = scripted([[{ name: "propose_design", args: revised }]]);
  const first = await askToDesign({
    apiKey: "k",
    model: "m",
    reading: "r",
    fetch: scripted([[{ name: "propose_design", args: uber }]]).fetch,
  });
  if (!first.ok) throw new Error("first design failed");
  const result = await askToDesign({
    apiKey: "k",
    model: "m",
    reading: "r",
    previous: first.design,
    challenge: "Make it cheaper: do we really need an always-on service?",
    history: [
      { role: "user", text: "Why a Service?" },
      { role: "architect", text: "Steady ingest." },
    ],
    fetch: model.fetch,
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const sent = JSON.stringify(model.seen[0]?.messages);
  expect(sent).toContain("My current design");
  expect(sent).toContain("DriverIngest");
  expect(sent).toContain("Make it cheaper");
  expect(sent).toContain("Why a Service?");
  expect(sent).toContain("Never just agree");
  expect(result.design.answer).toContain("Moved ingest");
  expect(result.design.components.some((c) => c.kind === "aws.Service")).toBe(false);
  expect(result.design.decisions).toEqual(["Ingest: aws.Function, pay per use"]);
});

test("expert guards: Cognito needs a stated reason, an unused Vpc is refused", () => {
  const base = (components: Design["components"], decisions: string[] = []): Design => ({
    summary: "s",
    components,
    connections: [],
    dropped: [],
    questions: [],
    tradeoffs: [],
    decisions,
    cost: "",
    answer: "",
  });
  const c = (name: string, kind: string, props: Record<string, unknown> = {}) => ({
    name,
    kind,
    why: "",
    covers: [],
    props,
    pulumi: false,
  });
  expect(checkDesign(base([c("Users", "aws.CognitoUserPool")])).join(" ")).toContain("aws.Auth");
  expect(
    checkDesign(
      base(
        [c("Users", "aws.CognitoUserPool")],
        ["Auth: Cognito, because federation with the corporate IdP is required"],
      ),
    ),
  ).toEqual([]);
  expect(checkDesign(base([c("Net", "aws.Vpc")])).join(" ")).toContain("not needed by anything");
  expect(checkDesign(base([c("Net", "aws.Vpc"), c("Db", "aws.Postgres")])).join(" ")).not.toContain(
    "not needed",
  );
});

test("a Router must route somewhere and aws.Auth needs an issuer; a Router route is a path", () => {
  const c = (name: string, kind: string, props: Record<string, unknown> = {}) => ({
    name,
    kind,
    why: "",
    covers: [],
    props,
    pulumi: false,
  });
  const base = (
    components: Design["components"],
    connections: Design["connections"] = [],
  ): Design => ({
    summary: "s",
    components,
    connections,
    dropped: [],
    questions: [],
    tradeoffs: [],
    decisions: [],
    cost: "",
    answer: "",
  });
  const parts = [c("Edge", "aws.Router", { waf: true }), c("Api", "aws.ApiGatewayV2")];
  expect(checkDesign(base(parts)).join(" ")).toContain("routes to nothing");
  expect(checkDesign(base(parts, [{ from: "Edge", to: "Api", route: "/api/*", why: "" }]))).toEqual(
    [],
  );
  // A verb route is an API's form, not a Router's.
  expect(
    checkDesign(base(parts, [{ from: "Edge", to: "Api", route: "GET /x", why: "" }])).join(" "),
  ).toContain("needs a path");
  expect(checkDesign(base([c("Login", "aws.Auth")])).join(" ")).toContain('"issuer"');
  expect(
    checkDesign(base([c("Login", "aws.Auth", { issuer: "packages/functions/src/auth.handler" })])),
  ).toEqual([]);
});

/** The same scripted model, but the provider also reports token usage on each answer. */
const reportingUsage = (fetch: typeof globalThis.fetch): typeof globalThis.fetch =>
  (async (url: unknown, init?: RequestInit) => {
    const res = await fetch(url as never, init);
    const body = (await res.json()) as object;
    return new Response(
      JSON.stringify({ ...body, usage: { prompt_tokens: 1000, completion_tokens: 50 } }),
    );
  }) as typeof globalThis.fetch;

test("the result records what the model did: calls, tools used, repairs and tokens", async () => {
  const stuck = {
    ...uber,
    components: [...uber.components, { name: "Mystery", kind: "aws.Teleporter", why: "x" }],
  };
  const model = scripted([
    [{ name: "describe_kind", args: { kind: "aws.Router" } }],
    [{ name: "propose_design", args: stuck }],
    [{ name: "propose_design", args: uber }],
  ]);
  const result = await askToDesign({
    apiKey: "k",
    model: "m",
    reading: "r",
    fetch: reportingUsage(model.fetch),
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.telemetry).toEqual({
    calls: 3,
    repairs: 1,
    tools: { describe_kind: 1, propose_design: 2 },
    tokens: { input: 3000, output: 150 },
    ended: "clean",
  });
});

test("a model that never looks anything up is visible as such, and no tokens are invented", async () => {
  const model = scripted([[{ name: "propose_design", args: uber }]]);
  const result = await askToDesign({ apiKey: "k", model: "m", reading: "r", fetch: model.fetch });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.telemetry?.tools).toEqual({ propose_design: 1 });
  expect(result.telemetry?.calls).toBe(1);
  expect(result.telemetry?.tokens).toBeUndefined();
  expect(result.telemetry?.ended).toBe("clean");
});

test("a provider that fails after a design was proposed ends the run as a provider error, with the design kept", async () => {
  const stuck = {
    ...uber,
    components: [...uber.components, { name: "Mystery", kind: "aws.Teleporter", why: "x" }],
  };
  const model = scripted([[{ name: "propose_design", args: stuck }]]);
  let n = 0;
  const failing = (async (url: unknown, init?: RequestInit) =>
    ++n === 1
      ? model.fetch(url as never, init)
      : new Response("{}", { status: 402 })) as typeof globalThis.fetch;
  const result = await askToDesign({ apiKey: "k", model: "m", reading: "r", fetch: failing });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.telemetry?.ended).toBe("provider-error");
  expect(result.remaining.length).toBeGreaterThan(0);
});

test("connections to a component that could not be added are one problem, not several", () => {
  const errors = [
    '#5 addNode: "Reader" (aws.Function): vpc must be set with "connect", not as a prop.',
    '#17 connect: no component named "Reader"',
    '#21 connect: no component named "Reader"',
    '#9 connect: no component named "Other"',
  ];
  const out = collapseSkipped(errors);
  expect(out).toHaveLength(3);
  expect(out.join("\n")).toContain('2 connections to "Reader" were skipped');
  expect(out.join("\n")).toContain('1 connection to "Other" was skipped'.replace("was", "were"));
});

test("`instead` on a dropped item survives from the model's answer to the result", async () => {
  const withInstead = {
    ...uber,
    dropped: [{ what: "Redis cache", why: "Always on.", instead: "the table" }],
  };
  const model = scripted([[{ name: "propose_design", args: withInstead }]]);
  const result = await askToDesign({ apiKey: "k", model: "m", reading: "r", fetch: model.fetch });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.design.dropped[0]?.instead).toBe("the table");
});

test("what the provider says each call cost is added up, and asked for only from OpenRouter", async () => {
  const bodies: Record<string, unknown>[] = [];
  const base = scripted([[{ name: "propose_design", args: uber }]]);
  const costing = (async (url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const res = await base.fetch(url as never, init);
    const body = (await res.json()) as object;
    return new Response(
      JSON.stringify({ ...body, usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0123 } }),
    );
  }) as typeof globalThis.fetch;
  const open = await askToDesign({ apiKey: "k", model: "m", reading: "r", fetch: costing });
  expect(open.ok && open.telemetry?.cost).toBeCloseTo(0.0123, 6);
  expect(bodies[0]?.usage).toEqual({ include: true });
  // Another endpoint is not sent a field it may reject.
  const other = await askToDesign({
    apiKey: "k",
    model: "m",
    reading: "r",
    baseUrl: "https://example.test/v1",
    fetch: costing,
  });
  expect(other.ok).toBe(true);
  expect(bodies[1]?.usage).toBeUndefined();
});

test("askToDesign reports live tool progress events and honours an abort signal", async () => {
  const events: { type: string; label: string; ok?: boolean }[] = [];
  const model = scripted([
    [{ name: "estimate_cost", args: { kinds: ["aws.KinesisStream", "aws.Dynamo"] } }],
    [{ name: "propose_design", args: uber }],
  ]);
  const res = await askToDesign({
    apiKey: "k",
    model: "m",
    reading: "r",
    fetch: model.fetch,
    onEvent: (e) => events.push(e),
  });
  expect(res.ok).toBe(true);
  expect(events.map((e) => [e.type, e.label])).toEqual([
    ["tool", "Checking idle cost"],
    ["tool-done", "Checking idle cost"],
    ["tool", "Checking proposed design"],
    ["tool-done", "Checking proposed design"],
  ]);

  const ac = new AbortController();
  ac.abort();
  const aborted = await askToDesign({
    apiKey: "k",
    model: "m",
    reading: "r",
    signal: ac.signal,
    fetch: ((_u: unknown, init?: RequestInit) => {
      if (init?.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        return Promise.reject(err);
      }
      return model.fetch(_u as never, init);
    }) as typeof globalThis.fetch,
  });
  expect(aborted.ok).toBe(false);
  if (!aborted.ok) expect(aborted.error).toBe("Stopped.");
});
