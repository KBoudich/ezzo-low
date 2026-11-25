import { describe, expect, test } from "bun:test";
import { emptyGraph, type Graph, makeEdge } from "@ezzo-low/graph";
import { emitFile, patch } from "@ezzo-low/sync";

const node = (id: string, kind: string, name: string, props: Record<string, unknown> = {}) => ({
  id,
  kind,
  name,
  props,
  position: { x: 0, y: 0 },
  managed: true,
});

/** The names of the exported constants, in the order the file declares them. */
const order = (code: string) => [...code.matchAll(/^export const (\w+)/gm)].map((m) => m[1]);

describe("a declaration comes before what uses it", () => {
  const start = (): Graph => ({
    ...emptyGraph("x"),
    nodes: [node("f", "aws.Function", "Fn", { handler: "a.b" })],
  });

  test("a bucket added after a function, then linked, ends up above the function (it used to end up below)", () => {
    const g = start();
    const one = emitFile(g);
    g.nodes.push(node("b", "aws.Bucket", "Files"));
    const two = patch(one, g);
    expect(order(two)).toEqual(["fn", "files"]);
    g.edges.push(makeEdge({ kind: "link", from: "f", to: "b", props: {} }));
    const three = patch(two, g);
    expect(order(three)).toEqual(["files", "fn"]);
    expect(three).toContain("link: [files]");
    // Writing it again changes nothing.
    expect(patch(three, g)).toBe(three);
  });

  test("a Pulumi resource added after a function and linked comes first, then its Linkable, then the function", () => {
    const g = start();
    const one = emitFile(g);
    g.nodes.push(node("p", "pulumi:aws.s3.BucketV2", "Files"));
    g.edges.push(makeEdge({ kind: "link", from: "f", to: "p", props: {} }));
    const two = patch(one, g);
    expect(order(two)).toEqual(["files", "filesLink", "fn"]);
    expect(patch(two, g)).toBe(two);
  });

  test("the person's own code and comments stay where they were, and the file stays well formed", () => {
    const g = start();
    const one = `// header comment\nconst keep = 1;\n\n${emitFile(g)}\nconsole.log(keep); // after\n`;
    g.nodes.push(node("b", "aws.Bucket", "Files"));
    g.edges.push(makeEdge({ kind: "link", from: "f", to: "b", props: {} }));
    const out = patch(one, g);
    expect(out.startsWith("// header comment\nconst keep = 1;\n\n")).toBe(true);
    expect(out).toContain("console.log(keep); // after");
    expect(order(out)).toEqual(["files", "fn"]);
    // Every statement is separated from the next by a blank line, and none runs into the next.
    expect(out).not.toMatch(/;export/);
    expect(out).not.toMatch(/\}\);\/\/ @low/);
  });

  test("a name inside a string or a comment is not a use, so nothing moves for it", () => {
    const g: Graph = {
      ...emptyGraph("x"),
      nodes: [
        node("f", "aws.Function", "Fn", { handler: "packages/functions/src/files.handler" }),
        node("b", "aws.Bucket", "Files"),
      ],
    };
    const code = emitFile(g);
    expect(order(code)).toEqual(["fn", "files"]);
    // The handler path mentions `files`; patching must not drag the bucket above the function for it.
    expect(order(patch(code, g))).toEqual(["fn", "files"]);
  });

  test("statements that mention each other do not hang it", () => {
    const code = [
      '// @low:node a\nexport const a = new sst.aws.Bucket("A", { transform: { x: b } });',
      '// @low:node b\nexport const b = new sst.aws.Bucket("B", { transform: { x: a } });',
      "",
    ].join("\n\n");
    const g: Graph = {
      ...emptyGraph("x"),
      nodes: [node("a", "aws.Bucket", "A"), node("b", "aws.Bucket", "B")],
    };
    const started = Date.now();
    patch(code, g);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
