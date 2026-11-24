import { describe, expect, test } from "bun:test";
import { customCodeUsing, emptyGraph, type Graph, renamed, varOf } from "../src";

const graph = (source: string): Graph => {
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
      source,
    },
  );
  return g;
};

describe("custom code that uses a component", () => {
  test("is found by the component's variable, not by a property of the same name", () => {
    const used = graph(
      'export const note = new aws.s3.BucketObject("Note", { bucket: files.name });',
    );
    const bucket = used.nodes[0]!;
    expect(customCodeUsing(used, bucket)).toEqual([
      {
        name: "note",
        line: 'export const note = new aws.s3.BucketObject("Note", { bucket: files.name });',
      },
    ]);
    // `x.files` and `filesystem` are not uses of `files`.
    const other = graph(
      'export const note = new aws.s3.BucketObject("Note", { bucket: x.files, k: filesystem });',
    );
    expect(customCodeUsing(other, other.nodes[0]!)).toEqual([]);
  });

  test("only managed components can be used, and a custom node does not use itself", () => {
    const g = graph("export const note = new X(files);");
    expect(customCodeUsing(g, g.nodes[1]!)).toEqual([]);
  });

  test("a rename keeps the variable when custom code uses it, and lets it follow the name otherwise", () => {
    const used = graph("export const note = new X(files.name);");
    const kept = renamed(used, used.nodes[0]!, "Uploads");
    expect(kept.name).toBe("Uploads");
    expect(varOf(kept)).toBe("files");
    const free = graph("export const note = new X(1);");
    const followed = renamed(free, free.nodes[0]!, "Uploads");
    expect(varOf(followed)).toBe("uploads");
  });
});
