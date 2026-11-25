import { describe, expect, test } from "bun:test";
import {
  loadProviderClass,
  loadProviderIndex,
  PROVIDER_NAMES,
  searchClasses,
  searchProviders,
} from "../src";

describe("the bundled providers", () => {
  test("are the five the registry lists, each with a pinned version and resources", async () => {
    expect(PROVIDER_NAMES).toEqual(["aws", "cloudflare", "random", "tls", "vercel"]);
    const aws = await loadProviderIndex("aws");
    expect(aws.version).toBe("7.20.0");
    // The count the type files hold; a change means the provider moved and the index was rebuilt.
    expect(aws.classes.length).toBe(1626);
    expect((await loadProviderIndex("random")).classes.map((c) => c.ctor)).toContain(
      "random.RandomPassword",
    );
    expect(aws.classes.every((c) => /^aws\.([a-z0-9]+\.)?[A-Z]\w*$/.test(c.ctor))).toBe(true);
  });

  test("a resource's arguments and outputs are loaded on demand", async () => {
    const bucket = await loadProviderClass("aws.s3.BucketV2");
    expect(bucket?.ctor).toBe("aws.s3.BucketV2");
    expect(bucket?.description).toContain("S3 bucket");
    expect(bucket?.args.find((a) => a.name === "forceDestroy")).toMatchObject({
      control: "switch",
      optional: true,
    });
    expect(bucket?.args.find((a) => a.name === "tags")?.control).toBe("stringMap");
    expect(bucket?.args.find((a) => a.name === "acl")?.deprecated).toBe(true);
    expect(bucket?.outputs.map((o) => o.name)).toContain("arn");
    // No module in the path: Cloudflare's resources sit at the top.
    const record = await loadProviderClass("cloudflare.Record");
    expect(record?.args.filter((a) => !a.optional).map((a) => a.name)).toEqual([
      "name",
      "ttl",
      "type",
    ]);
  });

  test("a resource the index does not know, or another provider's, is undefined", async () => {
    expect(await loadProviderClass("aws.s3.NoSuchThing")).toBeUndefined();
    expect(await loadProviderClass("aws.nosuchmodule.Thing")).toBeUndefined();
    expect(await loadProviderClass("stripe.Product")).toBeUndefined();
    expect(await loadProviderClass("")).toBeUndefined();
  });
});

describe("searching the resources", () => {
  const classes = [
    { ctor: "aws.s3.BucketV2", description: "Provides a S3 bucket resource.", provider: "aws" },
    { ctor: "aws.s3.Bucket", description: "Provides a S3 bucket resource.", provider: "aws" },
    {
      ctor: "aws.s3.BucketPolicy",
      description: "Attaches a policy to an S3 bucket.",
      provider: "aws",
    },
    {
      ctor: "aws.dynamodb.Table",
      description: "Provides a DynamoDB table resource.",
      provider: "aws",
    },
    { ctor: "aws.sqs.Queue", description: "Provides a queue.", provider: "aws" },
  ];
  const find = (q: string) => searchClasses(classes, q).map((c) => c.ctor);

  test("the exact name comes first, then names that start with it", () => {
    expect(find("bucket")).toEqual(["aws.s3.Bucket", "aws.s3.BucketV2", "aws.s3.BucketPolicy"]);
    expect(find("aws.s3.BucketV2")[0]).toBe("aws.s3.BucketV2");
  });

  test("every word must match, in the path or the description, in any case", () => {
    expect(find("DYNAMO table")).toEqual(["aws.dynamodb.Table"]);
    expect(find("s3 policy")).toEqual(["aws.s3.BucketPolicy"]);
    expect(find("queue")).toEqual(["aws.sqs.Queue"]);
    expect(find("nothing like this")).toEqual([]);
  });

  test("an empty search finds nothing, and the list is capped", () => {
    expect(find("")).toEqual([]);
    expect(find("   ")).toEqual([]);
    expect(searchClasses(classes, "a", 2).length).toBe(2);
  });

  test("across all providers, a name finds the right one fast", async () => {
    const started = performance.now();
    const hits = await searchProviders("dynamodb table");
    expect(hits[0]?.ctor).toBe("aws.dynamodb.Table");
    expect((await searchProviders("random password"))[0]?.ctor).toBe("random.RandomPassword");
    expect((await searchProviders("dns record")).some((h) => h.provider === "cloudflare")).toBe(
      true,
    );
    // 1,900 entries across four providers: an index search is not something to wait for.
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
