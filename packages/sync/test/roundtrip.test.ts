import { describe, expect, test } from "bun:test";
import { edgeId, type Graph, makeEdge, normalize } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { emitFile, parse, patch } from "../src";

const clone = (g: Graph): Graph => structuredClone(g);

describe("canvas -> code -> canvas", () => {
  test("emit then parse returns the same graph", () => {
    const code = emitFile(sample);
    expect(normalize(parse(code, sample).graph)).toEqual(normalize(sample));
  });

  test("emit is stable across a round trip", () => {
    const code = emitFile(sample);
    expect(emitFile(parse(code, sample).graph)).toBe(code);
  });

  test("patching unchanged code with its own graph changes nothing", () => {
    const code = emitFile(sample);
    expect(patch(code, sample)).toBe(code);
  });

  test("Cloudflare Worker links to D1, Kv, R2 Bucket and Queue round-trip", () => {
    const g: Graph = {
      version: 1,
      app: { name: "cloudflare-roundtrip", region: "eu-west-1", home: "cloudflare" },
      nodes: [
        {
          id: "worker",
          kind: "cloudflare.Worker",
          name: "Api",
          props: { handler: "src/api.ts" },
          position: { x: 0, y: 0 },
          managed: true,
        },
        {
          id: "d1",
          kind: "cloudflare.D1",
          name: "Database",
          props: {},
          position: { x: 0, y: 0 },
          managed: true,
        },
        {
          id: "kv",
          kind: "cloudflare.Kv",
          name: "Cache",
          props: {},
          position: { x: 0, y: 0 },
          managed: true,
        },
        {
          id: "bucket",
          kind: "cloudflare.Bucket",
          name: "Files",
          props: {},
          position: { x: 0, y: 0 },
          managed: true,
        },
        {
          id: "queue",
          kind: "cloudflare.Queue",
          name: "Jobs",
          props: {},
          position: { x: 0, y: 0 },
          managed: true,
        },
      ],
      edges: ["d1", "kv", "bucket", "queue"].map((to) =>
        makeEdge({ kind: "link", from: "worker", to, props: {} }),
      ),
    };
    expect(normalize(parse(emitFile(g), g).graph)).toEqual(normalize(g));
  });
});

describe("code -> canvas", () => {
  test("a hand-edited prop shows up in the graph", () => {
    const code = emitFile(sample).replace('"512 MB"', '"1024 MB"');
    const g = parse(code, sample).graph;
    expect(g.nodes.find((n) => n.id === "n2")?.props.memory).toBe("1024 MB");
  });

  test("a hand-written component is adopted as a node with its edges", () => {
    const code = `${emitFile(sample)}
const audit = new sst.aws.Function("Audit", {
  handler: "packages/functions/src/audit.handler",
  link: [orders],
});
api.route("GET /audit", audit.arn);
`;
    const g = parse(code, sample).graph;
    const audit = g.nodes.find((n) => n.name === "Audit");
    expect(audit).toMatchObject({ id: "n_Audit", kind: "aws.Function", managed: true });
    expect(g.edges.map((e) => e.id)).toContain("link:n_Audit->n3");
    expect(g.edges.map((e) => e.id)).toContain("route:n1->n_Audit:GET /audit");
  });

  test("a removed link disappears from the graph", () => {
    const code = emitFile(sample).replace("link: [orders, receipts, fulfilment]", "link: [orders]");
    const ids = parse(code, sample).graph.edges.map((e) => e.id);
    expect(ids).toContain("link:n2->n3");
    expect(ids).not.toContain("link:n2->n4");
  });

  test("code that is not statically readable becomes a locked custom node", () => {
    const code = `${emitFile(sample)}
const sized = new sst.aws.Function("Sized", {
  handler: "packages/functions/src/sized.handler",
  memory: $app.stage === "production" ? "1024 MB" : "256 MB",
});

for (const name of ["a", "b"]) {
  new sst.aws.Bucket(\`Scratch\${name}\`);
}
`;
    const g = parse(code, sample).graph;
    const custom = g.nodes.filter((n) => n.kind === "custom");
    expect(custom).toHaveLength(2);
    expect(custom.every((n) => n.managed === false)).toBe(true);
    expect(custom[0]?.id).toBe("custom:sized");
    expect(custom[1]?.source).toContain("for (const name of");
  });
});

describe("canvas edits applied to hand-edited code", () => {
  const handEdited = `import { helper } from "./helper";

// Team note: keep the API first.
${emitFile(sample)}
// A stage-dependent function the designer cannot model.
const sized = new sst.aws.Function("Sized", {
  handler: "packages/functions/src/sized.handler",
  memory: $app.stage === "production" ? "1024 MB" : "256 MB",
});

helper(sized);
`;

  test("hand-written code survives byte-for-byte", () => {
    const g = clone(parse(handEdited, sample).graph);
    g.nodes.find((n) => n.id === "n2")!.props.memory = "2048 MB";
    const out = patch(handEdited, g);
    expect(out).toContain('memory: "2048 MB"');
    expect(out).toContain('import { helper } from "./helper";');
    expect(out).toContain("// Team note: keep the API first.");
    expect(out).toContain(`// A stage-dependent function the designer cannot model.
const sized = new sst.aws.Function("Sized", {
  handler: "packages/functions/src/sized.handler",
  memory: $app.stage === "production" ? "1024 MB" : "256 MB",
});

helper(sized);`);
  });

  test("adding a node and an edge on the canvas writes them to code", () => {
    const g = clone(parse(handEdited, sample).graph);
    g.nodes.push({
      id: "n9",
      kind: "aws.Bucket",
      name: "Exports",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    });
    const link = { kind: "link" as const, from: "n6", to: "n9", props: {} };
    g.edges.push({ id: edgeId(link), ...link });
    const out = patch(handEdited, g);
    // The new bucket must be declared before the function that links it.
    expect(out.indexOf("export const exports")).toBeGreaterThan(-1);
    expect(out.indexOf('new sst.aws.Bucket("Exports")')).toBeLessThan(
      out.indexOf('new sst.aws.Function("Fulfil"'),
    );
    expect(normalize(parse(out, g).graph)).toEqual(normalize(g));
  });

  test("deleting a node on the canvas removes its statement and edges", () => {
    const g = clone(parse(handEdited, sample).graph);
    g.nodes = g.nodes.filter((n) => n.id !== "n8");
    g.edges = g.edges.filter((e) => e.from !== "n8" && e.to !== "n8");
    const out = patch(handEdited, g);
    expect(out).not.toContain("Nightly");
    expect(out).toContain("helper(sized);");
    expect(normalize(parse(out, g).graph)).toEqual(normalize(g));
  });

  test("an adopted hand-written component gets tagged on the next save", () => {
    const code = `${emitFile(sample)}
// mine
const audit = new sst.aws.Function("Audit", { handler: "packages/functions/src/audit.handler" });
`;
    const g = parse(code, sample).graph;
    const out = patch(code, g);
    expect(out).toContain(
      "// mine\n// @low:node n_Audit\nexport const audit = new sst.aws.Function",
    );
    expect(patch(out, parse(out, g).graph)).toBe(out);
  });
});

describe("frontends", () => {
  const withSite = (): Graph => {
    const g = clone(sample);
    g.nodes.push({
      id: "n9",
      kind: "aws.Astro",
      name: "Web",
      props: { path: "packages/web", environment: { PUBLIC_APP_NAME: "Orders" } },
      position: { x: 0, y: 0 },
      managed: true,
    });
    const url = { kind: "url" as const, from: "n9", to: "n1", props: {} };
    g.edges.push({ id: edgeId(url), ...url });
    return g;
  };

  test("a frontend connected to an API gets the API's URL as an environment variable", () => {
    const code = emitFile(withSite());
    expect(code).toContain(`export const web = new sst.aws.Astro("Web", {
  path: "packages/web",
  environment: {
    PUBLIC_APP_NAME: "Orders",
    PUBLIC_API_URL: api.url,
  },
});`);
  });

  test("and it round-trips, keeping literal environment variables as props", () => {
    const g = withSite();
    const back = parse(emitFile(g), g).graph;
    expect(normalize(back)).toEqual(normalize(g));
  });

  test("a hand-written static site with the URL wired in is read as a url connection", () => {
    const code = `${emitFile(sample)}
const site = new sst.aws.StaticSite("Site", {
  path: "packages/web",
  build: { command: "npm run build", output: "dist" },
  environment: { VITE_API_URL: api.url },
});
`;
    const g = parse(code, sample).graph;
    expect(g.nodes.find((n) => n.name === "Site")?.props).toEqual({
      path: "packages/web",
      build: { command: "npm run build", output: "dist" },
    });
    expect(g.edges.map((e) => e.id)).toContain("url:n_Site->n1");
  });
});

describe("more connection types", () => {
  const node = (id: string, kind: string, name: string, props: Record<string, unknown> = {}) => ({
    id,
    kind,
    name,
    props,
    position: { x: 0, y: 0 },
    managed: true,
  });
  const fn = (id: string, name: string) =>
    node(id, "aws.Function", name, {
      handler: `packages/functions/src/${name.toLowerCase()}.handler`,
    });
  const graph = (): Graph => ({
    version: 1,
    app: { name: "t", region: "eu-west-1", home: "aws" },
    nodes: [
      node("n1", "aws.Vpc", "Network"),
      node("n2", "aws.Postgres", "Db", {}),
      node("n3", "aws.SnsTopic", "Alerts"),
      fn("n4", "Notify"),
      node("n5", "aws.Bucket", "Uploads"),
      fn("n6", "OnUpload"),
      node("n7", "aws.Bus", "Events"),
      fn("n8", "Audit"),
      node("n9", "aws.KinesisStream", "Locations"),
      fn("n10", "Process"),
      node("n11", "aws.Dynamo", "Trips", { stream: "new-image" }),
      fn("n12", "OnTrip"),
    ],
    edges: [
      { id: "ref:n2->n1:vpc", from: "n2", to: "n1", kind: "ref", props: { prop: "vpc" } },
      { id: "subscribe:n3->n4", from: "n3", to: "n4", kind: "subscribe", props: {} },
      { id: "subscribe:n5->n6", from: "n5", to: "n6", kind: "subscribe", props: {} },
      { id: "subscribe:n7->n8", from: "n7", to: "n8", kind: "subscribe", props: {} },
      { id: "subscribe:n9->n10", from: "n9", to: "n10", kind: "subscribe", props: {} },
      { id: "subscribe:n11->n12", from: "n11", to: "n12", kind: "subscribe", props: {} },
    ],
  });

  test("a database is placed in a VPC, and a topic, bucket and bus trigger functions", () => {
    const code = emitFile(graph());
    expect(code).toContain("vpc: network");
    expect(code).toContain('alerts.subscribe("NotifySubscriber", notify.arn);');
    expect(code).toContain("uploads.subscribe(onUpload.arn);");
    expect(code).toContain('events.subscribe("AuditSubscriber", audit.arn);');
    expect(code).toContain('locations.subscribe("ProcessSubscriber", process.arn);');
    expect(code).toContain('trips.subscribe("OnTripSubscriber", onTrip.arn);');
    // The VPC is declared before the database that refers to it.
    expect(code.indexOf("const network")).toBeLessThan(code.indexOf("const db"));
  });

  test("they round-trip, and a subscription name written by hand is kept", () => {
    const g = graph();
    expect(normalize(parse(emitFile(g), g).graph)).toEqual(normalize(g));
    const custom = emitFile(g).replace('"NotifySubscriber"', '"PagerDuty"');
    const back = parse(custom, g).graph.edges.find((e) => e.id === "subscribe:n3->n4");
    expect(back?.props).toEqual({ name: "PagerDuty" });
    expect(emitFile(parse(custom, g).graph)).toContain('"PagerDuty"');
  });
});

describe("a site connected to its API and to a sign-in server", () => {
  const g = (): Graph => ({
    version: 1,
    app: { name: "signin", region: "eu-west-1", home: "aws" },
    nodes: [
      {
        id: "api",
        kind: "aws.ApiGatewayV2",
        name: "Api",
        props: {},
        position: { x: 0, y: 0 },
        managed: true,
      },
      {
        id: "auth",
        kind: "aws.Auth",
        name: "Auth",
        props: { issuer: "packages/auth/src/issuer.handler" },
        position: { x: 0, y: 0 },
        managed: true,
      },
      {
        id: "web",
        kind: "aws.StaticSite",
        name: "Web",
        props: { path: "packages/web", environment: { VITE_TITLE: "Links" } },
        position: { x: 0, y: 0 },
        managed: true,
      },
    ],
    edges: [
      makeEdge({ kind: "url", from: "web", to: "api", props: {} }),
      makeEdge({ kind: "url", from: "web", to: "auth", props: {} }),
    ],
  });

  test("both URLs are written into the site's environment, next to its own variables", () => {
    const code = emitFile(g());
    expect(code).toContain('VITE_TITLE: "Links"');
    expect(code).toContain("VITE_API_URL: api.url");
    expect(code).toContain("VITE_AUTH_URL: auth.url");
  });

  test("and read back as the same two connections", () => {
    const code = emitFile(g());
    expect(normalize(parse(code, g()).graph)).toEqual(normalize(g()));
    expect(emitFile(parse(code, g()).graph)).toBe(code);
  });
});

test("a custom-code API is written once, as the API URL, never also as the sign-in URL", () => {
  const g: Graph = {
    version: 1,
    app: { name: "custom", region: "eu-west-1", home: "aws" },
    nodes: [
      {
        id: "mine",
        kind: "custom",
        name: "Mine",
        props: {},
        position: { x: 0, y: 0 },
        managed: false,
      },
      {
        id: "web",
        kind: "aws.StaticSite",
        name: "Web",
        props: { path: "packages/web" },
        position: { x: 0, y: 0 },
        managed: true,
      },
    ],
    edges: [makeEdge({ kind: "url", from: "web", to: "mine", props: {} })],
  };
  const code = emitFile(g);
  expect(code).toContain("VITE_API_URL: mine.url");
  expect(code).not.toContain("VITE_AUTH_URL");
});

test("components named like reserved words (Function, Delete, Sst) get valid variables and round-trip", () => {
  const g: Graph = {
    version: 1,
    app: { name: "reserved", region: "eu-west-1", home: "aws" },
    nodes: [
      {
        id: "n1",
        kind: "aws.Function",
        name: "Function",
        props: { handler: "packages/functions/src/function.handler" },
        position: { x: 0, y: 0 },
        managed: true,
      },
      {
        id: "n2",
        kind: "aws.Bucket",
        name: "Delete",
        props: {},
        position: { x: 0, y: 0 },
        managed: true,
      },
      {
        id: "n3",
        kind: "aws.Bucket",
        name: "Sst",
        props: {},
        position: { x: 0, y: 0 },
        managed: true,
      },
    ],
    edges: [makeEdge({ kind: "link", from: "n1", to: "n2", props: {} })],
  };
  const code = emitFile(g);
  expect(code).toContain('export const functionResource = new sst.aws.Function("Function"');
  expect(code).toContain('export const deleteResource = new sst.aws.Bucket("Delete")');
  expect(code).toContain('export const sstResource = new sst.aws.Bucket("Sst")');
  expect(code).toContain("link: [deleteResource]");
  expect(normalize(parse(code, g).graph)).toEqual(normalize(g));
  // Patching in a new connection keeps the code valid.
  const linked = {
    ...g,
    edges: [...g.edges, makeEdge({ kind: "link", from: "n1", to: "n3", props: {} })],
  };
  const patched = patch(code, linked);
  expect(patched).toContain("link: [deleteResource, sstResource]");
  expect(normalize(parse(patched, linked).graph)).toEqual(normalize(linked));
});

describe("the diagram is canvas-only", () => {
  const withDiagram = (g: Graph): Graph => ({
    ...g,
    diagram: {
      shapes: [
        {
          id: "s1",
          type: "note",
          label: "Ask Karim before changing",
          position: { x: 5, y: 5 },
          size: { width: 200, height: 80 },
        },
      ],
      members: {},
      steps: {},
      title: "Orders system",
    },
  });

  test("emit and patch never write it: the code is the same with or without", () => {
    const code = emitFile(sample);
    expect(emitFile(withDiagram(sample))).toBe(code);
    expect(patch(code, withDiagram(sample))).toBe(patch(code, sample));
    expect(code).not.toContain("Orders system");
  });

  test("parse hands it through untouched, so a code edit does not lose it", () => {
    const g = withDiagram(sample);
    const { graph } = parse(emitFile(g), g);
    expect(graph.diagram).toEqual(g.diagram);
  });

  test("parse drops members of a component the code no longer has", () => {
    const g = withDiagram(sample);
    g.diagram = {
      ...g.diagram!,
      shapes: [
        ...g.diagram!.shapes,
        {
          id: "g1",
          type: "group",
          label: "Tier",
          position: { x: 0, y: 0 },
          size: { width: 100, height: 100 },
        },
      ],
      members: { [sample.nodes[0]!.id]: "g1", gone: "g1" },
    };
    const { graph } = parse(emitFile(g), g);
    expect(graph.diagram?.members).toEqual({ [sample.nodes[0]!.id]: "g1" });
  });
});

test("Router URL and bucket routes and WAF round-trip", () => {
  const node = (id: string, kind: string, props: Record<string, unknown> = {}) => ({
    id,
    kind,
    name: id,
    props,
    position: { x: 0, y: 0 },
    managed: true,
  });
  const g: Graph = {
    version: 1,
    app: { name: "test", region: "eu-west-1", home: "aws" },
    nodes: [
      node("Router", "aws.Router", { waf: true }),
      node("Api", "aws.ApiGatewayV2"),
      node("Backend", "aws.Service"),
      node("Files", "aws.Bucket", { access: "cloudfront" }),
    ],
    edges: [
      makeEdge({ kind: "route", from: "Router", to: "Api", props: { route: "/api" } }),
      makeEdge({ kind: "route", from: "Router", to: "Files", props: { route: "/files" } }),
      makeEdge({ kind: "route", from: "Router", to: "Backend", props: { route: "/backend" } }),
    ],
  };
  const code = emitFile(g);
  expect(code).toContain('router.route("/api", api.url)');
  expect(code).toContain('router.routeBucket("/files", files)');
  expect(code).toContain('router.route("/backend", backend.url)');
  expect(normalize(parse(code, g).graph)).toEqual(normalize(g));
});

test("shared ALB instance on a service round-trips with its rules", () => {
  const node = (id: string, kind: string, props: Record<string, unknown> = {}) => ({
    id,
    kind,
    name: id,
    props,
    position: { x: 0, y: 0 },
    managed: true,
  });
  const g: Graph = {
    version: 1,
    app: { name: "test", region: "eu-west-1", home: "aws" },
    nodes: [
      node("Service", "aws.Service", {
        loadBalancer: { rules: [{ listen: "80/http", forward: "8080/http" }] },
      }),
      node("Alb", "aws.Alb"),
    ],
    edges: [
      makeEdge({
        kind: "ref",
        from: "Service",
        to: "Alb",
        props: { prop: "loadBalancer.instance" },
      }),
    ],
  };
  const code = emitFile(g);
  expect(code).toContain("instance: alb");
  expect(code.indexOf("const alb")).toBeLessThan(code.indexOf("const service"));
  expect(normalize(parse(code, g).graph)).toEqual(normalize(g));
});

describe("waivers are a person's decisions", () => {
  const route = sample.edges.find((e) => e.kind === "route")!;
  const waiver = {
    target: route.id,
    code: "route-unauthenticated",
    about: "route|aws.ApiGatewayV2|Api|aws.Function|CreateOrder|POST /orders",
    category: "health-check" as const,
    reason: "load balancer probe",
  };

  test("emit never writes them, and parse hands them through so a code edit does not lose them", () => {
    const g: Graph = { ...sample, security: { waivers: [waiver] } };
    expect(emitFile(g)).toBe(emitFile(sample));
    expect(parse(emitFile(g), g).graph.security).toEqual({ waivers: [waiver] });
  });

  test("a waiver whose target is gone from the code is dropped", () => {
    const g: Graph = {
      ...sample,
      security: { waivers: [waiver, { ...waiver, target: "e-gone" }] },
    };
    expect(parse(emitFile(g), g).graph.security).toEqual({ waivers: [waiver] });
  });
});

describe("a route's IAM authorisation", () => {
  const withIam = (g: Graph): Graph => ({
    ...g,
    edges: g.edges.map((e) =>
      e.kind === "route" ? { ...e, props: { ...e.props, auth: "iam" } } : e,
    ),
  });

  test("is written as the route's last argument and read back", () => {
    const g = withIam(sample);
    const code = emitFile(g);
    expect(code).toContain("{ auth: { iam: true } }");
    expect(normalize(parse(code, g).graph)).toEqual(normalize(g));
  });

  test("a route without it is written as before", () => {
    expect(emitFile(sample)).not.toContain("auth:");
  });

  test("patching an existing file adds it to the route", () => {
    const g = withIam(sample);
    expect(patch(emitFile(sample), g)).toContain("{ auth: { iam: true } }");
  });
});

describe("a route's JWT authorisation", () => {
  const auth = {
    id: "n-auth",
    kind: "aws.Auth",
    name: "MyAuth",
    props: { issuer: "packages/functions/src/auth.handler" },
    position: { x: 0, y: 300 },
    managed: true,
  };
  const withJwt = (g: Graph): Graph => ({
    ...g,
    nodes: [...g.nodes, auth],
    edges: g.edges.map((e) =>
      e.kind === "route" ? { ...e, props: { ...e.props, auth: "jwt" } } : e,
    ),
  });

  test("writes one authorizer for the API and points its routes at it", () => {
    const code = emitFile(withJwt(sample));
    expect(code.match(/addAuthorizer/g)).toHaveLength(1);
    expect(code).toContain("issuer: myAuth.url");
    expect(code).toContain("{ auth: { jwt: { authorizer: apiJwt.id } } }");
    expect(code.indexOf("addAuthorizer")).toBeGreaterThan(code.indexOf("new sst.aws.Auth"));
    expect(code.indexOf("addAuthorizer")).toBeLessThan(code.indexOf(".route("));
  });

  test("reads back to the same graph, and no hand-written node appears", () => {
    const g = withJwt(sample);
    const parsed = parse(emitFile(g), g).graph;
    expect(normalize(parsed)).toEqual(normalize(g));
    expect(parsed.nodes.every((n) => n.managed)).toBe(true);
  });

  test("patching an existing file adds the authorizer and the route argument", () => {
    const patched = patch(emitFile(sample), withJwt(sample));
    expect(patched).toContain(".addAuthorizer(");
    expect(normalize(parse(patched, withJwt(sample)).graph)).toEqual(normalize(withJwt(sample)));
  });

  test("with no aws.Auth in the stack, nothing is written for it", () => {
    const g = { ...withJwt(sample), nodes: sample.nodes };
    expect(emitFile(g)).not.toContain("addAuthorizer");
    expect(emitFile(g)).not.toContain("jwt");
  });
});

describe("a lookalike authorizer is not read as the designer's", () => {
  const auth = {
    id: "n-auth",
    kind: "aws.Auth",
    name: "MyAuth",
    props: { issuer: "packages/functions/src/auth.handler" },
    position: { x: 0, y: 300 },
    managed: true,
  };
  const g: Graph = {
    ...sample,
    nodes: [...sample.nodes, auth],
    edges: sample.edges.map((e) =>
      e.kind === "route" ? { ...e, props: { ...e.props, auth: "jwt" } } : e,
    ),
  };

  test("an issuer that is not an aws.Auth of the stack leaves the route unauthenticated", () => {
    const code = emitFile(g).replace("issuer: myAuth.url", "issuer: fake.url");
    const parsed = parse(`const fake = { url: "https://evil.example" };\n${code}`, g).graph;
    expect(
      parsed.edges.filter((e) => e.kind === "route").every((e) => e.props.auth === undefined),
    ).toBe(true);
  });

  test("an authorizer of another API does not authorise this API's routes", () => {
    const code = emitFile(g).replace("{ authorizer: apiJwt.id }", "{ authorizer: otherJwt.id }");
    const parsed = parse(code, g).graph;
    expect(
      parsed.edges.filter((e) => e.kind === "route").every((e) => e.props.auth === undefined),
    ).toBe(true);
  });

  test("an IAM route argument is only written for an API", () => {
    const router = { ...sample.nodes[0]!, id: "r", kind: "aws.Router", name: "Edge" };
    const toApi = sample.edges.find((e) => e.kind === "route")!;
    const withRouter: Graph = {
      ...sample,
      nodes: [...sample.nodes, router],
      edges: [
        ...sample.edges,
        { ...toApi, id: "er", from: "r", props: { route: "/x", auth: "iam" } },
      ],
    };
    expect(emitFile(withRouter).match(/auth: \{ iam: true \}/g) ?? []).toHaveLength(0);
  });
});
