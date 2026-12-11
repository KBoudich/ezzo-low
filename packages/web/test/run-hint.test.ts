import { expect, test } from "bun:test";
import { blockedReason } from "../src/run-hint";

const ok = { profile: "p", hasIdentity: true, confirmed: true, running: false };

test("no reason when everything is ready", () => {
  expect(blockedReason(ok)).toBeUndefined();
});

test("names the next step the person can take", () => {
  expect(blockedReason({ ...ok, profile: "" })).toContain("Choose an AWS profile");
  expect(blockedReason({ ...ok, hasIdentity: false, confirmed: false })).toContain("Check account");
  expect(blockedReason({ ...ok, confirmed: false })).toContain("Type the account id");
});

test("a running task takes priority", () => {
  expect(blockedReason({ ...ok, profile: "", running: true })).toContain("in progress");
});
