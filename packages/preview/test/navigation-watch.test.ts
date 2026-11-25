import { describe, expect, test } from "bun:test";
import { NavigationWatch } from "../src/navigation-watch";

describe("noticing a preview page that navigated itself away", () => {
  test("a document the runtime put there is not a navigation", () => {
    const w = new NavigationWatch();
    w.expect();
    expect(w.loaded()).toBe(false);
  });

  test("a load nobody asked for is a page that left", () => {
    const w = new NavigationWatch();
    w.expect();
    w.loaded();
    expect(w.loaded()).toBe(true);
    expect(w.loaded()).toBe(true);
  });

  test("a page that was never started cannot have left on purpose either", () => {
    expect(new NavigationWatch().loaded()).toBe(true);
  });

  test("each document is announced again, and the next unannounced load still counts", () => {
    const w = new NavigationWatch();
    for (let i = 0; i < 3; i++) {
      w.expect();
      expect(w.loaded()).toBe(false);
    }
    expect(w.loaded()).toBe(true);
  });
});
