import { describe, expect, test } from "bun:test";
import { components } from "@ezzo-low/catalog";
import { categoryOf, EDGE_KINDS, edgeLook, glyphOf } from "../src/diagramStyle";

describe("what category a component is drawn as", () => {
  test("every SST component in the catalog has a category of its own, not the fallback", () => {
    const fallbacks = [...components.keys()].filter((k) => categoryOf(k) === "other");
    expect(fallbacks).toEqual([]);
  });

  test("well-known components", () => {
    expect(categoryOf("aws.Function")).toBe("compute");
    expect(categoryOf("aws.Bucket")).toBe("storage");
    expect(categoryOf("aws.Dynamo")).toBe("database");
    expect(categoryOf("aws.Queue")).toBe("messaging");
    expect(categoryOf("aws.ApiGatewayV2")).toBe("api");
    expect(categoryOf("aws.Vpc")).toBe("network");
    expect(categoryOf("aws.Auth")).toBe("security");
    expect(categoryOf("aws.StaticSite")).toBe("web");
    expect(categoryOf("cloudflare.Worker")).toBe("compute");
    expect(categoryOf("cloudflare.Kv")).toBe("database");
  });

  test("custom code is its own category, however it is named", () => {
    expect(categoryOf("custom", false)).toBe("custom");
    expect(categoryOf("aws.Function", false)).toBe("custom");
  });

  test("a Pulumi resource gets its category from its provider module", () => {
    expect(categoryOf("pulumi:aws.s3.BucketV2")).toBe("storage");
    expect(categoryOf("pulumi:aws.dynamodb.Table")).toBe("database");
    expect(categoryOf("pulumi:aws.rds.Instance")).toBe("database");
    expect(categoryOf("pulumi:aws.sqs.Queue")).toBe("messaging");
    expect(categoryOf("pulumi:aws.lambda.Function")).toBe("compute");
    expect(categoryOf("pulumi:aws.iam.Role")).toBe("security");
    expect(categoryOf("pulumi:aws.ec2.Vpc")).toBe("network");
    expect(categoryOf("pulumi:cloudflare.Record")).toBe("network");
  });

  test("anything unknown is 'other', never an error", () => {
    expect(categoryOf("pulumi:random.RandomPassword")).toBe("other");
    expect(categoryOf("pulumi:aws.somethingnew.Thing")).toBe("other");
    expect(categoryOf("aws.NotAComponent")).toBe("other");
    expect(categoryOf("")).toBe("other");
  });
});

describe("which drawing a component gets", () => {
  test("a few have their own, the rest take their category's", () => {
    expect(glyphOf("aws.Function")).toBe("function");
    expect(glyphOf("aws.Cron")).toBe("clock");
    expect(glyphOf("aws.Dynamo")).toBe("table");
    expect(glyphOf("aws.Bucket")).toBe("bucket");
    expect(glyphOf("aws.Mysql")).toBe("database");
    expect(glyphOf("custom", false)).toBe("code");
    expect(glyphOf("pulumi:aws.s3.BucketV2")).toBe("bucket");
  });
});

describe("how a connection is drawn", () => {
  test("each kind has its own class and says what it means; unknown kinds still draw", () => {
    const classes = EDGE_KINDS.map((k) => edgeLook(k).className);
    expect(new Set(classes).size).toBe(EDGE_KINDS.length);
    for (const k of EDGE_KINDS) expect(edgeLook(k).meaning.startsWith(k)).toBe(true);
    expect(edgeLook("something-new")).toEqual({
      className: "edge-other",
      meaning: "something-new",
    });
  });
});
