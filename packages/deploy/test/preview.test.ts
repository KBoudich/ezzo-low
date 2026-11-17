import { describe, expect, test } from "bun:test";
import {
  isPreviewExpired,
  isPreviewStage,
  PREVIEW_TTL_MS,
  previewStage,
  STAGE_MAX_LENGTH,
  validateStage,
} from "../src";

describe("previewStage", () => {
  test("builds a valid stage from a GitHub login", () => {
    expect(previewStage("KBoudich")).toBe("preview-kboudich");
  });

  test("always fits the stage rules, whatever the login looks like", () => {
    for (const login of [
      "a",
      "x".repeat(39),
      "Some_One.With--Dots",
      "-leading-and-trailing-",
      "名前",
      "",
      "---",
      "a-b-c-d-e-f-g-h-i-j-k",
    ]) {
      const stage = previewStage(login);
      expect(() => validateStage(stage)).not.toThrow();
      expect(stage.length).toBeLessThanOrEqual(STAGE_MAX_LENGTH);
      expect(isPreviewStage(stage)).toBe(true);
    }
  });

  test("never ends in a hyphen after truncation", () => {
    // 12 chars of room: the cut lands on a hyphen here.
    expect(previewStage("abcdefghijk-lmnop")).toBe("preview-abcdefghijk");
  });

  test("falls back to a fixed suffix when the login has no usable characters", () => {
    expect(previewStage("名前")).toBe("preview-me");
  });
});

describe("isPreviewStage", () => {
  test("only matches stages this feature owns", () => {
    expect(isPreviewStage("preview-karim")).toBe(true);
    for (const other of ["production", "dev", "pr-12", "preview-", "preview", "xpreview-a"])
      expect(isPreviewStage(other)).toBe(false);
  });
});

describe("isPreviewExpired", () => {
  const start = "2026-11-17T10:00:00.000Z";
  const at = (ms: number) => Date.parse(start) + ms;

  test("is not expired before the limit and is expired from it onward", () => {
    expect(isPreviewExpired(start, at(PREVIEW_TTL_MS - 1))).toBe(false);
    expect(isPreviewExpired(start, at(PREVIEW_TTL_MS))).toBe(true);
    expect(isPreviewExpired(start, at(PREVIEW_TTL_MS * 3))).toBe(true);
  });

  test("treats an unreadable start time as expired so a preview is never kept forever by bad data", () => {
    expect(isPreviewExpired("not a date")).toBe(true);
    expect(isPreviewExpired("")).toBe(true);
  });

  test("honours a custom limit", () => {
    expect(isPreviewExpired(start, at(5_000), 10_000)).toBe(false);
    expect(isPreviewExpired(start, at(10_000), 10_000)).toBe(true);
  });
});
