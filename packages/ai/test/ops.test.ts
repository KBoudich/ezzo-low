import { describe, expect, test } from "bun:test";
import { emptyGraph } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { emitFile, parse } from "@ezzo-low/sync";
import { cases } from "../scripts/cases";
import {
  applyOps,
  askForOps,
  describeChange,
  layout,
  opsJsonSchema,
  placeNew,
  systemPrompt,
  userPrompt,
} from "../src";

const empty = emptyGraph("t");

// What a good model answer for the "todo-api" case looks like.
const todoOps = [
  { op: "addNode", kind: "aws.ApiGatewayV2", name: "Api" },
  {
    op: "addNode",
    kind: "aws.Dynamo",
    name: "Todos",
    props: { fields: { todoId: "string" }, primaryIndex: { hashKey: "todoId" } },
  },
  {
    op: "addNode",
    kind: "aws.Function",
    name: "CreateTodo",
    props: { handler: "packages/functions/src/create-todo.handler" },
  },
  {
    op: "addNode",
    kind: "aws.Function",
    name: "ListTodos",
    props: { handler: "packages/functions/src/list-todos.handler" },
  },
  {
    op: "addNode",
    kind: "aws.Function",
    name: "DeleteTodo",
    props: { handler: "packages/functions/src/delete-todo.handler" },
  },
  { op: "connect", from: "Api", to: "CreateTodo", route: "POST /todos" },
  { op: "connect", from: "Api", to: "ListTodos", route: "GET /todos" },
  { op: "connect", from: "Api", to: "DeleteTodo", route: "DELETE /todos/{id}" },
  { op: "connect", from: "CreateTodo", to: "Todos" },
  { op: "connect", from: "ListTodos", to: "Todos" },
  { op: "connect", from: "DeleteTodo", to: "Todos" },
];

describe("applying model operations", () => {
  test("a good answer builds a graph that passes the case check and round-trips through code", () => {
    const r = applyOps(empty, todoOps);
    expect(r.errors).toEqual([]);
    expect(cases.find((c) => c.id === "todo-api")!.check(r.graph)).toEqual([]);
    const code = emitFile(layout(r.graph));
    expect(code).toContain('api.route("DELETE /todos/{id}", deleteTodo.arn);');
    expect(parse(code, r.graph).graph.edges).toHaveLength(6);
  });

  test("edits to an existing canvas touch only what was asked", () => {
    const r = applyOps(sample, [
      {
        op: "addNode",
        kind: "aws.Function",
        name: "GetOrder",
        props: { handler: "packages/functions/src/get-order.handler" },
      },
      { op: "connect", from: "Api", to: "GetOrder", route: "GET /orders/{id}" },
      { op: "connect", from: "GetOrder", to: "Orders" },
      { op: "setProp", name: "CreateOrder", prop: "memory", value: "1024 MB" },
      { op: "disconnect", from: "CreateOrder", to: "Receipts" },
    ]);
    expect(r.errors).toEqual([]);
    expect(cases.find((c) => c.id === "edit-existing")!.check(r.graph)).toEqual([]);
  });

  test("bad operations are rejected with messages a model can act on, and good ones still apply", () => {
    const r = applyOps(sample, [
      { op: "addNode", kind: "aws.Lambda", name: "X" },
      { op: "addNode", kind: "aws.Function", name: "bad name" },
      { op: "addNode", kind: "aws.Bucket", name: "Receipts" },
      { op: "addNode", kind: "aws.Bucket", name: "Logs", props: { colour: "blue" } },
      { op: "connect", from: "Receipts", to: "Fulfilment" },
      { op: "connect", from: "Api", to: "Fulfil" },
      { op: "connect", from: "Api", to: "Ghost", route: "GET /x" },
      { op: "setProp", name: "CreateOrder", prop: "transform", value: {} },
      { op: "launchMissiles" },
      { op: "addNode", kind: "aws.Bucket", name: "Exports" },
    ]);
    expect(r.applied).toBe(1);
    expect(r.graph.nodes.some((n) => n.name === "Exports")).toBe(true);
    expect(r.errors).toHaveLength(9);
    expect(r.errors[0]).toContain('unknown kind "aws.Lambda"');
    expect(r.errors[2]).toContain("already exists");
    expect(r.errors[3]).toContain('no prop "colour"');
    expect(r.errors[4]).toContain("through a function");
    expect(r.errors[5]).toContain("needs a route");
  });

  test("the start graph is never mutated", () => {
    const before = JSON.stringify(sample);
    applyOps(sample, [{ op: "removeNode", name: "Nightly" }]);
    expect(JSON.stringify(sample)).toBe(before);
  });
});

describe("prompt", () => {
  test("stays small and describes the canvas by name", () => {
    const sys = systemPrompt();
    expect(sys.length).toBeLessThan(6000);
    expect(sys).toContain("aws.Queue");
    const user = userPrompt(sample, "x");
    expect(user).toContain("- Api -> CreateOrder (route POST /orders)");
    expect(JSON.stringify(opsJsonSchema)).toContain("removeNode");
  });
});

describe("model client", () => {
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const toolCall = {
    choices: [
      {
        message: {
          tool_calls: [{ function: { arguments: JSON.stringify({ operations: todoOps }) } }],
        },
      },
    ],
  };

  test("returns the operations from the tool call", async () => {
    const r = await askForOps({
      apiKey: "k",
      model: "m",
      user: "u",
      fetch: (async () => reply(toolCall)) as unknown as typeof fetch,
    });
    expect(applyOps(empty, r.operations).errors).toEqual([]);
  });

  test("falls back to tool_choice auto when a model refuses a forced tool call", async () => {
    const choices: unknown[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      choices.push(body.tool_choice);
      return body.tool_choice === "auto"
        ? reply(toolCall)
        : reply({ error: 'tool_choice: type "tool" is not supported' }, 400);
    }) as unknown as typeof fetch;
    const r = await askForOps({ apiKey: "k", model: "m", user: "u", fetch: fake });
    expect(choices).toHaveLength(2);
    expect(choices[1]).toBe("auto");
    expect(Array.isArray(r.operations)).toBe(true);
  });

  test("a reply without a tool call yields no operations instead of throwing", async () => {
    const fake = (async () =>
      reply({ choices: [{ message: { content: "Sure!" } }] })) as unknown as typeof fetch;
    const r = await askForOps({ apiKey: "k", model: "m", user: "u", fetch: fake });
    expect(r.operations).toBeUndefined();
    expect(r.raw).toContain("Sure!");
  });
});

describe("frontends and placement", () => {
  test("a frontend gets its folder from the template and connects to the API by URL", () => {
    const r = applyOps(sample, [
      { op: "addNode", kind: "aws.Astro", name: "Web" },
      { op: "addNode", kind: "aws.StaticSite", name: "AdminPanel" },
      { op: "connect", from: "Web", to: "Api" },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.graph.nodes.find((n) => n.name === "Web")?.props).toEqual({ path: "packages/web" });
    expect(r.graph.nodes.find((n) => n.name === "AdminPanel")?.props).toEqual({
      path: "packages/admin-panel",
      build: { command: "npm run build", output: "dist" },
    });
    expect(r.graph.edges.some((e) => e.kind === "url" && e.to === "n1")).toBe(true);
  });

  test("new components are placed beside what they connect to and nothing existing moves", () => {
    const r = applyOps(sample, [
      {
        op: "addNode",
        kind: "aws.Function",
        name: "GetOrder",
        props: { handler: "packages/functions/src/get-order.handler" },
      },
      { op: "connect", from: "Api", to: "GetOrder", route: "GET /orders/{id}" },
      { op: "addNode", kind: "aws.Bucket", name: "Loose" },
    ]);
    const placed = placeNew(sample, r.graph);
    for (const n of sample.nodes) {
      expect(placed.nodes.find((x) => x.id === n.id)?.position).toEqual(n.position);
    }
    const api = sample.nodes.find((n) => n.name === "Api")!.position;
    expect(placed.nodes.find((n) => n.name === "GetOrder")!.position.x).toBe(api.x + 260);
    const positions = placed.nodes.map((n) => `${n.position.x},${n.position.y}`);
    expect(new Set(positions).size).toBe(positions.length);
  });
});

test("a proposed change is described in plain words", () => {
  const r = applyOps(sample, [
    { op: "addNode", kind: "aws.Astro", name: "Web" },
    { op: "connect", from: "Web", to: "Api" },
    { op: "setProp", name: "CreateOrder", prop: "memory", value: "1024 MB" },
    { op: "disconnect", from: "CreateOrder", to: "Receipts" },
    { op: "removeNode", name: "Nightly" },
  ]);
  expect(describeChange(sample, r.graph)).toEqual([
    'CreateOrder: set memory to "1024 MB"',
    'Add Astro "Web"',
    'Remove "Nightly"',
    "Connect: Web calls Api",
    "Disconnect: CreateOrder from Receipts",
  ]);
});

describe("required props and conversation", () => {
  test("a database with no VPC is reported as unfinished, and is complete once connected", () => {
    const first = applyOps(empty, [{ op: "addNode", kind: "aws.Postgres", name: "Db" }]);
    expect(first.errors).toEqual([]);
    expect(first.incomplete).toEqual(["Db (aws.Postgres) needs vpc: connect it to a aws.Vpc"]);
    const done = applyOps(empty, [
      { op: "addNode", kind: "aws.Postgres", name: "Db" },
      { op: "addNode", kind: "aws.Vpc", name: "Network" },
      { op: "connect", from: "Db", to: "Network" },
    ]);
    expect(done.incomplete).toEqual([]);
    expect(done.graph.edges[0]).toMatchObject({ kind: "ref", props: { prop: "vpc" } });
  });

  test("a reference prop cannot be set as a value", () => {
    const r = applyOps(empty, [
      { op: "addNode", kind: "aws.Postgres", name: "Db", props: { vpc: {} } },
    ]);
    expect(r.errors[0]).toContain('vpc must be set with "connect"');
  });

  test("things that were already unfinished are not blamed on the new change", () => {
    const start = applyOps(empty, [{ op: "addNode", kind: "aws.Postgres", name: "Db" }]).graph;
    expect(
      applyOps(start, [{ op: "addNode", kind: "aws.Bucket", name: "Files" }]).incomplete,
    ).toEqual([]);
  });

  test("earlier requests are shown to the model, most recent last", () => {
    const text = userPrompt(sample, "make it run at 2am", [
      { request: "add a nightly cleanup", summary: ['Add Cron "Nightly"'] },
    ]);
    expect(text).toContain('You asked: add a nightly cleanup\n  Done: Add Cron "Nightly"');
    expect(text.indexOf("Earlier in this conversation")).toBeLessThan(
      text.indexOf("Current canvas"),
    );
  });
});

test("connecting a site to a sign-in server keeps its API connection", () => {
  const g = emptyGraph("t");
  const r = applyOps(g, [
    { op: "addNode", kind: "aws.ApiGatewayV2", name: "Api" },
    {
      op: "addNode",
      kind: "aws.Auth",
      name: "Auth",
      props: { issuer: "packages/auth/src/issuer.handler" },
    },
    { op: "addNode", kind: "aws.StaticSite", name: "Web", props: { path: "packages/web" } },
    { op: "connect", from: "Web", to: "Api" },
    { op: "connect", from: "Web", to: "Auth" },
  ]);
  expect(r.errors).toEqual([]);
  const targets = r.graph.edges
    .filter((e) => e.kind === "url")
    .map((e) => r.graph.nodes.find((n) => n.id === e.to)?.name);
  expect(targets.sort()).toEqual(["Api", "Auth"]);
});

test("an API called by a site that signs in gets explicit CORS for the Authorization header, once", () => {
  const ops = [
    { op: "addNode", kind: "aws.ApiGatewayV2", name: "Api" },
    {
      op: "addNode",
      kind: "aws.Auth",
      name: "Auth",
      props: { issuer: "packages/auth/src/issuer.handler" },
    },
    { op: "addNode", kind: "aws.StaticSite", name: "Web", props: { path: "packages/web" } },
    { op: "connect", from: "Web", to: "Api" },
    { op: "connect", from: "Web", to: "Auth" },
  ];
  const r = applyOps(emptyGraph("t"), ops);
  const api = r.graph.nodes.find((x) => x.name === "Api")!;
  expect((api.props.cors as { allowHeaders: string[] }).allowHeaders).toContain("authorization");
  // CORS the person set is left alone.
  const own = applyOps(emptyGraph("t"), [
    { op: "addNode", kind: "aws.ApiGatewayV2", name: "Api", props: { cors: false } },
    ...ops.slice(1),
  ]);
  expect(own.graph.nodes.find((x) => x.name === "Api")!.props.cors).toBe(false);
});

test("a refused connection says what to do instead", () => {
  const r = applyOps(emptyGraph("t"), [
    { op: "addNode", kind: "aws.ApiGatewayV2", name: "Api" },
    { op: "addNode", kind: "aws.Bucket", name: "Files" },
    {
      op: "addNode",
      kind: "aws.Function",
      name: "Up",
      props: { handler: "packages/functions/src/up.handler" },
    },
    { op: "connect", from: "Api", to: "Files" },
    { op: "connect", from: "Files", to: "Api" },
  ]);
  expect(r.errors[0]).toContain("ApiGatewayV2 reaches Bucket through a function");
  // Nothing sensible leads from a bucket to an API: just say no.
  expect(r.errors[1]).toContain("Bucket cannot connect to ApiGatewayV2.");
});

test("a component that the person's own code uses cannot be removed by the assistant", () => {
  const g = emptyGraph("t");
  g.nodes.push(
    {
      id: "n1",
      kind: "aws.Bucket",
      name: "Files",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
    {
      id: "custom:note",
      kind: "custom",
      name: "note",
      varName: "note",
      props: {},
      position: { x: 0, y: 0 },
      managed: false,
      source: 'export const note = new aws.s3.BucketObject("Note", { bucket: files.name });',
    },
  );
  const r = applyOps(g, [{ op: "removeNode", name: "Files" }]);
  expect(r.errors[0]).toContain("used by custom code");
  expect(r.graph.nodes.map((n) => n.name)).toEqual(["Files", "note"]);
});

describe("Pulumi resources are the person's to add and edit", () => {
  test("the assistant cannot add one, or set arguments on one the person added", () => {
    const withTable = structuredClone(sample);
    withTable.nodes.push({
      id: "p1",
      kind: "pulumi:aws.dynamodb.Table",
      name: "Audit",
      props: { hashKey: "id" },
      position: { x: 0, y: 0 },
      managed: true,
    });
    const added = applyOps(sample, [
      { op: "addNode", kind: "pulumi:aws.iam.Role", name: "Admin", props: {} },
    ]);
    expect(added.errors.join(" ")).toContain("unknown kind");
    expect(added.graph.nodes.some((n) => n.name === "Admin")).toBe(false);
    const edited = applyOps(withTable, [
      { op: "setProp", name: "Audit", prop: "hashKey", value: "x" },
    ]);
    expect(edited.errors.join(" ")).toContain("no settable prop");
    expect(edited.graph.nodes.find((n) => n.name === "Audit")?.props).toEqual({ hashKey: "id" });
  });
});

describe("the assistant and linked Pulumi resources", () => {
  const withBucket = () => {
    const g = structuredClone(sample);
    g.nodes.push({
      id: "p1",
      kind: "pulumi:aws.s3.BucketV2",
      name: "Audit",
      props: { forceDestroy: true },
      position: { x: 0, y: 0 },
      managed: true,
    });
    return g;
  };

  test("cannot link a function to one, from either side, so it never writes an sst.Linkable", () => {
    for (const op of [
      { op: "connect", from: "CreateOrder", to: "Audit" },
      { op: "connect", from: "Audit", to: "CreateOrder" },
    ] as const) {
      const r = applyOps(withBucket(), [op]);
      expect(r.errors.join(" ")).toContain("Pulumi resource");
      expect(r.graph.edges.length).toBe(sample.edges.length);
    }
  });

  test("cannot remove one, and the link and arguments it holds stay", () => {
    const g = withBucket();
    g.edges.push({ id: "e-link", kind: "link", from: "n2", to: "p1", props: {} });
    const r = applyOps(g, [{ op: "removeNode", name: "Audit" }]);
    expect(r.errors.join(" ")).toContain("Pulumi resource");
    expect(r.graph.nodes.some((n) => n.name === "Audit")).toBe(true);
    expect(r.graph.edges.some((e) => e.id === "e-link")).toBe(true);
  });

  test("still removes and connects SST components as before", () => {
    const r = applyOps(structuredClone(sample), [{ op: "removeNode", name: "Nightly" }]);
    expect(r.errors).toEqual([]);
  });
});

describe("proposing the permissions of a linked Pulumi resource", () => {
  const linkedBucket = () => {
    const g = structuredClone(sample);
    g.nodes.push({
      id: "p1",
      kind: "pulumi:aws.s3.BucketV2",
      name: "Audit",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    });
    g.edges.push({ id: "e-l", kind: "link", from: "n2", to: "p1", props: {} });
    return g;
  };
  const include = '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [audit.arn] })]';

  test("sets include on a resource a function is linked to, as a change the person reviews", () => {
    const r = applyOps(linkedBucket(), [{ op: "setInclude", name: "Audit", include }]);
    expect(r.errors).toEqual([]);
    expect(r.graph.nodes.find((n) => n.name === "Audit")?.link).toEqual({
      outputs: ["id"],
      include,
    });
    // The written code carries it, and the plain-words list names it.
    expect(emitFile(r.graph)).toContain(`include: ${include},`);
    expect(describeChange(linkedBucket(), r.graph).join(" ")).toContain(
      "Audit: let linked functions",
    );
  });

  test("keeps the outputs that were chosen, and writes what it rebuilt, not what it was given", () => {
    const g = linkedBucket();
    g.nodes.find((n) => n.name === "Audit")!.link = { outputs: ["id", "arn"] };
    const messy =
      "[ sst.aws.permission({ actions: ['s3:GetObject'], resources: [ audit.arn ], }) ]";
    const r = applyOps(g, [{ op: "setInclude", name: "Audit", include: messy }]);
    expect(r.errors).toEqual([]);
    expect(r.graph.nodes.find((n) => n.name === "Audit")?.link).toEqual({
      outputs: ["id", "arn"],
      include,
    });
  });

  test("refuses a wildcard, code in disguise, and a resource that nothing is linked to", () => {
    for (const bad of [
      '[sst.aws.permission({ actions: ["s3:*"], resources: [audit.arn] })]',
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: ["*"] })]',
      "[]); process.exit(1); ([",
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [other.arn] })]',
    ]) {
      const r = applyOps(linkedBucket(), [{ op: "setInclude", name: "Audit", include: bad }]);
      expect(r.errors.length).toBe(1);
      expect(r.graph.nodes.find((n) => n.name === "Audit")?.link).toBeUndefined();
    }
    const unlinked = linkedBucket();
    unlinked.edges = unlinked.edges.filter((e) => e.id !== "e-l");
    expect(
      applyOps(unlinked, [{ op: "setInclude", name: "Audit", include }]).errors.join(" "),
    ).toContain("not an AWS Pulumi resource that a function is linked to");
    // Not for an SST component either.
    expect(
      applyOps(structuredClone(sample), [{ op: "setInclude", name: "Orders", include }]).errors
        .length,
    ).toBe(1);
  });

  test("is part of the tool the model is given, with its shape described", () => {
    expect(opsJsonSchema.properties.operations.items.properties.op.enum).toContain("setInclude");
    expect(opsJsonSchema.properties.operations.items.properties.include.description).toContain(
      "no wildcards",
    );
  });
});
