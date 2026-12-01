import { expect, test } from "bun:test";
import { explainImportError } from "../src/importDiagram";

test("a model that cannot read images is told so, with what to do", () => {
  const msg = explainImportError(
    "read",
    "deepseek/deepseek-v4.1-flash",
    "Model provider answered 404: No endpoints found that support image input",
  );
  expect(msg).toContain("was not found");
  const text = explainImportError(
    "read",
    "deepseek/deepseek-v4.1-flash",
    "Model provider answered 400: This model does not support image input",
  );
  expect(text).toContain("cannot read images");
  expect(text).toContain("sees images");
});

test("a bad key, a rate limit and a missing tool call each say what to do", () => {
  expect(explainImportError("design", "m", "Model provider answered 401: bad key")).toContain(
    "refused your key",
  );
  expect(explainImportError("design", "m", "Model provider answered 429: slow down")).toContain(
    "rate limited",
  );
  expect(explainImportError("read", "m", "Expected one diagram tool call.")).toContain(
    "Try a stronger model",
  );
  expect(
    explainImportError("design", "m", "Model provider answered 400: tools are not supported"),
  ).toContain("does not support tool calls");
  expect(
    explainImportError("read", "m", "Could not reach openrouter.ai. Check the Base URL."),
  ).toContain("Could not reach openrouter.ai");
});

test("a forced tool_choice refusal is not mistaken for a vision problem", () => {
  const msg = explainImportError(
    "read",
    "m",
    'Model provider answered 400: tool_choice: type "tool" not supported, image',
  );
  expect(msg).not.toContain("cannot read images");
});
