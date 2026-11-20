import { describe, expect, test } from "bun:test";
import { diffStat, lineDiff } from "../src/diff";

describe("line diff for proposed files", () => {
  test("marks added, removed and unchanged lines in order", () => {
    const d = lineDiff("a\nb\nc\nd", "a\nB\nc\nd\ne");
    expect(d).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "B" },
      { kind: "same", text: "c" },
      { kind: "same", text: "d" },
      { kind: "add", text: "e" },
    ]);
    expect(diffStat(d)).toEqual({ added: 2, removed: 1 });
  });

  test("a new file is all added; identical files have no changes", () => {
    expect(diffStat(lineDiff("", "x\ny"))).toEqual({ added: 2, removed: 0 });
    expect(diffStat(lineDiff("x\ny", "x\ny"))).toEqual({ added: 0, removed: 0 });
  });

  test("very large rewrites fall back without building a huge table", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join("\n");
    const started = performance.now();
    expect(diffStat(lineDiff(a, b))).toEqual({ added: 3000, removed: 3000 });
    expect(performance.now() - started).toBeLessThan(500);
  });
});
