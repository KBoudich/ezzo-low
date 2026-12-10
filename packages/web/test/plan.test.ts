import { describe, expect, test } from "bun:test";
import { reactVite } from "@ezzo-low/templates";
import { buildRequest, changeRequest, isBlankSite, pendingPlanOf, STARTERS } from "../src/plan";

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

describe("starter prompts", () => {
  test("each one has a label and a request, and none names a price", () => {
    expect(STARTERS.length).toBeGreaterThan(0);
    for (const s of STARTERS) {
      expect(s.label.length).toBeGreaterThan(0);
      expect(s.text.length).toBeGreaterThan(20);
      expect(s.text).not.toMatch(/[$€£]\s?\d/);
    }
  });
});

describe("a plan survives a reload", () => {
  const say = (role: string, text: string, metadata: object = { focus: "n1" }) => ({
    role,
    parts: [{ type: "text", text }],
    metadata,
  });
  const plan = say("assistant", "Sections: a", { focus: "n1", plan: "a list" });

  test("the last message being a plan makes it pending", () => {
    expect(pendingPlanOf([say("user", "a list"), plan], "n1")).toEqual({
      request: "a list",
      plan: "Sections: a",
    });
  });
  test("once the person built or changed it, nothing is pending", () => {
    expect(pendingPlanOf([plan, say("user", "Build this plan.")], "n1")).toBeUndefined();
    expect(
      pendingPlanOf([plan, say("user", "warmer"), say("assistant", "done")], "n1"),
    ).toBeUndefined();
  });
  test("a build that failed brings the plan back", () => {
    const err = say("assistant", "failed", { focus: "n1", error: true });
    expect(pendingPlanOf([plan, say("user", "Build this plan."), err], "n1")?.request).toBe(
      "a list",
    );
  });
  test("another site's plan is not this one's", () => {
    expect(pendingPlanOf([plan], "n2")).toBeUndefined();
  });
});
