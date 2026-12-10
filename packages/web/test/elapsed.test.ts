import { expect, test } from "bun:test";
import { formatElapsed } from "../src/elapsed";

test("seconds under a minute, then minutes with padded seconds", () => {
  expect(formatElapsed(0)).toBe("0s");
  expect(formatElapsed(7400)).toBe("7s");
  expect(formatElapsed(59999)).toBe("59s");
  expect(formatElapsed(65000)).toBe("1m 05s");
  expect(formatElapsed(600000)).toBe("10m 00s");
});

test("a clock that ran backwards never shows a negative time", () => {
  expect(formatElapsed(-500)).toBe("0s");
});
