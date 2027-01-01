import { describe, expect, test } from "bun:test";
import { sstVersion } from "@ezzo-low/catalog";
import { emptyGraph, makeEdge } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import {
  dealLooks,
  fontPackagesIn,
  lookOf,
  lookSubject,
  reactRouter,
  reactVite,
  tanstackStart,
} from "@ezzo-low/templates";
import { Node, Project, SyntaxKind } from "ts-morph";
import { INFRA_FILE, isManagedSite, projectFiles } from "../src";

test("a graph becomes a complete SST project pinned to the catalog's SST version", () => {
  const files = projectFiles(sample);
  expect(Object.keys(files).sort()).toEqual([
    ".gitignore",
    "README.md",
    "infra/app.ts",
    "lowcode/app.graph.json",
    "package.json",
    "packages/functions/src/cleanup.ts",
    "packages/functions/src/create-order.ts",
    "packages/functions/src/fulfil.ts",
    "sst.config.ts",
    "tsconfig.json",
  ]);
  expect(JSON.parse(files["package.json"]!).dependencies.sst).toBe(sstVersion);
  expect(files["packages/functions/src/fulfil.ts"]).toContain("export async function handler");
});

test("files the user owns are never overwritten", () => {
  const mine = { "packages/functions/src/fulfil.ts": "// my code", [INFRA_FILE]: "// hand-edited" };
  const files = projectFiles(sample, mine);
  expect(files["packages/functions/src/fulfil.ts"]).toBe("// my code");
  expect(files[INFRA_FILE]).toBe("// hand-edited");
  expect(files["sst.config.ts"]).toContain("$config");
});

test("config declares only used providers and old graphs default home to aws", () => {
  const graph = structuredClone(sample);
  const awsConfig = projectFiles(graph)["sst.config.ts"]!;
  expect(awsConfig).toContain('home: "aws"');
  expect(awsConfig).toContain("aws: { region:");
  expect(awsConfig).not.toContain("cloudflare:");
  const oldGraph = { ...graph, app: { name: graph.app.name, region: graph.app.region } };
  expect(projectFiles(oldGraph as typeof graph)["sst.config.ts"]).toContain('home: "aws"');
  const cfGraph = structuredClone(graph);
  cfGraph.nodes = [
    {
      id: "w",
      kind: "cloudflare.Worker",
      name: "Worker",
      props: { handler: "src/worker.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
  ];
  cfGraph.edges = [];
  cfGraph.app.home = "cloudflare";
  const cfFiles = projectFiles(cfGraph);
  expect(cfFiles["sst.config.ts"]).toContain('home: "cloudflare"');
  expect(cfFiles["sst.config.ts"]).toContain("cloudflare: {}");
  expect(cfFiles["sst.config.ts"]).not.toContain("aws:");
  expect(cfFiles["src/worker.ts"]).toContain("async fetch(request: Request, env:");
  expect(cfFiles["src/worker.ts"]).toContain("Promise<Response>");
  cfGraph.nodes[0]!.props.handler = "src/jobs/worker.ts";
  const nestedFiles = projectFiles(cfGraph);
  expect(nestedFiles["src/jobs/worker.ts"]).toContain("export default {");
  expect(nestedFiles["src/jobs/worker.ts"]).not.toContain("\\n");
});

test("home cloudflare with AWS-only nodes configures both: the components use AWS, the state is on Cloudflare", () => {
  const graph = structuredClone(sample);
  graph.app.home = "cloudflare";
  const config = projectFiles(graph)["sst.config.ts"]!;
  expect(config).toContain('home: "cloudflare"');
  expect(config).toContain("aws: { region:");
  expect(config).toContain("cloudflare: {}");
});

test("Cloudflare stubs register exactly the role handlers on the default export", () => {
  const graph = structuredClone(sample);
  graph.nodes = [
    {
      id: "queue",
      kind: "cloudflare.Queue",
      name: "Jobs",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "consumer",
      kind: "cloudflare.Worker",
      name: "Consumer",
      props: { handler: "src/consumer.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "cron",
      kind: "cloudflare.Cron",
      name: "Tick",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "scheduled",
      kind: "cloudflare.Worker",
      name: "Scheduled",
      props: { handler: "src/jobs/scheduled.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "fetch",
      kind: "cloudflare.Worker",
      name: "Fetch",
      props: { handler: "src/fetch.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "target",
      kind: "cloudflare.Worker",
      name: "Target",
      props: { handler: "src/nested/target.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "linkedConsumer",
      kind: "cloudflare.Worker",
      name: "LinkedConsumer",
      props: { handler: "src/linked-consumer.ts" },
      position: { x: 0, y: 0 },
      managed: true,
    },
  ];
  graph.edges = [
    makeEdge({ kind: "subscribe", from: "queue", to: "consumer", props: {} }),
    makeEdge({ kind: "schedule", from: "cron", to: "scheduled", props: {} }),
    makeEdge({ kind: "link", from: "consumer", to: "target", props: {} }),
    makeEdge({ kind: "subscribe", from: "queue", to: "linkedConsumer", props: {} }),
    makeEdge({ kind: "link", from: "fetch", to: "linkedConsumer", props: {} }),
  ];
  const files = projectFiles(graph);

  const assertMethods = (path: string, expected: string[]) => {
    const project = new Project({ useInMemoryFileSystem: true });
    const source = project.createSourceFile(path, files[path]!);
    const defaults = source
      .getExportAssignments()
      .filter((assignment) => !assignment.isExportEquals());
    expect(defaults).toHaveLength(1);
    const expression = defaults[0]!.getExpression();
    expect(Node.isObjectLiteralExpression(expression)).toBe(true);
    if (!Node.isObjectLiteralExpression(expression))
      throw new Error(`${path} default export is not an object`);
    const names = expression.getProperties().map((property) => {
      expect(Node.isMethodDeclaration(property)).toBe(true);
      return Node.isMethodDeclaration(property) ? property.getName() : "<not-a-method>";
    });
    expect(names.sort()).toEqual([...expected].sort());
    const namedHandlers = source
      .getFunctions()
      .filter((fn) => fn.hasModifier(SyntaxKind.ExportKeyword))
      .map((fn) => fn.getName())
      .filter((name) => name === "fetch" || name === "queue" || name === "scheduled");
    expect(namedHandlers).toEqual([]);
  };

  assertMethods("src/consumer.ts", ["queue"]);
  assertMethods("src/jobs/scheduled.ts", ["scheduled"]);
  assertMethods("src/fetch.ts", ["fetch"]);
  assertMethods("src/nested/target.ts", ["fetch"]);
  assertMethods("src/linked-consumer.ts", ["fetch", "queue"]);
  expect(files["src/consumer.ts"]).not.toContain("type WorkerEnv");
  expect(files["src/jobs/scheduled.ts"]).not.toContain("type QueueBatch");
  expect(projectFiles(graph, { "src/consumer.ts": "// user version" })["src/consumer.ts"]).toBe(
    "// user version",
  );
});

test("a frontend node brings its starter project, wired to the API it is connected to", () => {
  const g = structuredClone(sample);
  g.nodes.push({
    id: "n9",
    kind: "aws.Astro",
    name: "Web",
    props: { path: "packages/web" },
    position: { x: 0, y: 0 },
    managed: true,
  });
  g.edges.push(makeEdge({ kind: "url", from: "n9", to: "n1", props: {} }));
  const files = projectFiles(g);
  expect(files["packages/web/astro.config.mjs"]).toContain("astro-sst");
  expect(files["packages/web/src/pages/index.astro"]).toBeDefined();
  expect(files["infra/app.ts"]).toContain("PUBLIC_API_URL: api.url");
  // The API client follows the canvas: it has a function per route of the connected API.
  expect(files["packages/web/src/lib/api.ts"]).toContain("postOrders<T = unknown>(body: unknown)");
  expect(files["packages/web/src/lib/api.ts"]).toContain("import.meta.env.PUBLIC_API_URL");
  // Edited later by the user or the assistant: never replaced.
  const again = projectFiles(g, { ...files, "packages/web/src/pages/index.astro": "mine" });
  expect(again["packages/web/src/pages/index.astro"]).toBe("mine");
});

test("the generated package.json includes the type packages a fresh typecheck needs", () => {
  const dev = JSON.parse(projectFiles(sample)["package.json"]!).devDependencies;
  expect(Object.keys(dev)).toEqual(
    expect.arrayContaining(["typescript", "@types/node", "@types/aws-lambda"]),
  );
});

test("the generated config returns the URL of every API and website so a deploy can show them", () => {
  const g = structuredClone(sample);
  g.nodes.push({
    id: "n9",
    kind: "aws.Astro",
    name: "Web",
    props: { path: "packages/web" },
    position: { x: 0, y: 0 },
    managed: true,
  });
  const config = projectFiles(g)["sst.config.ts"]!;
  expect(config).toContain('const app = await import("./infra/app");');
  expect(config).toContain("Api: app.api.url,");
  expect(config).toContain("Web: app.web.url,");
});

test("the generated config returns nothing when the stack has no API or website", () => {
  const g = structuredClone(sample);
  g.nodes = g.nodes.filter((n) => n.kind !== "aws.ApiGatewayV2");
  g.edges = g.edges.filter((e) => e.kind !== "route");
  const config = projectFiles(g)["sst.config.ts"]!;
  expect(config).toContain('await import("./infra/app");');
  expect(config).not.toContain("const app = await import");
});

test("a site folder is seeded once; files a newer template adds are not dropped into an existing site", () => {
  const g = emptyGraph("t");
  g.nodes.push({
    id: "web",
    kind: "aws.StaticSite",
    name: "Web",
    managed: true,
    position: { x: 0, y: 0 },
    props: { path: "packages/web", build: { command: "npm run build", output: "dist" } },
  } as (typeof g.nodes)[number]);
  const fresh = projectFiles(g);
  expect(fresh["packages/web/src/theme.css"]).toBeDefined();
  // A site being built in this session: only its edited file is known, the rest is still seeded.
  const edited = { "packages/web/src/App.tsx": "export function App() { return null; }\n" };
  const building = projectFiles(g, edited);
  expect(building["packages/web/src/App.tsx"]).toBe(edited["packages/web/src/App.tsx"]);
  expect(building["packages/web/src/main.tsx"]).toBeDefined();
  expect(building["packages/web/src/theme.css"]).toBeDefined();
  // A site made before the kit existed (it has its package.json) does not get kit files dropped in.
  const older = { ...edited, "packages/web/package.json": "{}\n" };
  const kept = projectFiles(g, older);
  expect(kept["packages/web/src/theme.css"]).toBeUndefined();
  expect(kept["packages/web/package.json"]).toBe("{}\n");
  // The API client still follows the routes.
  expect(kept["packages/web/src/api.ts"]).toContain("Generated from the routes");
});

test("a React Router app written by hand under app/ gets no generated files; a seeded one does", () => {
  const g = emptyGraph("t");
  g.nodes.push({
    id: "web",
    kind: "aws.React",
    name: "Web",
    managed: true,
    position: { x: 0, y: 0 },
    props: { path: "packages/web" },
  } as (typeof g.nodes)[number]);
  const seeded = projectFiles(g);
  expect(seeded["packages/web/src/routes/_index.tsx"]).toBeDefined();
  expect(seeded["packages/web/src/api.ts"]).toContain("Generated from the routes");
  const byHand = {
    "packages/web/package.json": "{}\n",
    "packages/web/app/root.tsx": "export default function Root() { return null; }\n",
    "packages/web/app/routes.ts": "export default [];\n",
  };
  const kept = projectFiles(g, byHand);
  expect(
    Object.keys(kept)
      .filter((p) => p.startsWith("packages/web/"))
      .sort(),
  ).toEqual(Object.keys(byHand).sort());
});

describe("sign-in with OpenAuth", () => {
  const node = (id: string, kind: string, name: string, props: Record<string, unknown>) => ({
    id,
    kind,
    name,
    managed: true,
    position: { x: 0, y: 0 },
    props,
  });
  const graph = () => {
    const g = emptyGraph("t");
    g.nodes.push(
      node("auth", "aws.Auth", "Auth", { issuer: "packages/auth/src/issuer.handler" }),
      node("fn", "aws.Function", "ListLinks", {
        handler: "packages/functions/src/list-links.handler",
      }),
      node("open", "aws.Function", "Health", { handler: "packages/functions/src/health.handler" }),
    );
    g.edges.push(makeEdge({ kind: "link", from: "fn", to: "auth", props: {} }));
    return g;
  };

  test("adding Auth creates the issuer, the shared subjects and OpenAuth's packages", () => {
    const files = projectFiles(graph());
    const issuer = files["packages/auth/src/issuer.ts"]!;
    expect(issuer).toContain('import { issuer } from "@openauthjs/openauth"');
    expect(issuer).toContain('import { subjects } from "./subjects"');
    expect(issuer).toContain("export const handler = handle(app)");
    expect(files["packages/auth/src/subjects.ts"]).toContain("createSubjects");
    const deps = JSON.parse(files["package.json"]!).dependencies;
    expect(deps["@openauthjs/openauth"]).toBe("0.4.3");
    expect(deps.hono).toBe("4.13.16");
    expect(deps.valibot).toBe("1.5.0");
    expect(deps.sst).toBeDefined();
  });

  test("a function connected to Auth checks the caller first; one that is not stays open", () => {
    const files = projectFiles(graph());
    const helper = files["packages/functions/src/auth.ts"]!;
    expect(helper).toContain("Resource.Auth.url");
    expect(helper).toContain('import { subjects } from "../../auth/src/subjects"');
    const signedIn = files["packages/functions/src/list-links.ts"]!;
    expect(signedIn).toContain('import { requireUser } from "./auth"');
    expect(signedIn).toContain('if ("response" in signedIn) return signedIn.response;');
    expect(files["packages/functions/src/health.ts"]).not.toContain("requireUser");
  });

  test("the person's own files and package.json entries are never overwritten", () => {
    const existing = {
      "package.json": '{"name":"t","dependencies":{"hono":"^4.0.0","sst":"4.17.2"}}',
      "packages/auth/src/issuer.ts": "// mine\n",
    };
    const files = projectFiles(graph(), existing);
    expect(files["packages/auth/src/issuer.ts"]).toBe("// mine\n");
    const deps = JSON.parse(files["package.json"]!).dependencies;
    expect(deps.hono).toBe("^4.0.0");
    expect(deps["@openauthjs/openauth"]).toBe("0.4.3");
    // Without Auth, package.json is left exactly as it was.
    const g = emptyGraph("t");
    expect(projectFiles(g, existing)["package.json"]).toBe(existing["package.json"]);
  });
});

describe("a site connected to the sign-in server", () => {
  const n = (id: string, kind: string, name: string, props: Record<string, unknown>) => ({
    id,
    kind,
    name,
    managed: true,
    position: { x: 0, y: 0 },
    props,
  });
  const graph = (connected: boolean) => {
    const g = emptyGraph("t");
    g.nodes.push(
      n("api", "aws.ApiGatewayV2", "Api", {}),
      n("auth", "aws.Auth", "Auth", { issuer: "packages/auth/src/issuer.handler" }),
      n("web", "aws.StaticSite", "Web", {
        path: "packages/web",
        build: { command: "npm run build", output: "dist" },
      }),
      n("blog", "aws.Astro", "Blog", { path: "packages/blog" }),
    );
    g.edges.push(makeEdge({ kind: "url", from: "web", to: "api", props: {} }));
    if (connected) {
      g.edges.push(makeEdge({ kind: "url", from: "web", to: "auth", props: {} }));
      g.edges.push(makeEdge({ kind: "url", from: "blog", to: "auth", props: {} }));
    }
    return g;
  };

  test("gets a sign-in module for its framework, wired to its API client, and OpenAuth's client", () => {
    const files = projectFiles(graph(true));
    const react = files["packages/web/src/auth.ts"]!;
    expect(react).toContain("import.meta.env.VITE_AUTH_URL");
    expect(react).toContain('import { signRequestsWith } from "./api"');
    const astro = files["packages/blog/src/lib/auth.ts"]!;
    expect(astro).toContain("import.meta.env.PUBLIC_AUTH_URL");
    expect(astro).toContain('import { signRequestsWith } from "./api"');
    expect(
      JSON.parse(files["packages/web/package.json"]!).dependencies["@openauthjs/openauth"],
    ).toBe("0.4.3");
    expect(files["packages/web/src/api.ts"]).toContain("Authorization");
  });

  test("a site that is not connected gets none of it", () => {
    const files = projectFiles(graph(false));
    expect(files["packages/web/src/auth.ts"]).toBeUndefined();
    expect(
      JSON.parse(files["packages/web/package.json"]!).dependencies["@openauthjs/openauth"],
    ).toBeUndefined();
  });
});

describe("sign-in review fixes", () => {
  const n = (
    id: string,
    kind: string,
    name: string,
    props: Record<string, unknown>,
    managed = true,
  ) => ({
    id,
    kind,
    name,
    managed,
    position: { x: 0, y: 0 },
    props,
  });

  test("the API client follows the API even when the sign-in connection comes first", () => {
    const g = emptyGraph("t");
    g.nodes.push(
      n("api", "aws.ApiGatewayV2", "Api", {}),
      n("fn", "aws.Function", "Create", { handler: "packages/functions/src/create.handler" }),
      n("auth", "aws.Auth", "Auth", { issuer: "packages/auth/src/issuer.handler" }),
      n("web", "aws.StaticSite", "Web", { path: "packages/web" }),
    );
    g.edges.push(
      makeEdge({ kind: "url", from: "web", to: "auth", props: {} }),
      makeEdge({ kind: "url", from: "web", to: "api", props: {} }),
      makeEdge({ kind: "route", from: "api", to: "fn", props: { route: "POST /links" } }),
    );
    expect(projectFiles(g)["packages/web/src/api.ts"]).toContain("postLinks");
  });

  test("the issuer only lets known sites start a sign-in, and refuses logged codes on production", () => {
    const g = emptyGraph("t");
    g.nodes.push(n("auth", "aws.Auth", "Auth", { issuer: "packages/auth/src/issuer.handler" }));
    const issuer = projectFiles(g)["packages/auth/src/issuer.ts"]!;
    expect(issuer).toContain('if (clientID !== "web") return false;');
    expect(issuer).toContain("SITE_HOSTS.includes(host)");
    expect(issuer).toContain('Resource.App.stage === "production"');
    expect(issuer).toContain(".toLowerCase()");
  });

  test("the API accepts only tokens issued for the site", () => {
    const g = emptyGraph("t");
    g.nodes.push(
      n("auth", "aws.Auth", "Auth", { issuer: "packages/auth/src/issuer.handler" }),
      n("fn", "aws.Function", "List", { handler: "packages/functions/src/list.handler" }),
    );
    g.edges.push(makeEdge({ kind: "link", from: "fn", to: "auth", props: {} }));
    expect(projectFiles(g)["packages/functions/src/auth.ts"]).toContain('verified.aud !== "web"');
  });
});

describe("the contract the site's assistant reads", () => {
  const n = (id: string, kind: string, name: string, props: Record<string, unknown>) => ({
    id,
    kind,
    name,
    managed: true,
    position: { x: 0, y: 0 },
    props,
  });
  const site = (siteKind: string) => {
    const g = emptyGraph("t");
    g.nodes.push(
      n("api", "aws.ApiGatewayV2", "Api", {}),
      n("fn", "aws.Function", "Create", { handler: "packages/functions/src/create.handler" }),
      n("pub", "aws.Function", "List", { handler: "packages/functions/src/list.handler" }),
      n("auth", "aws.Auth", "Auth", { issuer: "packages/auth/src/issuer.handler" }),
      n("web", siteKind, "Web", { path: "packages/web" }),
    );
    g.edges.push(
      makeEdge({ kind: "url", from: "web", to: "api", props: {} }),
      makeEdge({ kind: "route", from: "api", to: "fn", props: { route: "POST /links" } }),
      makeEdge({ kind: "route", from: "api", to: "pub", props: { route: "GET /links" } }),
      makeEdge({ kind: "link", from: "fn", to: "auth", props: {} }),
    );
    return g;
  };

  test("is written beside the API client, from the canvas, with sign-in read from the links", () => {
    const files = projectFiles(site("aws.StaticSite"));
    const c = files["packages/web/src/contract.ts"]!;
    expect(c).toContain(
      'call: "api.postLinks", method: "POST", path: "/links", params: [], signedIn: true',
    );
    expect(c).toContain(
      'call: "api.getLinks", method: "GET", path: "/links", params: [], signedIn: false',
    );
    expect(c).toContain('calls: "routes"');
    // Astro puts it where its client is.
    expect(projectFiles(site("aws.Astro"))["packages/web/src/lib/contract.ts"]).toContain(
      "api.postLinks",
    );
  });

  test("is rewritten when the routes change, even if an old copy was edited", () => {
    const g = site("aws.StaticSite");
    const first = projectFiles(g);
    g.edges = g.edges.filter((e) => e.props.route !== "GET /links");
    const next = projectFiles(g, { ...first, "packages/web/src/contract.ts": "tampered" });
    expect(next["packages/web/src/contract.ts"]).not.toContain("tampered");
    expect(next["packages/web/src/contract.ts"]).not.toContain("api.getLinks");
    expect(next["packages/web/src/contract.ts"]).toContain("api.postLinks");
  });

  test("says 'any' for a Worker and 'none' with no API", () => {
    const g = site("aws.StaticSite");
    g.nodes.push(n("w", "cloudflare.Worker", "Edge", { handler: "packages/workers/src/edge.ts" }));
    g.edges = g.edges.filter((e) => e.kind !== "url");
    g.edges.push(makeEdge({ kind: "url", from: "web", to: "w", props: {} }));
    expect(projectFiles(g)["packages/web/src/contract.ts"]).toContain('calls: "any"');
    g.edges = g.edges.filter((e) => e.kind !== "url");
    expect(projectFiles(g)["packages/web/src/contract.ts"]).toContain('calls: "none"');
  });
});

describe("which sites the designer manages", () => {
  const at = "packages/web";
  test("a folder with no package.json is one it will seed", () => {
    expect(isManagedSite({}, reactRouter, at)).toBe(true);
    expect(isManagedSite({ "infra/app.ts": "" }, reactRouter, at)).toBe(true);
  });
  test("a site with its generated client, its contract or a src folder is managed", () => {
    const pkg = { [`${at}/package.json`]: "{}" };
    expect(isManagedSite({ ...pkg, [`${at}/src/api.ts`]: "" }, reactRouter, at)).toBe(true);
    expect(isManagedSite({ ...pkg, [`${at}/src/contract.ts`]: "" }, reactRouter, at)).toBe(true);
    expect(isManagedSite({ ...pkg, [`${at}/src/routes/x.tsx`]: "" }, reactRouter, at)).toBe(true);
  });
  test("a site written by hand elsewhere (app/ instead of src/) is not", () => {
    const hand = { [`${at}/package.json`]: "{}", [`${at}/app/root.tsx`]: "" };
    expect(isManagedSite(hand, reactRouter, at)).toBe(false);
  });
  test("a TanStack Start site follows the same rule", () => {
    const pkg = { [`${at}/package.json`]: "{}" };
    expect(isManagedSite({ ...pkg, [`${at}/src/api.ts`]: "" }, tanstackStart, at)).toBe(true);
    expect(isManagedSite({ ...pkg, [`${at}/app/routes/index.tsx`]: "" }, tanstackStart, at)).toBe(
      false,
    );
  });
  test("a leading ./ or a trailing slash on the path makes no difference", () => {
    const hand = { "web/package.json": "{}", "web/app/root.tsx": "" };
    expect(isManagedSite(hand, reactRouter, "./web/")).toBe(false);
    expect(
      isManagedSite({ "web/package.json": "{}", "web/src/a.ts": "" }, reactRouter, "./web/"),
    ).toBe(true);
  });
});

describe("a new site's look", () => {
  const withSite = (app: string, kind: string) => {
    const g = emptyGraph(app);
    g.nodes.push({
      id: "web",
      kind,
      name: "Web",
      managed: true,
      position: { x: 0, y: 0 },
      props: { path: "packages/web" },
    });
    return g;
  };

  test("is dealt from the stack's subject, and the site is still a managed, blank site", () => {
    const files = projectFiles(withSite("crumb-bakery", "aws.StaticSite"));
    const site = Object.fromEntries(
      Object.entries(files)
        .filter(([p]) => p.startsWith("packages/web/"))
        .map(([p, t]) => [p.slice("packages/web/".length), t]),
    );
    expect(lookOf(site["src/theme.css"])).toBe(
      dealLooks(lookSubject("crumb-bakery", "Web"))[0]!.id,
    );
    expect(lookOf(site["src/theme.css"])).toBe("crumb");
    expect(fontPackagesIn(site["src/main.tsx"])).toContain(
      "@fontsource-variable/bricolage-grotesque",
    );
    // The generated client and contract are still written, so the designer still manages the site.
    expect(site["src/contract.ts"]).toBeDefined();
    expect(isManagedSite(files, reactVite, "packages/web")).toBe(true);
    // The page is the starter's own, so the plan step still runs for the first page.
    const page = reactVite.ai.context.at(-1)!;
    expect(site[page]).toBe(reactVite.files[page]);
  });

  test("an existing site keeps the look it has", () => {
    const g = withSite("crumb-bakery", "aws.StaticSite");
    const first = projectFiles(g);
    const mine = { ...first, "packages/web/src/theme.css": "/* look: midnight */" };
    expect(projectFiles(g, mine)["packages/web/src/theme.css"]).toBe("/* look: midnight */");
  });
});
