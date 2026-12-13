import { describe, expect, test } from "bun:test";
import { fileChangesJsonSchema } from "../src/agent";
import { Op, opsJsonSchema } from "../src/ops";

// Some providers fill in only the properties a tool schema requires: OpenRouter's Wafer, serving DeepSeek v4.1
// flash, sent {path} with no contents (2026-12-13). These schemas must require the part that carries the change.

type Branch = { required: readonly string[]; properties?: { op?: { const: string } } };

/** Whether a value fits one of the `anyOf` branches (required keys present, `op` matching when the branch names one). */
const fits = (anyOf: readonly Branch[], value: Record<string, unknown>) =>
  anyOf.some(
    (b) =>
      b.required.every((k) => k in value) &&
      (b.properties?.op === undefined || b.properties.op.const === value.op),
  );

describe("file changes", () => {
  const anyOf = fileChangesJsonSchema.properties.files.items.anyOf;
  test("a path alone fits no shape; a path with contents or with edits does", () => {
    expect(fits(anyOf, { path: "src/App.tsx" })).toBe(false);
    expect(fits(anyOf, { path: "src/App.tsx", contents: "x" })).toBe(true);
    expect(fits(anyOf, { path: "src/App.tsx", edits: [] })).toBe(true);
  });
  test("every field a shape requires is a declared property", () => {
    const props = Object.keys(fileChangesJsonSchema.properties.files.items.properties);
    for (const b of anyOf) for (const k of b.required) expect(props).toContain(k);
  });
});

describe("canvas operations", () => {
  const items = opsJsonSchema.properties.operations.items;
  const anyOf = items.anyOf as readonly Branch[];
  test("there is one shape per operation", () => {
    expect(anyOf.map((b) => b.properties!.op!.const).sort()).toEqual(
      [...items.properties.op.enum].sort(),
    );
  });
  test("each shape requires what the operation's type requires", () => {
    for (const option of Op.options) {
      const name = option.shape.op.value;
      const needed = Object.entries(option.shape)
        .filter(([, field]) => !(field as { isOptional(): boolean }).isOptional())
        .map(([key]) => key);
      const branch = anyOf.find((b) => b.properties!.op!.const === name)!;
      for (const key of needed) expect(branch.required).toContain(key);
    }
  });
  test("an operation with nothing but its name fits no shape", () => {
    expect(fits(anyOf, { op: "addNode" })).toBe(false);
    expect(fits(anyOf, { op: "addNode", kind: "aws.Function", name: "Api" })).toBe(true);
    expect(fits(anyOf, { op: "connect", from: "A" })).toBe(false);
  });
});
