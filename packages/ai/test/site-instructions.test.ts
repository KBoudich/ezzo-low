import { describe, expect, test } from "bun:test";
import { astro, reactVite } from "@ezzo-low/templates";
import { siteInstructions } from "../src";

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
