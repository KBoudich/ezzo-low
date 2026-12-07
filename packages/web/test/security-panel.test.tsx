import { describe, expect, test } from "bun:test";
import { securityFindings } from "@ezzo-low/catalog";
import { sample } from "@ezzo-low/graph/sample";
import { renderToStaticMarkup } from "react-dom/server";
import { SecurityPanel } from "../src/SecurityPanel";
import { addWaiver, removeWaiver, waiverFor } from "../src/security";

const first = () => securityFindings(sample)[0]!;

describe("accepting a finding on purpose", () => {
  test("stores the category and reason against that one finding", () => {
    const g = addWaiver(sample, first(), "health-check", "  load balancer probe ");
    expect(g.security?.waivers).toEqual([
      {
        target: first().target,
        code: first().code,
        about: first().about,
        category: "health-check",
        reason: "load balancer probe",
      },
    ]);
    expect(waiverFor(g, first())?.reason).toBe("load balancer probe");
  });

  test("a blank reason changes nothing", () => {
    expect(addWaiver(sample, first(), "other", "   ")).toBe(sample);
  });

  test("accepting twice keeps one waiver, and undoing removes the section", () => {
    const once = addWaiver(sample, first(), "other", "a");
    const twice = addWaiver(once, first(), "other", "b");
    expect(twice.security?.waivers).toHaveLength(1);
    expect(twice.security?.waivers[0]?.reason).toBe("b");
    expect(removeWaiver(twice, first()).security).toBeUndefined();
  });
});

describe("the security panel", () => {
  const html = (g = sample) => renderToStaticMarkup(<SecurityPanel graph={g} apply={() => {}} />);

  test("lists what is open, with the way to fix it and to accept it", () => {
    const out = html();
    expect(out).toContain("to fix before this can be deployed");
    expect(out).toContain("Add sign-in");
    expect(out).toContain("Accept on purpose");
    expect(out).toContain("even on an AWS domain");
  });

  test("shows an accepted finding with its reason and an Undo", () => {
    const out = html(addWaiver(sample, first(), "health-check", "load balancer probe"));
    expect(out).toContain("Accepted on purpose");
    expect(out).toContain("load balancer probe");
    expect(out).toContain("Undo");
  });

  test("says so when nothing is exposed", () => {
    const empty = { ...sample, nodes: [], edges: [] };
    expect(html(empty)).toContain("Nothing in this design answers the internet");
  });
});
