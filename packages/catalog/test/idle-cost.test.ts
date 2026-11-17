import { expect, test } from "bun:test";
import { components, idleCostWarnings } from "../src";

test("flags components that bill while idle and names them", () => {
  const warnings = idleCostWarnings([
    { kind: "aws.Function", name: "Api" },
    { kind: "aws.Postgres", name: "Db" },
    { kind: "aws.Vpc", name: "Net" },
  ]);
  expect(warnings.map((w) => w.name)).toEqual(["Db", "Net"]);
  expect(warnings[0]?.reason).toContain("around the clock");
});

test("an all-serverless design has no warnings", () => {
  expect(
    idleCostWarnings([
      { kind: "aws.Function", name: "F" },
      { kind: "aws.Dynamo", name: "T" },
      { kind: "aws.ApiGatewayV2", name: "A" },
      { kind: "cloudflare.Worker", name: "W" },
    ]),
  ).toEqual([]);
});

test("skips hand-written nodes, whose contents are unknown", () => {
  expect(idleCostWarnings([{ kind: "aws.Postgres", name: "Mine", managed: false }])).toEqual([]);
});

test("every kind it flags exists in the catalog, so a rename cannot silently disable a warning", () => {
  const flagged = [
    "aws.Vpc",
    "aws.Postgres",
    "aws.Mysql",
    "aws.Aurora",
    "aws.Redis",
    "aws.OpenSearch",
    "aws.Alb",
    "aws.Service",
    "aws.KinesisStream",
  ];
  for (const kind of flagged) {
    expect(components.has(kind)).toBe(true);
    expect(idleCostWarnings([{ kind, name: "x" }])).toHaveLength(1);
  }
});
