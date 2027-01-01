import { type Edge, type Graph, makeEdge } from "./index";

const e = (
  kind: Edge["kind"],
  from: string,
  to: string,
  props: Record<string, unknown> = {},
): Edge => makeEdge({ kind, from, to, props });

/** An orders service used as the demo project and in tests: six component kinds, all four edge kinds. */
export const sample: Graph = {
  version: 1,
  app: { name: "orders", region: "eu-west-1", home: "aws" },
  nodes: [
    {
      id: "n1",
      kind: "aws.ApiGatewayV2",
      name: "Api",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "n2",
      kind: "aws.Function",
      name: "CreateOrder",
      props: {
        handler: "packages/functions/src/create-order.handler",
        memory: "512 MB",
        timeout: "10 seconds",
      },
      position: { x: 240, y: 0 },
      managed: true,
    },
    {
      id: "n3",
      kind: "aws.Dynamo",
      name: "Orders",
      props: { fields: { orderId: "string" }, primaryIndex: { hashKey: "orderId" } },
      position: { x: 480, y: -80 },
      managed: true,
    },
    {
      id: "n4",
      kind: "aws.Bucket",
      name: "Receipts",
      props: {},
      position: { x: 480, y: 80 },
      managed: true,
    },
    {
      id: "n5",
      kind: "aws.Queue",
      name: "Fulfilment",
      props: {},
      position: { x: 480, y: 200 },
      managed: true,
    },
    {
      id: "n6",
      kind: "aws.Function",
      name: "Fulfil",
      props: { handler: "packages/functions/src/fulfil.handler" },
      position: { x: 720, y: 200 },
      managed: true,
    },
    {
      id: "n7",
      kind: "aws.Function",
      name: "Cleanup",
      props: { handler: "packages/functions/src/cleanup.handler" },
      position: { x: 240, y: 320 },
      managed: true,
    },
    {
      id: "n8",
      kind: "aws.Cron",
      name: "Nightly",
      props: { schedule: "rate(1 day)" },
      position: { x: 0, y: 320 },
      managed: true,
    },
  ],
  edges: [
    e("route", "n1", "n2", { route: "POST /orders" }),
    e("link", "n2", "n3"),
    e("link", "n2", "n4"),
    e("link", "n2", "n5"),
    e("subscribe", "n5", "n6"),
    e("link", "n6", "n3"),
    e("link", "n7", "n4"),
    e("schedule", "n8", "n7"),
  ],
};

/**
 * A link-saving service on Cloudflare: a Worker as the API, a KV namespace for the links and a site that calls the
 * Worker. State lives on Cloudflare too (`home`), so nothing in it needs an AWS account.
 */
export const sampleCloudflare: Graph = {
  version: 1,
  app: { name: "links", region: "eu-west-1", home: "cloudflare" },
  nodes: [
    {
      id: "n1",
      kind: "cloudflare.Worker",
      name: "Api",
      props: { handler: "packages/workers/src/api.ts" },
      position: { x: 260, y: 0 },
      managed: true,
    },
    {
      id: "n2",
      kind: "cloudflare.Kv",
      name: "Links",
      props: {},
      position: { x: 520, y: 0 },
      managed: true,
    },
    {
      id: "n3",
      kind: "cloudflare.StaticSite",
      name: "Web",
      props: { path: "packages/web", build: { command: "npm run build", output: "dist" } },
      position: { x: 0, y: 0 },
      managed: true,
    },
  ],
  edges: [e("link", "n1", "n2"), e("url", "n3", "n1")],
  security: {
    waivers: [
      {
        target: "n1",
        code: "worker-url-public",
        about: workerFingerprint("Api"),
        category: "public-read",
        reason: "Api is the public Cloudflare Worker demo endpoint for the Links StaticSite",
      },
    ],
  },
};

function workerFingerprint(name: string): string {
  const exposure = JSON.stringify({ secrets: [] });
  let h = 0x811c9dc5;
  for (let i = 0; i < exposure.length; i++) {
    h = Math.imul(h ^ exposure.charCodeAt(i), 0x01000193);
  }
  return `cloudflare.Worker|${name}|${(h >>> 0).toString(16)}`;
}

/**
 * A hybrid stack: a Cloudflare StaticSite + edge Worker + KV cache fronting the OpenAuth-protected
 * serverless AWS Orders backend. State lives on AWS; both clouds are declared, so SST sets up both providers.
 */
export const sampleHybrid: Graph = {
  ...sample,
  app: { ...sample.app, name: "orders-edge", clouds: ["aws", "cloudflare"] },
  nodes: [
    ...sample.nodes,
    {
      id: "n22",
      kind: "cloudflare.StaticSite",
      name: "EdgeWeb",
      props: { path: "packages/edge-web", build: { command: "npm run build", output: "dist" } },
      position: { x: -260, y: -160 },
      managed: true,
    },
    {
      id: "n20",
      kind: "cloudflare.Worker",
      name: "EdgeApi",
      props: { handler: "packages/workers/src/edge.ts" },
      position: { x: 0, y: -160 },
      managed: true,
    },
    {
      id: "n21",
      kind: "cloudflare.Kv",
      name: "EdgeCache",
      props: {},
      position: { x: 260, y: -160 },
      managed: true,
    },
    {
      id: "n23",
      kind: "aws.Auth",
      name: "Auth",
      props: { issuer: "packages/auth/src/issuer.handler" },
      position: { x: -260, y: 0 },
      managed: true,
    },
  ],
  edges: [
    ...sample.edges.map((edge) =>
      edge.kind === "route" && edge.from === "n1" && edge.to === "n2"
        ? e("route", "n1", "n2", { route: "POST /orders", auth: "jwt" })
        : edge,
    ),
    e("url", "n22", "n20"),
    e("url", "n22", "n23"),
    e("link", "n20", "n21"),
    e("link", "n20", "n1"),
    e("link", "n20", "n23"),
    e("link", "n2", "n23"),
  ],
};
