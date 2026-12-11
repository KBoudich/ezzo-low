import { expect, test } from "bun:test";
import { plainText } from "../src/plain-text";

test("keeps the words of a link and drops the address", () => {
  expect(
    plainText(
      "lets you add an [Amazon API Gateway HTTP API](https://docs.aws.amazon.com/a/b(c).html) to your app",
    ),
  ).toBe("lets you add an Amazon API Gateway HTTP API to your app");
});

test("drops code ticks, including inside a link", () => {
  expect(plainText("The `Cron` component, see [`CronV2`](https://sst.dev/x)")).toBe(
    "The Cron component, see CronV2",
  );
});

test("leaves plain text alone and tolerates empty input", () => {
  expect(plainText("Just words.")).toBe("Just words.");
  expect(plainText("")).toBe("");
});
