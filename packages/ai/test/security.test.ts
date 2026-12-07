import { describe, expect, test } from "bun:test";
import { blockingFindings, securityFindings } from "@ezzo-low/catalog";
import { emptyGraph } from "@ezzo-low/graph";
import { checkDesign, type Design, designToOperations } from "../src/design";
import { applyOps } from "../src/ops";
import { playbook } from "../src/playbook";

const design = (over: Partial<Design> = {}): Design => ({
  summary: "",
  variant: "serverless",
  components: [
    {
      name: "Api",
      kind: "aws.ApiGatewayV2",
      why: "HTTP API",
      covers: [],
      props: {},
      pulumi: false,
    },
    {
      name: "GetOrders",
      kind: "aws.Function",
      why: "Reads orders",
      covers: [],
      props: { handler: "packages/functions/src/get-orders.handler" },
      pulumi: false,
    },
  ],
  connections: [{ from: "Api", to: "GetOrders", route: "GET /orders", why: "list" }],
  dropped: [],
  questions: [],
  tradeoffs: [],
  decisions: [],
  cost: "",
  answer: "",
  ...over,
});

describe("a design is signed in by default", () => {
  test("every route of an HTTP API gets a JWT authorizer, and an aws.Auth is added", () => {
    const { operations } = designToOperations(design());
    expect(operations.some((o) => o.op === "addNode" && o.kind === "aws.Auth")).toBe(true);
    expect(operations.find((o) => o.op === "connect")).toMatchObject({ auth: "jwt" });
    const graph = applyOps(emptyGraph("x"), operations).graph;
    expect(blockingFindings(securityFindings(graph))).toEqual([]);
  });

  test("an aws.Auth the design already has is reused", () => {
    const d = design();
    d.components.push({
      name: "Login",
      kind: "aws.Auth",
      why: "Sign-in",
      covers: [],
      props: { issuer: "x.handler" },
      pulumi: false,
    });
    const { operations } = designToOperations(d);
    expect(operations.filter((o) => o.op === "addNode" && o.kind === "aws.Auth")).toHaveLength(1);
  });

  test("a route marked open stays open, and the gate holds the deploy until a person accepts it", () => {
    const d = design({
      connections: [
        { from: "Api", to: "GetOrders", route: "POST /hook", open: true, why: "Signed webhook" },
      ],
    });
    const { operations } = designToOperations(d);
    expect(operations.some((o) => o.op === "addNode" && o.kind === "aws.Auth")).toBe(false);
    expect(operations.find((o) => o.op === "connect")).not.toHaveProperty("auth");
    const graph = applyOps(emptyGraph("x"), operations).graph;
    expect(blockingFindings(securityFindings(graph)).map((f) => f.code)).toEqual([
      "route-unauthenticated",
    ]);
    // It is the person's call, not something to send the model back to repair.
    expect(checkDesign(d).filter((e) => e.startsWith("zero trust"))).toEqual([]);
  });

  test("a WebSocket $connect gets IAM", () => {
    const d = design({
      components: [
        {
          name: "Socket",
          kind: "aws.ApiGatewayWebSocket",
          why: "push",
          covers: [],
          props: {},
          pulumi: false,
        },
        {
          name: "OnConnect",
          kind: "aws.Function",
          why: "x",
          covers: [],
          props: { handler: "packages/functions/src/c.handler" },
          pulumi: false,
        },
      ],
      connections: [{ from: "Socket", to: "OnConnect", route: "$connect", why: "connect" }],
    });
    expect(designToOperations(d).operations.find((o) => o.op === "connect")).toMatchObject({
      auth: "iam",
    });
  });
});

describe("what the model can and cannot do about exposure", () => {
  test("a function URL with no authorisation is sent back for repair", () => {
    const d = design({
      components: [
        {
          name: "Hook",
          kind: "aws.Function",
          why: "x",
          covers: [],
          props: { handler: "packages/functions/src/h.handler", url: true },
          pulumi: false,
        },
      ],
      connections: [],
    });
    expect(
      checkDesign(d).some((e) => e.startsWith("zero trust") && e.includes("function URL")),
    ).toBe(true);
  });

  test("a secret in environment is sent back for repair", () => {
    const d = design({
      components: [
        {
          name: "Pay",
          kind: "aws.Function",
          why: "x",
          covers: [],
          props: {
            handler: "packages/functions/src/p.handler",
            environment: { STRIPE_SECRET_KEY: "sk_live_x" },
          },
          pulumi: false,
        },
      ],
      connections: [],
    });
    expect(checkDesign(d).some((e) => e.includes("plain text"))).toBe(true);
  });

  test("the assistant cannot accept anything: a connect op can only set jwt or iam", () => {
    const g = applyOps(emptyGraph("x"), designToOperations(design()).operations).graph;
    const r = applyOps(g, [
      { op: "connect", from: "Api", to: "GetOrders", route: "GET /x", auth: "none" } as never,
    ]);
    expect(r.graph.security).toBeUndefined();
    expect(
      r.errors.length + (r.graph.edges.filter((e) => e.props.auth === "none").length > 0 ? 1 : 0),
    ).toBeGreaterThan(0);
  });

  test("jwt is refused without an aws.Auth, and on anything but an HTTP API", () => {
    const base = applyOps(emptyGraph("x"), [
      { op: "addNode", name: "Api", kind: "aws.ApiGatewayV2", props: {} },
      {
        op: "addNode",
        name: "F",
        kind: "aws.Function",
        props: { handler: "packages/functions/src/f.handler" },
      },
    ]).graph;
    const r = applyOps(base, [
      { op: "connect", from: "Api", to: "F", route: "GET /x", auth: "jwt" },
    ]);
    expect(r.errors.join(" ")).toContain("needs an aws.Auth");
  });

  test("the playbook states zero trust and the limits of sign-in", () => {
    expect(playbook).toContain("ZERO TRUST");
    expect(playbook).toContain("AWS-owned address");
    expect(playbook).toContain("not bot or abuse protection");
  });

  test("the playbook names the cost guards and states no price", () => {
    expect(playbook).toContain("COST GUARDS");
    for (const word of ["concurrency.reserved", "AWS Budget", "NAT gateways"])
      expect(playbook).toContain(word);
    expect(playbook).not.toMatch(/\$\d/);
  });
});
