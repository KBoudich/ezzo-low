import { expect, test } from "bun:test";
import { type Edge, type Graph, makeEdge, type Node } from "@ezzo-low/graph";
import { blockingFindings, fingerprint, securityFindings } from "../src";

const node = (id: string, kind: string, props: Record<string, unknown> = {}, name = id): Node => ({
  id,
  kind,
  name,
  props,
  position: { x: 0, y: 0 },
  managed: true,
});
const edge = (kind: Edge["kind"], from: string, to: string, props: Record<string, unknown> = {}) =>
  makeEdge({ kind, from, to, props });
const graph = (nodes: Node[], edges: Edge[] = [], extra: Partial<Graph> = {}) => ({
  nodes,
  edges,
  ...extra,
});
const codes = (g: ReturnType<typeof graph>) => securityFindings(g).map((f) => f.code);

test("a function URL with no authorisation is blocked, an IAM one is not", () => {
  expect(codes(graph([node("f", "aws.Function", { url: true })]))).toEqual(["function-url-open"]);
  expect(codes(graph([node("f", "aws.Function", { url: { cors: true } })]))).toEqual([
    "function-url-open",
  ]);
  expect(codes(graph([node("f", "aws.Function", { url: { authorization: "none" } })]))).toEqual([
    "function-url-open",
  ]);
  expect(codes(graph([node("f", "aws.Function", { url: { authorization: "iam" } })]))).toEqual([]);
  expect(codes(graph([node("f", "aws.Function", {})]))).toEqual([]);
});

test("an API route without an authorizer is blocked per route, on an AWS domain too", () => {
  const nodes = [node("a", "aws.ApiGatewayV2"), node("f", "aws.Function"), node("au", "aws.Auth")];
  const open = edge("route", "a", "f", { route: "GET /orders" });
  const authed = edge("route", "a", "f", { route: "POST /orders", auth: "jwt" });
  const found = securityFindings(graph(nodes, [open, authed]));
  expect(found.map((f) => [f.code, f.target])).toEqual([["route-unauthenticated", open.id]]);
  expect(found[0]?.message).toContain("even on an AWS domain");
});

test("a WebSocket only needs $connect authorised", () => {
  const nodes = [node("w", "aws.ApiGatewayWebSocket"), node("f", "aws.Function")];
  const connect = edge("route", "w", "f", { route: "$connect", auth: "iam" });
  const message = edge("route", "w", "f", { route: "sendMessage" });
  expect(codes(graph(nodes, [connect, message]))).toEqual([]);
  expect(codes(graph(nodes, [message]))).toEqual(["route-unauthenticated"]);
});

test("frontends and private resources are not findings", () => {
  expect(
    codes(
      graph([
        node("s", "aws.StaticSite"),
        node("d", "aws.Dynamo"),
        node("q", "aws.Queue"),
        node("b", "aws.Bucket"),
      ]),
    ),
  ).toEqual([]);
});

test("a public bucket, a load-balanced service and a Worker URL are blocked", () => {
  expect(codes(graph([node("b", "aws.Bucket", { access: "public" })]))).toEqual(["bucket-public"]);
  const svc = node("s", "aws.Service");
  expect(
    codes(
      graph(
        [svc, node("l", "aws.Alb")],
        [edge("ref", "s", "l", { prop: "loadBalancer.instance" })],
      ),
    ),
  ).toEqual(["service-public"]);
  expect(codes(graph([node("w", "cloudflare.Worker")], [edge("url", "x", "w")]))).toEqual([
    "worker-url-public",
  ]);
});

test("a Router that serves a bucket is flagged on the route", () => {
  const e = edge("route", "r", "b", { route: "/files" });
  expect(codes(graph([node("r", "aws.Router"), node("b", "aws.Bucket")], [e]))).toEqual([
    "router-bucket-exposed",
  ]);
});

test("hand-written code that sets exposure blocks, other custom code does not", () => {
  const custom = (source: string): Node => ({ ...node("c", "custom"), managed: false, source });
  expect(codes(graph([custom('new sst.aws.Function("X", { url: true })')]))).toEqual([
    "unverifiable-exposure",
  ]);
  expect(codes(graph([custom("const x = 1;")]))).toEqual([]);
});

test("raw Pulumi resources that expose something are blocked", () => {
  expect(codes(graph([node("p", "pulumi:aws.lambda.FunctionUrl")]))).toEqual(["raw-exposure"]);
  expect(codes(graph([node("p", "pulumi:aws.dynamodb.Table")]))).toEqual([]);
});

test("a secret written into environment is blocked, a plain setting is not", () => {
  expect(
    codes(graph([node("f", "aws.Function", { environment: { STRIPE_SECRET_KEY: "sk_live_x" } })])),
  ).toEqual(["plaintext-secret"]);
  expect(codes(graph([node("f", "aws.Function", { environment: { STAGE: "prod" } })]))).toEqual([]);
});

test("a wildcard origin on an API that takes Authorization is a warning, because bearer tokens are not ambient", () => {
  const a = node("a", "aws.ApiGatewayV2", {
    cors: { allowOrigins: ["*"], allowHeaders: ["authorization"] },
  });
  expect(securityFindings(graph([a])).map((f) => [f.code, f.severity])).toEqual([
    ["cors-wildcard", "warn"],
  ]);
  expect(
    codes(
      graph([
        node("a", "aws.ApiGatewayV2", { cors: { allowOrigins: ["https://app.example.com"] } }),
      ]),
    ),
  ).toEqual([]);
});

test("a wildcard action on a link is a warning, never a block", () => {
  const n = {
    ...node("p", "pulumi:aws.dynamodb.Table"),
    link: { outputs: [], include: 'actions: ["*"]' },
  };
  const found = securityFindings(graph([n]));
  expect(found.map((f) => [f.code, f.severity])).toEqual([["wildcard-permission", "warn"]]);
  expect(blockingFindings(found)).toEqual([]);
});

test("a waiver covers one finding on one target, and nothing else", () => {
  const nodes = [node("a", "aws.ApiGatewayV2"), node("f", "aws.Function")];
  const health = edge("route", "a", "f", { route: "GET /health" });
  const orders = edge("route", "a", "f", { route: "GET /orders" });
  const g = graph(nodes, [health, orders], {
    security: {
      waivers: [
        {
          target: health.id,
          code: "route-unauthenticated",
          about: fingerprint({ nodes, edges: [health, orders] }, health.id),
          category: "health-check",
          reason: "load balancer probe",
        },
      ],
    },
  });
  const found = securityFindings(g);
  expect(found.map((f) => [f.target, f.waived])).toEqual([
    [health.id, true],
    [orders.id, false],
  ]);
  expect(blockingFindings(found).map((f) => f.target)).toEqual([orders.id]);
});

test("auth: jwt counts only on an HTTP API in a stack that has an aws.Auth", () => {
  const route = edge("route", "a", "f", { route: "GET /x", auth: "jwt" });
  const api = [node("a", "aws.ApiGatewayV2"), node("f", "aws.Function")];
  expect(codes(graph(api, [route]))).toEqual(["route-unauthenticated"]);
  expect(codes(graph([...api, node("au", "aws.Auth")], [route]))).toEqual([]);
  const v1 = [node("a", "aws.ApiGatewayV1"), node("f", "aws.Function"), node("au", "aws.Auth")];
  expect(codes(graph(v1, [route]))).toEqual(["route-unauthenticated"]);
});

test("a private service with only its cluster is fine; a load balancer or public makes it a finding", () => {
  const svc = (props: Record<string, unknown> = {}) => node("s", "aws.Service", props);
  const cluster = node("c", "aws.Cluster");
  const toCluster = edge("ref", "s", "c", { prop: "cluster" });
  expect(codes(graph([svc(), cluster], [toCluster]))).toEqual([]);
  expect(codes(graph([svc({ public: false }), cluster], [toCluster]))).toEqual([]);
  expect(codes(graph([svc({ public: { ports: [] } }), cluster], [toCluster]))).toEqual([
    "service-public",
  ]);
  const alb = edge("ref", "s", "l", { prop: "loadBalancer.instance" });
  expect(codes(graph([svc(), cluster, node("l", "aws.Alb")], [toCluster, alb]))).toEqual([
    "service-public",
  ]);
});

test("hand-written infrastructure is unverifiable however it is spelled, plain code is not", () => {
  const custom = (source: string): Node => ({ ...node("c", "custom"), managed: false, source });
  for (const source of [
    'const url = true; new sst.aws.Function("F", { handler: "h", url });',
    'new sst.aws.Bucket("B", { access: "public" });',
    'const a = new sst.aws.ApiGatewayV2("A"); a.route("GET /", "h");',
    'r.route("/api", fn.url);',
    'api.addAuthorizer({ name: "x" });',
  ])
    expect([source, codes(graph([custom(source)]))]).toEqual([source, ["unverifiable-exposure"]]);
  expect(codes(graph([custom('const stage = $app.stage === "production";')]))).toEqual([]);
});

test("a Router sending the internet to a function or service is flagged, to an API it is not", () => {
  const r = node("r", "aws.Router");
  const to = (kind: string) =>
    graph([r, node("t", kind)], [edge("route", "r", "t", { route: "/x" })]);
  expect(codes(to("aws.Function"))).toEqual(["router-function-exposed"]);
  expect(codes(to("aws.Service"))).toEqual(["router-service-exposed"]);
  expect(codes(to("aws.ApiGatewayV2"))).toEqual([]);
});

test("a Worker on a domain or with a URL string is public unless linked to a managed aws.Auth", () => {
  expect(codes(graph([node("w", "cloudflare.Worker", { domain: "api.example.com" })]))).toEqual([
    "worker-url-public",
  ]);
  expect(codes(graph([node("w", "cloudflare.Worker", { url: "x" })]))).toEqual([
    "worker-url-public",
  ]);
  expect(codes(graph([node("w", "cloudflare.Worker")]))).toEqual([]);
  expect(
    codes(
      graph(
        [
          node("w", "cloudflare.Worker", { url: true }),
          node("a", "aws.Auth", { issuer: "packages/auth/src/issuer.handler" }),
        ],
        [edge("link", "w", "a")],
      ),
    ),
  ).toEqual([]);
});

test("more raw exposure classes and more secret shapes are caught", () => {
  for (const kind of [
    "pulumi:aws.lambda.Permission",
    "pulumi:aws.s3.BucketAclV2",
    "pulumi:aws.ec2.SecurityGroupRule",
    "pulumi:cloudflare.WorkersDomain",
    "pulumi:cloudflare.WorkersRoute",
  ])
    expect([kind, codes(graph([node("p", kind)]))]).toEqual([kind, ["raw-exposure"]]);
  for (const environment of [
    { SIGNING_KEY: "abc" },
    { STRIPE_SECRET_KEY: "abc" },
    { AUTH_TOKEN: "abc" },
    { DATABASE_URL: "postgres://app:hunter2@db/x" },
    { SOMETHING: "sk_live_abcdef" },
    { OTHER: "AKIAABCDEFGHIJKLMNOP" },
  ])
    expect([
      JSON.stringify(environment),
      codes(graph([node("f", "aws.Function", { environment })])),
    ]).toEqual([JSON.stringify(environment), ["plaintext-secret"]]);
});

test("a waiver does not carry over when the target is renamed, retargeted or its code edited", () => {
  const api = node("a", "aws.ApiGatewayV2");
  const f = node("f", "aws.Function");
  const e = edge("route", "a", "f", { route: "GET /health" });
  const waive = (g: Graph) => {
    const [finding] = securityFindings(g);
    return {
      ...g,
      security: {
        waivers: [
          {
            target: finding!.target,
            code: finding!.code,
            about: finding!.about,
            category: "health-check" as const,
            reason: "probe",
          },
        ],
      },
    };
  };
  const base = waive(graph([api, f], [e]) as Graph);
  expect(blockingFindings(securityFindings(base))).toEqual([]);
  // Same id, but the function it reaches is now a different one.
  const retargeted = { ...base, nodes: [api, { ...f, name: "DeleteEverything" }] };
  expect(blockingFindings(securityFindings(retargeted)).map((x) => x.code)).toEqual([
    "route-unauthenticated",
  ]);
  // Same id, but the route is another path.
  const moved = { ...base, edges: [{ ...e, props: { route: "POST /admin" } }] };
  expect(blockingFindings(securityFindings(moved)).length).toBe(1);
  // A hand-written node that is edited after it was accepted.
  const custom = (source: string): Node => ({ ...node("c", "custom"), managed: false, source });
  const accepted = waive(graph([custom('new sst.aws.Bucket("B", {});')]) as Graph);
  expect(blockingFindings(securityFindings(accepted))).toEqual([]);
  const edited = { ...accepted, nodes: [custom('new sst.aws.Bucket("B", { access: "public" });')] };
  expect(blockingFindings(securityFindings(edited)).map((x) => x.code)).toEqual([
    "unverifiable-exposure",
  ]);
});

test("settings that only describe a secret are not secrets, and a second secret is a new finding", () => {
  for (const environment of [
    { TOKEN_TTL: "900" },
    { PASSWORD_MIN_LENGTH: "12" },
    { PRIVATE_SUBNET_IDS: "subnet-a" },
    { CACHE_KEY: "v1" },
    { KEY_PREFIX: "app" },
    { ENCRYPTION_ALG: "AES-256-GCM" },
  ])
    expect([
      JSON.stringify(environment),
      codes(graph([node("f", "aws.Function", { environment })])),
    ]).toEqual([JSON.stringify(environment), []]);
  const fn = (environment: Record<string, string>) =>
    graph([node("f", "aws.Function", { environment })]) as Graph;
  const [first] = securityFindings(fn({ DB_PASSWORD: "x" }));
  const waived: Graph = {
    ...fn({ DB_PASSWORD: "x" }),
    security: {
      waivers: [
        {
          target: "f",
          code: "plaintext-secret",
          about: first!.about,
          category: "other",
          reason: "local dev",
        },
      ],
    },
  };
  expect(blockingFindings(securityFindings(waived))).toEqual([]);
  const worse = {
    ...waived,
    nodes: fn({ DB_PASSWORD: "x", STRIPE_SECRET_KEY: "sk_live_abc" }).nodes,
  };
  // One finding names every secret, and the acceptance was for the set it saw.
  const found = blockingFindings(securityFindings(worse));
  expect(found.map((f) => f.code)).toEqual(["plaintext-secret"]);
  expect(found[0]?.message).toContain("DB_PASSWORD, STRIPE_SECRET_KEY");
});

test("files under infra/ that infra/app.ts can import are scanned like the code itself", () => {
  const g = graph([]) as Graph;
  const open = 'new sst.aws.Function("Open", { handler: "h", url: true });';
  expect(securityFindings(g, { "infra/extra.ts": open }).map((f) => f.code)).toEqual([
    "unverifiable-exposure",
  ]);
  expect(securityFindings(g, { "infra/extra.ts": "export const a = 1;" })).toEqual([]);
  expect(securityFindings(g, { "packages/functions/src/x.ts": open })).toEqual([]);
  const [f] = securityFindings(g, { "infra/extra.ts": open });
  const accepted: Graph = {
    ...g,
    security: {
      waivers: [
        {
          target: f!.target,
          code: f!.code,
          about: f!.about,
          category: "other",
          reason: "reviewed",
        },
      ],
    },
  };
  expect(blockingFindings(securityFindings(accepted, { "infra/extra.ts": open }))).toEqual([]);
  expect(
    blockingFindings(securityFindings(accepted, { "infra/extra.ts": `${open}\n// edited` })).length,
  ).toBe(1);
});

test("code the designer does not read, a dynamic import or an import from outside infra/, is unverifiable", () => {
  for (const source of [
    'await import("./x");',
    'import "../packages/evil";',
    'const x = require("y");',
  ])
    expect(codes(graph([{ ...node("c", "custom"), managed: false, source }]))).toEqual([
      "unverifiable-exposure",
    ]);
  expect(
    codes(graph([{ ...node("c", "custom"), managed: false, source: 'import "./extra";' }])),
  ).toEqual([]);
});

test("a waiver from before fingerprints existed protects nothing", () => {
  const g = graph(
    [node("a", "aws.ApiGatewayV2"), node("f", "aws.Function")],
    [edge("route", "a", "f", { route: "GET /x" })],
  ) as Graph;
  const [f] = securityFindings(g);
  const old = {
    ...g,
    security: {
      waivers: [{ target: f!.target, code: f!.code, category: "other" as const, reason: "old" }],
    },
  };
  expect(blockingFindings(securityFindings(old)).length).toBe(1);
});

test("two sign-in services leave the authorizer's issuer undecided", () => {
  const nodes = [
    node("a", "aws.ApiGatewayV2"),
    node("f", "aws.Function"),
    node("u1", "aws.Auth"),
    node("u2", "aws.Auth"),
  ];
  const e = edge("route", "a", "f", { route: "GET /x", auth: "jwt" });
  expect(codes(graph(nodes, [e]))).toEqual(["ambiguous-issuer"]);
  expect(codes(graph(nodes.slice(0, 3), [e]))).toEqual([]);
});

test("a secret cannot hide under a name that only sounds harmless, and settings still pass", () => {
  for (const environment of [
    { WEBHOOK_SECRET_URL: "0f3a9c1d7b2e4a6f8c0d1e2f3a4b5c6d" },
    { API_KEY_NAME: "0f3a9c1d7b2e4a6f8c0d1e2f3a4b5c6d" },
    { DB_PASSWORD_PREFIX: "hunter2hunter2" },
  ])
    expect([
      JSON.stringify(environment),
      codes(graph([node("f", "aws.Function", { environment })])),
    ]).toEqual([JSON.stringify(environment), ["plaintext-secret"]]);
  expect(
    codes(
      graph([
        node("f", "aws.Function", {
          environment: { TOKEN_TTL_SECONDS: "900", SECRET_ROTATION_DAYS: "30" },
        }),
      ]),
    ),
  ).toEqual([]);
});

test("code that reaches infrastructure by another route is unverifiable too", () => {
  for (const source of [
    'const { aws } = sst; new aws.Function("Open", { handler: "h", url: true });',
    'sst["aws"].Function',
    'import "my-infra-helper";',
    'import "@org/infra";',
    'export * from "..";',
    'import "/tmp/evil";',
    'eval("x")',
    'new Function("return 1")()',
    "globalThis.sst",
  ])
    expect([source, codes(graph([{ ...node("c", "custom"), managed: false, source }]))]).toEqual([
      source,
      ["unverifiable-exposure"],
    ]);
});

test("infra/ paths are matched however they are written", () => {
  const open = 'new sst.aws.Function("Open", { handler: "h", url: true });';
  for (const path of ["./infra/x.ts", "infra\\x.ts", "infra/sub/y.ts"])
    expect(securityFindings(graph([]) as Graph, { [path]: open }).length).toBe(1);
});
