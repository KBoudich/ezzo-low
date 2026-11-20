import { describe, expect, test } from "bun:test";
import {
  namesThatLoseTheStage,
  regionLabel,
  StageLostInNamesError,
  scopedDeployPolicies,
  stageSurvives,
} from "../src";

/**
 * SST's own `prefixName` (platform/src/components/naming.ts), copied so the tests compare the model with the real
 * rule, not with a restatement of it.
 */
function prefixName(max: number, app: string, stage: string, name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9]/g, "");
  const strategy =
    cleaned.length + 1 >= max
      ? "name"
      : cleaned.length + stage.length + 2 >= max
        ? "stage+name"
        : "app+stage+name";
  if (strategy === "name") return cleaned.substring(0, max);
  if (strategy === "stage+name")
    return `${stage.substring(0, max - cleaned.length - 1)}-${cleaned}`;
  return `${app.substring(0, max - stage.length - cleaned.length - 2)}-${stage}-${cleaned}`;
}

/** What the generated policy's two patterns accept: `*-<stage>-*` and `<stage>-*`. */
const matchesStagePatterns = (physical: string, stage: string) =>
  physical.startsWith(`${stage}-`) || physical.includes(`-${stage}-`);

describe("the model of SST's name shortening", () => {
  test("agrees with SST's own function for every stage length, name length and limit that matters", () => {
    for (const limit of [64, 63, 80, 255]) {
      for (const tail of [0, 5]) {
        for (let stageLength = 1; stageLength <= 19; stageLength++) {
          const stage = "s".repeat(stageLength - 1) + "x"; // distinct last character, so a cut is visible
          for (let nameLength = 1; nameLength <= 70; nameLength++) {
            const name = "N".repeat(nameLength);
            const physical = prefixName(limit - 9 - tail, "orders-a1b2", stage, name);
            const sst = matchesStagePatterns(physical, stage);
            expect(stageSurvives(stage, nameLength, limit, tail)).toBe(sst);
          }
        }
      }
    }
  });

  test("the real names seen in the first deploy: the app is cut to 11 characters, the stage is whole", () => {
    // Observed on AWS: url-shorten-preview-kboudich-CreateLinkFunctionFunction-<8 characters>
    const physical = prefixName(
      64 - 9,
      "url-shortening-78a0",
      "preview-kboudich",
      "CreateLinkFunctionFunction",
    );
    expect(physical).toBe("url-shorten-preview-kboudich-CreateLinkFunctionFunction");
    expect(stageSurvives("preview-kboudich", "CreateLinkFunctionFunction".length, 64)).toBe(true);
  });

  test("a name SST shortens until the stage is cut or gone is reported, with the longest name that works", () => {
    const longName = "A".repeat(40);
    const problems = namesThatLoseTheStage("preview-kboudich", "eu-west-1", [
      { name: "CreateLinkFunction", kind: "aws.Function" },
      { name: longName, kind: "aws.Function" },
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      component: longName,
      kind: "aws.Function",
      estimated: false,
    });
    // Function: Lambda is "<name>Function": n + 8 + 16 + 1 <= 55 gives n <= 30.
    expect(problems[0]?.maxNameLength).toBe(30);
    // And that limit really is the edge, against SST's own function.
    const ok = "A".repeat(30);
    const bad = "A".repeat(31);
    expect(
      matchesStagePatterns(
        prefixName(55, "app", "preview-kboudich", `${ok}Function`),
        "preview-kboudich",
      ),
    ).toBe(true);
    expect(
      matchesStagePatterns(
        prefixName(55, "app", "preview-kboudich", `${bad}Function`),
        "preview-kboudich",
      ),
    ).toBe(false);
  });

  test("a site's regional function name depends on the region, and the stack's own site fits", () => {
    expect(regionLabel("eu-west-1")).toBe("Euwest1"); // matches the real name WebServerEuwest1Function
    expect(
      namesThatLoseTheStage("preview-kboudich", "eu-west-1", [{ name: "Web", kind: "aws.Astro" }]),
    ).toEqual([]);
    const long = namesThatLoseTheStage("preview-kboudich", "ap-southeast-2", [
      { name: "FrontendSite", kind: "aws.Astro" },
    ]);
    expect(long.length).toBeLessThanOrEqual(1);
  });

  test("a kind the table does not know is checked with a generous estimate and says so", () => {
    const problems = namesThatLoseTheStage("preview-kboudich", "eu-west-1", [
      { name: "A".repeat(30), kind: "aws.Efs" },
    ]);
    expect(problems[0]?.estimated).toBe(true);
    expect(
      namesThatLoseTheStage("preview-kboudich", "eu-west-1", [{ name: "Files", kind: "aws.Efs" }]),
    ).toEqual([]);
  });

  test("components of other providers are ignored", () => {
    expect(
      namesThatLoseTheStage("preview-kboudich", "eu-west-1", [
        { name: "A".repeat(80), kind: "cloudflare.Worker" },
      ]),
    ).toEqual([]);
  });
});

describe("the policy generator refuses names that would lose the stage", () => {
  const base = {
    account: "123456789012",
    region: "eu-west-1",
    app: "orders-a1b2",
    stage: "preview-kboudich",
  };

  test("the stack that deployed for real is accepted", () => {
    const components = [
      { name: "LinksTable", kind: "aws.Dynamo" },
      { name: "CreateLinkFunction", kind: "aws.Function" },
      { name: "RedirectFunction", kind: "aws.Function" },
      { name: "Api", kind: "aws.ApiGatewayV2" },
      { name: "Web", kind: "aws.Astro" },
    ];
    expect(() =>
      scopedDeployPolicies({ ...base, kinds: components.map((c) => c.kind), components }),
    ).not.toThrow();
  });

  test("a stack with a too-long name is refused with the component, the limit and the way out", () => {
    const name = "A".repeat(40);
    try {
      scopedDeployPolicies({
        ...base,
        kinds: ["aws.Function"],
        components: [{ name, kind: "aws.Function" }],
      });
      throw new Error("should have refused");
    } catch (error) {
      expect(error).toBeInstanceOf(StageLostInNamesError);
      const e = error as StageLostInNamesError;
      expect(e.problems[0]?.component).toBe(name);
      expect(e.message).toContain("at most 30 characters");
      expect(e.message).toContain("full access");
    }
  });

  test("without component names nothing about names is checked, as before", () => {
    expect(() => scopedDeployPolicies({ ...base, kinds: ["aws.Function"] })).not.toThrow();
  });
});
