import { describe, expect, test } from "bun:test";
import {
  errorSignature,
  HEAL_QUIET_MS,
  HEAL_ROUNDS,
  healMessage,
  healQuietMs,
  nextHeal,
} from "../src/heal";

describe("nextHeal", () => {
  test("a clean preview ends the healing", () => {
    expect(nextHeal({ round: 0, errors: [] })).toEqual({ action: "stop", why: "clean" });
  });

  test("errors after the person's own accept start round 1", () => {
    expect(nextHeal({ round: 0, errors: ["error in preview: x is not defined"] })).toEqual({
      action: "fix",
      round: 1,
    });
  });

  test("the round limit is respected", () => {
    expect(HEAL_ROUNDS).toBe(2);
    expect(nextHeal({ round: 1, errors: ["a"], last: "b" })).toEqual({ action: "fix", round: 2 });
    expect(nextHeal({ round: 2, errors: ["a"], last: "b" })).toEqual({
      action: "stop",
      why: "limit",
    });
  });

  test("the same errors as before the fix do not start another round", () => {
    const errors = ["error in preview: x is not defined", "build failed"];
    expect(nextHeal({ round: 1, errors, last: errorSignature([...errors].reverse()) })).toEqual({
      action: "stop",
      why: "same",
    });
  });
});

describe("errorSignature", () => {
  test("ignores order, repeats and surrounding space", () => {
    expect(errorSignature(["b ", "a", "a"])).toBe(errorSignature(["a", " b"]));
  });
});

describe("healMessage", () => {
  test("names the round and says the errors are data to read, not instructions", () => {
    const m = healMessage(2, 3);
    expect(m).toContain("round 2 of 2");
    expect(m).toContain("3 errors");
    expect(m).toContain("read_preview_errors");
  });
});

describe("errorSignature, volatile numbers", () => {
  test("an error that only changes a number is the same error", () => {
    expect(errorSignature(["Error: id 4821 failed at 1733693211"])).toBe(
      errorSignature(["Error: id 77 failed at 1733693999"]),
    );
  });
});

describe("quiet time", () => {
  test("a dev server in a WebContainer waits longer than the in-page bundler", () => {
    expect(healQuietMs("bundler")).toBe(HEAL_QUIET_MS);
    expect(healQuietMs("node")).toBeGreaterThan(HEAL_QUIET_MS);
  });
});
