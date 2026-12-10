import { describe, expect, test } from "bun:test";
import { reactVite } from "@ezzo-low/templates";
import { buildRequest, changeRequest, isBlankSite } from "../src/plan";

describe("page plan", () => {
  test("a site with the starter page is blank, one with a changed page is not", () => {
    expect(isBlankSite({ ...reactVite.files }, reactVite)).toBe(true);
    expect(
      isBlankSite(
        { ...reactVite.files, "src/App.tsx": "export const App = () => null;" },
        reactVite,
      ),
    ).toBe(false);
  });

  test("a site without the entry file is not blank", () => {
    expect(isBlankSite({}, reactVite)).toBe(false);
  });

  test("building keeps the first request and the plan; changing keeps the plan and the change", () => {
    const p = { request: "a links page", plan: "Sections: list" };
    expect(buildRequest(p)).toContain("a links page");
    expect(buildRequest(p)).toContain("Sections: list");
    const c = changeRequest(p, "add a search box");
    expect(c).toContain("Sections: list");
    expect(c).toContain("add a search box");
  });
});
