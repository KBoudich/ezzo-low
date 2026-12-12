import { describe, expect, test } from "bun:test";
import { applyLook, astro, reactVite } from "@ezzo-low/templates";
import { planRules, siteInstructions, siteLook } from "../src";

describe("the site instructions", () => {
  test("name the layout pieces only for a site that has them", () => {
    expect(siteInstructions(reactVite, "Web")).toContain("Section({");
    expect(siteInstructions(reactVite, "Web", true, false, false)).not.toContain("Section(");
    expect(siteInstructions(astro, "Web", true, false, false)).not.toContain("split-media-start");
  });

  test("a site made before the kit hears about neither", () => {
    const text = siteInstructions(reactVite, "Web", false);
    expect(text).not.toContain("Section(");
    expect(text).not.toContain("Card,");
  });
});

describe("the plan rules", () => {
  test("name the look the site already has, and forbid choosing colours", () => {
    const text = planRules({ label: "Crumb", description: "Blush white, cherry red." });
    expect(text).toContain("already set: Crumb (Blush white, cherry red.)");
    expect(text).toContain("Do not choose colours");
  });

  test("a site without a known look still describes one", () => {
    expect(planRules()).toContain("Look: the visual style in one line");
  });
});

describe("the look a plan is told", () => {
  test("is the one the theme names, and none without a theme", () => {
    const files = { ...reactVite.files, ...applyLook(reactVite.kit, reactVite.files, "crumb") };
    expect(planRules(siteLook(reactVite, files))).toContain("already set: Crumb");
    const noTheme = { ...reactVite.files };
    delete noTheme["src/theme.css"];
    expect(siteLook(reactVite, noTheme)).toBeUndefined();
    expect(planRules(siteLook(reactVite, noTheme))).toContain("Look: the visual style in one line");
  });
});

describe("the motion guide", () => {
  test("is told only to a site whose theme has the motion classes", () => {
    expect(siteInstructions(reactVite, "Web")).toContain("reveal-on-scroll");
    expect(siteInstructions(reactVite, "Web", true, false, true, false)).not.toContain(
      "reveal-on-scroll",
    );
  });
});

describe("the data guide", () => {
  test("is told only to a site that has the data pieces", () => {
    expect(siteInstructions(reactVite, "Web")).toContain("NameRow({");
    expect(siteInstructions(reactVite, "Web", true, false, true, true, false)).not.toContain(
      "NameRow(",
    );
  });
});
