import { describe, expect, test } from "bun:test";
import { PROVIDER_REGISTRY } from "@ezzo-low/catalog";
import { emptyGraph, type Graph, normalize } from "@ezzo-low/graph";
import { emitConfig, emitFile, parse, patch, providersOf } from "@ezzo-low/sync";

const resource = (
  id: string,
  ctor: string,
  name: string,
  props: Record<string, unknown> = {},
): Graph["nodes"][number] => ({
  id,
  kind: `pulumi:${ctor}`,
  name,
  props,
  position: { x: 0, y: 0 },
  managed: true,
});

const table = {
  billingMode: "PAY_PER_REQUEST",
  hashKey: "id",
  attributes: [{ name: "id", type: "S" }],
  tags: { team: "orders" },
  ttl: { enabled: true, attributeName: "expires" },
  deletionProtectionEnabled: false,
  retries: 3,
  note: null,
};

const graphWith = (...nodes: Graph["nodes"]): Graph => ({ ...emptyGraph("x"), nodes });

describe("a Pulumi resource added on the canvas", () => {
  test("is written as a plain constructor call, tagged so the designer finds it again", () => {
    const code = emitFile(graphWith(resource("p1", "aws.dynamodb.Table", "Orders", table)));
    expect(code).toContain(
      '// @low:node p1\nexport const orders = new aws.dynamodb.Table("Orders", {',
    );
    expect(code).toContain('billingMode: "PAY_PER_REQUEST"');
    expect(code).toContain("attributes: [");
    expect(code).toContain("note: null");
    // No SST wrapper: it is Pulumi's own class.
    expect(code).not.toContain("sst.");
  });

  test("reads back as the same node, and writing it again changes nothing", () => {
    const g = graphWith(resource("p1", "aws.dynamodb.Table", "Orders", table));
    const code = emitFile(g);
    const back = parse(code, g).graph;
    expect(back.nodes).toHaveLength(1);
    expect(back.nodes[0]).toMatchObject({
      id: "p1",
      kind: "pulumi:aws.dynamodb.Table",
      name: "Orders",
      managed: true,
      props: table,
    });
    expect(emitFile(back)).toBe(code);
    expect(normalize(back).nodes[0]?.props).toEqual(table);
  });

  test("a change to its arguments rewrites that statement and nothing around it", () => {
    const before = [
      "// my notes, kept",
      'const keep = "hello";',
      "",
      emitFile(
        graphWith(resource("p1", "aws.s3.BucketV2", "Files", { forceDestroy: false })),
      ).trimEnd(),
      "",
      "console.log(keep); // after",
      "",
    ].join("\n");
    const g = parse(before, emptyGraph("x")).graph;
    g.nodes.find((n) => n.id === "p1")!.props = { forceDestroy: true };
    const after = patch(before, g);
    expect(after).toContain("forceDestroy: true");
    expect(after).toContain('// my notes, kept\nconst keep = "hello";');
    expect(after).toContain("console.log(keep); // after");
    expect(after.replace("forceDestroy: true", "forceDestroy: false")).toBe(before);
  });

  test("removing it from the canvas removes its statement", () => {
    const g = graphWith(resource("p1", "aws.s3.BucketV2", "Files"));
    const code = emitFile(g);
    const parsed = parse(code, g).graph;
    parsed.nodes = [];
    expect(patch(code, parsed)).not.toContain("BucketV2");
  });

  test("keeps a variable name that code chose, when it differs from the one derived from the name", () => {
    const code = `// @low:node p1\nexport const myTable = new aws.dynamodb.Table("Orders", { hashKey: "id" });\n`;
    const g = parse(code, emptyGraph("x")).graph;
    expect(g.nodes[0]?.varName).toBe("myTable");
    expect(emitFile(g)).toBe(code.replace('{ hashKey: "id" }', '{\n  hashKey: "id",\n}'));
  });
});

describe("what stays locked", () => {
  const locked = (code: string) => {
    const g = parse(code, emptyGraph("x")).graph;
    return { g, code, node: g.nodes[0] };
  };

  test("hand-written Pulumi, with no tag from the designer, is untouched, comments and all", () => {
    const code = `// retention is deliberate\nconst t = new aws.dynamodb.Table("T", {\n  hashKey: "id", // primary key\n});\n`;
    const { g, node } = locked(code);
    expect(node?.managed).toBe(false);
    expect(node?.kind).toBe("custom");
    // A change elsewhere in the file leaves it byte for byte alone.
    g.nodes.push(resource("p9", "aws.s3.BucketV2", "Files"));
    const after = patch(code, g);
    expect(after.startsWith(code.trimEnd())).toBe(true);
    expect(after).toContain("// primary key");
  });

  test("a designer-tagged resource that now uses another variable becomes locked, not mangled", () => {
    const code = `// @low:node p1\nexport const policy = new aws.s3.BucketPolicy("P", { bucket: files.id });\n`;
    const { node } = locked(code);
    expect(node?.managed).toBe(false);
    expect(node?.source).toContain("files.id");
  });

  test("a spread, a call or a template in the arguments locks it", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the code being parsed
    for (const args of ["{ ...base }", "{ name: `a-${x}` }", "{ name: lower(x) }", "makeArgs()"]) {
      const { node } = locked(
        `// @low:node p1\nexport const r = new aws.s3.BucketV2("R", ${args});\n`,
      );
      expect(node?.managed).toBe(false);
    }
  });

  test("a provider SST does not ship is never editable, even with the tag", () => {
    for (const ctor of [
      "stripe.Product",
      "github.Repository",
      "pulumi.StackReference",
      "awsx.Vpc",
      "Table",
    ]) {
      const { node } = locked(`// @low:node p1\nexport const r = new ${ctor}("R", { a: 1 });\n`);
      expect(node?.managed).toBe(false);
    }
  });

  test("an SST component keeps meaning what it meant", () => {
    const { node } = locked(`// @low:node p1\nexport const r = new sst.aws.Bucket("R");\n`);
    expect(node).toMatchObject({ kind: "aws.Bucket", managed: true });
  });
});

describe("the clouds it needs credentials for", () => {
  test("an AWS resource needs AWS and a Cloudflare one needs Cloudflare, whatever else is on the stack", () => {
    const aws = graphWith(resource("p1", "aws.s3.BucketV2", "Files"));
    expect(providersOf({ ...aws, app: { ...aws.app, home: "aws" } })).toEqual(["aws"]);
    const cf = graphWith(resource("p1", "cloudflare.Record", "Dns"));
    expect(providersOf({ ...cf, app: { ...cf.app, home: "aws" } })).toEqual(["aws", "cloudflare"]);
    expect(emitConfig({ ...cf, app: { ...cf.app, home: "aws" } })).toContain("cloudflare: {}");
  });
});

describe("providers that need a version", () => {
  const onRandom = (kind: string, props: Record<string, unknown> = {}) => ({
    ...emptyGraph("x"),
    app: { name: "x", region: "eu-west-1", home: "aws" as const },
    nodes: [resource("p1", kind.replace("pulumi:", ""), "Thing", props)],
  });

  test("a random, tls or vercel resource is editable and round-trips (it used to turn into locked code)", () => {
    for (const [ctor, props] of [
      ["random.RandomPassword", { length: 16, special: false }],
      ["tls.PrivateKey", { algorithm: "ED25519" }],
      ["vercel.Project", { name: "site" }],
    ] as const) {
      const g = graphWith(resource("p1", ctor, "Thing", props));
      const code = emitFile(g);
      const back = parse(code, g).graph;
      expect(back.nodes[0]).toMatchObject({ kind: `pulumi:${ctor}`, managed: true, props });
      expect(emitFile(back)).toBe(code);
    }
  });

  test("sst.config pins them to a version, because SST refuses one without (seen with sst install)", () => {
    const config = emitConfig(onRandom("pulumi:random.RandomPassword"));
    expect(config).toContain(`random: "${PROVIDER_REGISTRY.random.version}"`);
    expect(config).not.toContain("random: {}");
    expect(emitConfig(onRandom("pulumi:vercel.Project"))).toContain(
      `vercel: "${PROVIDER_REGISTRY.vercel.version}"`,
    );
    // SST's own providers need none.
    expect(emitConfig(onRandom("pulumi:aws.s3.BucketV2"))).toContain("aws: { region:");
    expect(emitConfig(onRandom("pulumi:cloudflare.Record"))).toContain("cloudflare: {}");
  });

  test("the providers of a stack are listed once, in a fixed order, whatever the order of its nodes", () => {
    const g = graphWith(
      resource("a", "vercel.Project", "Site"),
      resource("b", "random.RandomPassword", "Pw"),
      resource("c", "aws.s3.BucketV2", "Files"),
      resource("d", "random.RandomId", "Id"),
    );
    expect(providersOf({ ...g, app: { ...g.app, home: "aws" } })).toEqual([
      "aws",
      "random",
      "vercel",
    ]);
  });
});

describe("a Pulumi resource with nothing set yet", () => {
  test("is still written with its argument object, so a missing required value is named by the compiler", () => {
    const g = graphWith(resource("p1", "random.RandomPassword", "Pw"));
    const code = emitFile(g);
    expect(code).toContain('new random.RandomPassword("Pw", {})');
    // It reads back as the same node, and writing it again changes nothing.
    const back = parse(code, g).graph;
    expect(back.nodes[0]).toMatchObject({
      kind: "pulumi:random.RandomPassword",
      managed: true,
      props: {},
    });
    expect(emitFile(back)).toBe(code);
  });

  test("a statement written without arguments by hand still reads, and is written with them", () => {
    const code = '// @low:node p1\nexport const pw = new random.RandomPassword("Pw");\n';
    const g = parse(code, emptyGraph("x")).graph;
    expect(g.nodes[0]).toMatchObject({ managed: true, props: {} });
    expect(emitFile(g)).toContain('new random.RandomPassword("Pw", {})');
  });

  test("an SST component with no props is written as before, without an argument object", () => {
    const g = {
      ...emptyGraph("x"),
      nodes: [
        {
          id: "b",
          kind: "aws.Bucket",
          name: "Files",
          props: {},
          position: { x: 0, y: 0 },
          managed: true,
        },
      ],
    };
    expect(emitFile(g)).toContain('new sst.aws.Bucket("Files");');
  });
});
