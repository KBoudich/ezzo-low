import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  addPrerequisites,
  components,
  METHOD_STATUS,
  missingPrerequisites,
  rulesFor,
  sstVersion,
} from "../src";

const methodsOf = (kind: string) => (components.get(kind) as { methods?: string[] }).methods ?? [];
const allMethods = [...components.keys()].flatMap((k) => methodsOf(k).map((m) => `${k}.${m}`));

describe("every SST method has a decision", () => {
  test("a method with no line in METHOD_STATUS fails the build until someone decides", () => {
    const undecided = allMethods.filter((m) => !(m in METHOD_STATUS));
    expect(
      undecided,
      `decide these in packages/catalog/src/methods.ts: ${undecided.join(", ")}`,
    ).toEqual([]);
  });

  test("no decision is kept for a method SST no longer has", () => {
    const known = new Set(allMethods);
    const stale = Object.keys(METHOD_STATUS).filter((m) => !known.has(m));
    expect(stale, `remove from packages/catalog/src/methods.ts: ${stale.join(", ")}`).toEqual([]);
  });

  test("not wiring something is always explained", () => {
    for (const [m, s] of Object.entries(METHOD_STATUS))
      if (s.status !== "wired") expect(s.reason.length, m).toBeGreaterThan(10);
  });

  test("a method is wired exactly when a connection rule calls it", () => {
    const called = new Set(
      [...components.keys()].flatMap((k) =>
        rulesFor(k).flatMap((r) => (r.syntax === "call" ? [`${k}.${r.method}`] : [])),
      ),
    );
    const wired = Object.entries(METHOD_STATUS)
      .filter(([, s]) => s.status === "wired")
      .map(([m]) => m);
    expect(
      wired.filter((m) => !called.has(m)),
      "marked wired but no rule calls it",
    ).toEqual([]);
    expect(
      [...called].filter((m) => METHOD_STATUS[m]?.status !== "wired"),
      "a rule calls it but it is not marked wired",
    ).toEqual([]);
  });
});

describe("what SST deprecates is never offered as current", () => {
  const deprecatedMethods = [...components.entries()].flatMap(([k, c]) =>
    (c.deprecatedMethods ?? []).map((m) => `${k}.${m}`),
  );

  test("the extraction found deprecations (so the checks below are not empty)", () => {
    expect(deprecatedMethods).toContain("aws.Router.routeSite");
    expect(components.get("aws.Cron")?.deprecated).toBe(true);
  });

  test("a method SST deprecates is marked deprecated here, or wired with a note saying why", () => {
    const wrong = deprecatedMethods.filter((m) => {
      const s = METHOD_STATUS[m];
      return !(s?.status === "deprecated" || (s?.status === "wired" && s.note));
    });
    expect(
      wrong,
      `mark these deprecated in packages/catalog/src/methods.ts: ${wrong.join(", ")}`,
    ).toEqual([]);
  });
});

describe("the rules point at things that exist", () => {
  test("every target kind of every connection rule is in the catalog", () => {
    for (const kind of components.keys())
      for (const r of rulesFor(kind))
        if (r.to !== "*")
          for (const to of r.to)
            expect(components.has(to) || to.startsWith("pulumi:"), `${kind} -> ${to}`).toBe(true);
  });

  test("every component's required references are completed by the prerequisites, and nothing more is needed after", () => {
    for (const kind of components.keys()) {
      const g = {
        version: 1 as const,
        app: { name: "t", region: "eu-west-1", home: "aws" as const },
        nodes: [
          { id: "n1", kind, name: "Thing", props: {}, position: { x: 0, y: 0 }, managed: true },
        ],
        edges: [],
      };
      expect(missingPrerequisites(addPrerequisites(g as never)), kind).toEqual([]);
    }
  });
});

describe("the catalog is the SST version we pin", () => {
  test("catalog.json was extracted from the SST version in the catalog's SST project", () => {
    const pinned = JSON.parse(
      readFileSync(join(import.meta.dir, "../sst-project/package.json"), "utf8"),
    ) as {
      dependencies: { sst: string };
    };
    expect(sstVersion, "re-run the catalog extraction after changing the SST version").toBe(
      pinned.dependencies.sst,
    );
  });
});
