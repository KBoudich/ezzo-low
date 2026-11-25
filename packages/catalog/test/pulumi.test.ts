import { describe, expect, test } from "bun:test";
import {
  assessConnection,
  checkPulumiClass,
  isPulumiKind,
  label,
  namespace,
  pulumiClassOf,
  pulumiCtorOf,
  pulumiKindOf,
  pulumiProviderOf,
  rulesFor,
} from "../src";

describe("which Pulumi resources can be added", () => {
  test("a provider SST ships, modules in lower case, a capitalised class", () => {
    for (const ctor of [
      "aws.s3.BucketV2",
      "aws.dynamodb.Table",
      "cloudflare.Record",
      "aws.iam.Role",
    ])
      expect(pulumiKindOf(ctor)).toBe(`pulumi:${ctor}`);
  });

  test("anything else is refused", () => {
    for (const ctor of [
      "stripe.Product", // a provider SST does not ship
      "sst.aws.Bucket", // an SST component
      "aws", // no class
      "aws.s3", // no class
      "aws.s3.bucketV2", // not capitalised
      "aws.S3.Bucket", // a module in capitals
      "aws.s3.Bucket.get", // a method
      "aws..Bucket",
      "aws.s3.Bucket(",
      "aws.s3.Bucket; evil()",
      "awsx.s3.Bucket",
      "",
    ])
      expect(pulumiKindOf(ctor)).toBeUndefined();
  });

  test("what a person typed is checked in words", () => {
    expect(checkPulumiClass("  aws.dynamodb.Table ")).toEqual({
      ok: true,
      kind: "pulumi:aws.dynamodb.Table",
    });
    const why = (text: string) => {
      const r = checkPulumiClass(text);
      return r.ok ? "ok" : r.reason;
    };
    expect(why("")).toContain("Type the class");
    expect(why("sst.aws.Bucket")).toContain("SST component");
    expect(why("stripe.Product")).toContain("aws and cloudflare");
    expect(why("aws.s3")).toContain("provider.module.Class");
  });

  test("a lower-case class is explained, and the corrected name is offered", () => {
    const r = checkPulumiClass("aws.s3.bucketV2");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain("starts with a capital letter");
      expect(r.reason).toContain("BucketV2");
      expect(r.suggestion).toBe("aws.s3.BucketV2");
      // The suggestion is itself accepted.
      expect(checkPulumiClass(r.suggestion ?? "").ok).toBe(true);
    }
    expect((checkPulumiClass("cloudflare.record") as { suggestion?: string }).suggestion).toBe(
      "cloudflare.Record",
    );
    // `aws.s3` is a module with no class: nothing to suggest.
    expect((checkPulumiClass("aws.s3") as { suggestion?: string }).suggestion).toBeUndefined();
    // Nothing is offered when capitalising would not make it valid.
    for (const bad of [
      "aws",
      "aws.s3.Bucket.get",
      "stripe.product",
      "aws..bucket",
      "aws.S3.bucket",
    ]) {
      const c = checkPulumiClass(bad);
      expect(c.ok || (c.suggestion !== undefined && !checkPulumiClass(c.suggestion).ok)).toBe(
        false,
      );
    }
  });
});

describe("a Pulumi node as the canvas sees it", () => {
  const kind = "pulumi:aws.dynamodb.Table";

  test("is labelled by its class, grouped as Pulumi, and knows its provider", () => {
    expect(isPulumiKind(kind)).toBe(true);
    expect(isPulumiKind("aws.Function")).toBe(false);
    expect(label(kind)).toBe("Table");
    expect(namespace(kind)).toBe("pulumi");
    expect(pulumiClassOf(kind)).toBe("Table");
    expect(pulumiCtorOf(kind)).toBe("aws.dynamodb.Table");
    expect(pulumiProviderOf(kind)).toBe("aws");
    expect(pulumiProviderOf("pulumi:cloudflare.Record")).toBe("cloudflare");
    expect(pulumiProviderOf("aws.Function")).toBeUndefined();
    // Catalog kinds are unchanged.
    expect(label("aws.Function")).toBe("Function");
    expect(namespace("aws.Function")).toBe("aws");
  });

  test("starts no connection and cannot be the end of one", () => {
    expect(rulesFor(kind)).toEqual([]);
    const node = { kind, managed: true };
    expect(assessConnection(node, { kind: "aws.Bucket", managed: true }).ok).toBe(false);
    expect(assessConnection({ kind: "aws.Function", managed: true }, node).ok).toBe(false);
  });
});
