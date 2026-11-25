import { describe, expect, test } from "bun:test";
import { emptyGraph, type Graph, makeEdge } from "@ezzo-low/graph";
import { emitFile, parse, patch } from "@ezzo-low/sync";

const node = (
  id: string,
  kind: string,
  name: string,
  props: Record<string, unknown> = {},
  extra = {},
) => ({
  id,
  kind,
  name,
  props,
  position: { x: 0, y: 0 },
  managed: true,
  ...extra,
});

/** A function that links an S3 bucket from the Pulumi aws provider. */
const linked = (link?: Graph["nodes"][number]["link"]): Graph => ({
  ...emptyGraph("x"),
  nodes: [
    node("fn", "aws.Function", "Upload", { handler: "packages/functions/src/upload.handler" }),
    node("b1", "pulumi:aws.s3.BucketV2", "Files", { forceDestroy: true }, link ? { link } : {}),
  ],
  edges: [makeEdge({ kind: "link", from: "fn", to: "b1", props: {} })],
});

describe("linking a Pulumi resource to a function", () => {
  test("writes an sst.Linkable beside the resource, and the function links that instead of the resource", () => {
    const code = emitFile(linked());
    expect(code).toContain(
      '// @low:linkable b1\nexport const filesLink = new sst.Linkable("Files", {',
    );
    expect(code).toContain("properties: {\n    id: files.id,\n  },");
    // The resource comes first, then its Linkable, then the function that links it.
    expect(code.indexOf("new aws.s3.BucketV2")).toBeLessThan(code.indexOf("new sst.Linkable"));
    expect(code.indexOf("new sst.Linkable")).toBeLessThan(code.indexOf("new sst.aws.Function"));
    expect(code).toContain("link: [filesLink]");
    expect(code).not.toContain("link: [files]");
  });

  test("exposes the chosen outputs, and keeps what the person wrote in include", () => {
    const include = '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn] })]';
    const code = emitFile(linked({ outputs: ["bucket", "arn"], include }));
    expect(code).toContain("bucket: files.bucket,");
    expect(code).toContain("arn: files.arn,");
    expect(code).toContain(`include: ${include},`);
    const back = parse(code, emptyGraph("x")).graph;
    expect(back.nodes.find((n) => n.id === "b1")?.link).toEqual({
      outputs: ["bucket", "arn"],
      include,
    });
  });

  test("until there is an include it says where to add one, and never offers a wildcard", () => {
    const code = emitFile(linked());
    expect(code).toContain(
      "A linked function gets no permissions to this resource until you add them here",
    );
    expect(code).not.toContain('"*"');
    expect(code).not.toContain("'*'");
    // Only a comment mentions include: no line of code sets it.
    expect(
      code.split("\n").filter((l) => !l.trim().startsWith("//") && /\binclude:/.test(l)),
    ).toEqual([]);
  });

  test("reads back as the same graph, and writing it again changes nothing", () => {
    const g = linked({ outputs: ["id", "arn"] });
    const code = emitFile(g);
    const back = parse(code, g).graph;
    expect(back.nodes.map((n) => n.kind)).toEqual(
      ["pulumi:aws.s3.BucketV2", "aws.Function"].sort().reverse(),
    );
    expect(back.edges).toHaveLength(1);
    expect(back.edges[0]).toMatchObject({ kind: "link" });
    const from = back.nodes.find((n) => n.id === back.edges[0]!.from);
    const to = back.nodes.find((n) => n.id === back.edges[0]!.to);
    expect([from?.kind, to?.kind]).toEqual(["aws.Function", "pulumi:aws.s3.BucketV2"]);
    expect(emitFile(back)).toBe(code);
  });

  test("a patch changes the resource and keeps the person's code around it", () => {
    const before = `// my notes\nconst keep = 1;\n\n${emitFile(linked())}\nconsole.log(keep);\n`;
    const g = parse(before, emptyGraph("x")).graph;
    g.nodes.find((n) => n.id === "b1")!.link = { outputs: ["id", "arn"] };
    const after = patch(before, g);
    expect(after).toContain("arn: files.arn,");
    expect(after).toContain("// my notes\nconst keep = 1;");
    expect(after).toContain("console.log(keep);");
  });

  test("removing the link removes the sst.Linkable and the function's link, and nothing else", () => {
    const code = emitFile(linked());
    const g = parse(code, emptyGraph("x")).graph;
    g.edges = [];
    const after = patch(code, g);
    expect(after).not.toContain("sst.Linkable");
    expect(after).not.toContain("link: [");
    expect(after).toContain("new aws.s3.BucketV2");
    expect(after).toContain("new sst.aws.Function");
  });

  test("a Linkable the person edited into another shape, or wrote by hand, is locked code and kept as it is", () => {
    const base = emitFile(linked());
    const edits: [string, string][] = [
      ["properties: {\n    id: files.id,\n  },", "properties: { id: files.id, extra: 5 },"],
      ["properties: {\n    id: files.id,\n  },", "properties: { id: other.id },"],
      ['new sst.Linkable("Files", {', 'new sst.Linkable("Renamed", {'],
    ];
    for (const [from, to] of edits) {
      const code = base.replace(from, to);
      expect(code).not.toBe(base);
      const g = parse(code, emptyGraph("x")).graph;
      const custom = g.nodes.find((n) => !n.managed);
      expect(custom?.source).toContain("sst.Linkable");
      expect(g.nodes.find((n) => n.id === "b1")?.link).toBeUndefined();
      // A patch from this graph leaves the statement alone.
      expect(patch(code, g)).toContain(to);
    }
    // A hand-written one with no tag is never read.
    const hand = 'const x = new sst.Linkable("X", { properties: { a: 1 } });\n';
    const g2 = parse(hand, emptyGraph("x")).graph;
    expect(g2.nodes[0]).toMatchObject({ kind: "custom", managed: false });
    expect(patch(hand, g2)).toBe(hand);
  });

  test("a resource nothing links to gets no sst.Linkable", () => {
    const g = linked();
    g.edges = [];
    expect(emitFile(g)).not.toContain("sst.Linkable");
  });

  test("only AWS Pulumi resources get one: Cloudflare's, random's and vercel's do not", () => {
    for (const kind of [
      "pulumi:cloudflare.Record",
      "pulumi:random.RandomPassword",
      "pulumi:vercel.Project",
    ]) {
      const g = linked();
      g.nodes[1] = node("b1", kind, "Thing", {});
      expect(emitFile(g)).not.toContain("sst.Linkable");
    }
  });

  test("a resource with its own variable name is linked under it", () => {
    const g = linked();
    g.nodes[1] = node("b1", "pulumi:aws.s3.BucketV2", "Files", {}, { varName: "myBucket" });
    const code = emitFile(g);
    expect(code).toContain("export const myBucketLink = new sst.Linkable");
    expect(code).toContain("id: myBucket.id,");
    expect(code).toContain("link: [myBucketLink]");
    expect(emitFile(parse(code, g).graph)).toBe(code);
  });
});

describe("an sst.Linkable that is already there as the person's code", () => {
  test("is the one a function links, and the designer writes no second one (SST refuses two with a name)", () => {
    // The Linkable sits above its resource, so it cannot be read as the designer's and stays locked.
    const code = [
      '// @low:linkable b1\nexport const filesLink = new sst.Linkable("Files", {\n  properties: { id: files.id },\n});',
      '// @low:node b1\nexport const files = new aws.s3.BucketV2("Files", {});',
      '// @low:node fn\nexport const upload = new sst.aws.Function("Upload", {\n  handler: "a.b",\n  link: [filesLink],\n});',
      "",
    ].join("\n\n");
    const g = parse(code, emptyGraph("x")).graph;
    const locked = g.nodes.find((n) => !n.managed);
    expect(locked?.source).toContain("sst.Linkable");
    // The canvas links the function to the resource; the code must not gain a second Linkable.
    g.edges = [makeEdge({ kind: "link", from: "fn", to: "b1", props: {} })];
    const out = patch(code, g);
    expect(out.match(/new sst\.Linkable\(/g)).toHaveLength(1);
    expect(out).toContain("link: [filesLink]");
    // And the same from scratch: nothing new is written beside the person's.
    expect(emitFile(g).match(/new sst\.Linkable\(/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
