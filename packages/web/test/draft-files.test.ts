import { expect, test } from "bun:test";
import { keepDraft } from "../src/draft-files";

test("the first draft event may carry no files and must not crash", () => {
  const first = {};
  expect(keepDraft(undefined, first)).toBe(first);
});

test("an unchanged draft keeps the same object, a changed one is replaced", () => {
  const prev = { "a.ts": "1" };
  expect(keepDraft(prev, { "a.ts": "1" })).toBe(prev);
  const next = { "a.ts": "2" };
  expect(keepDraft(prev, next)).toBe(next);
});
