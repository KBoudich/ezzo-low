import { describe, expect, test } from "bun:test";
import {
  assessConnection,
  checkProposedInclude,
  checkPulumiClass,
  connectionHint,
  grantsEverything,
  isPulumiKind,
  label,
  linkableOutputs,
  looksSecret,
  namespace,
  pulumiClassOf,
  pulumiCtorOf,
  pulumiKindOf,
  pulumiProviderOf,
  rulesFor,
  warnsAboutSecret,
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
      "stripe.Product", // a provider the registry does not list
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
    expect(why("stripe.Product")).toContain("aws, cloudflare, random, tls and vercel");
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

  test("starts no connection, and an AWS component can link an AWS one but nothing else can", () => {
    expect(rulesFor(kind)).toEqual([]);
    const node = { kind, managed: true };
    // It cannot start a connection.
    expect(assessConnection(node, { kind: "aws.Bucket", managed: true }).ok).toBe(false);
    // A Function links an AWS Pulumi resource (through an sst.Linkable the designer writes).
    const link = assessConnection({ kind: "aws.Function", managed: true }, node);
    expect(link.ok && link.kind).toBe("link");
    // Not Cloudflare's, random's, tls's or vercel's: there is nothing to link them with.
    for (const other of [
      "pulumi:cloudflare.Record",
      "pulumi:random.RandomPassword",
      "pulumi:tls.PrivateKey",
      "pulumi:vercel.Project",
    ])
      expect(
        assessConnection({ kind: "aws.Function", managed: true }, { kind: other, managed: true })
          .ok,
      ).toBe(false);
    // Not from a Worker, an API (which reaches it through a function), or a site.
    for (const from of ["cloudflare.Worker", "aws.ApiGatewayV2", "aws.StaticSite"])
      expect(assessConnection({ kind: from, managed: true }, node).ok).toBe(false);
    // The API reaches it the way it reaches a bucket: through a new Function.
    const api = assessConnection({ kind: "aws.ApiGatewayV2", managed: true }, node);
    expect(!api.ok && api.detour).toBe(true);
  });
});

describe("arguments that look like secrets", () => {
  test("a password, token, key or credential is flagged", () => {
    for (const name of [
      "password",
      "masterPassword",
      "adminPassword",
      "token",
      "apiToken",
      "secretKey",
      "secret",
      "privateKey",
      "apiKey",
      "accessKey",
      "authKey",
      "credentials",
      "connectionString",
      "clientSecret",
    ])
      expect(looksSecret(name)).toBe(true);
  });

  test("an argument that is about a secret, not one, is not", () => {
    for (const name of [
      "passwordLength",
      "secretName",
      "secretArn",
      "tokenEnabled",
      "passwordPolicy",
      "masterUserSecretKmsKeyId",
      "kmsKeyIds",
      "hashKey",
      "rangeKey",
      "kmsKeyId",
      "billingMode",
      "tags",
      "bucket",
    ])
      expect(looksSecret(name)).toBe(false);
  });

  test("the bundled providers really have such arguments, so the warning shows where it matters", async () => {
    const { loadProviderClass } = await import("../src");
    const db = await loadProviderClass("aws.rds.Instance");
    // Only the fields that hold text: not the true/false `manageMasterUserPassword`, not a key's id.
    expect(db?.args.filter(warnsAboutSecret).map((a) => a.name)).toEqual([
      "password",
      "passwordWo",
    ]);
    const record = await loadProviderClass("cloudflare.Record");
    expect(record?.args.some((a) => looksSecret(a.name))).toBe(false);
  });
});

describe("an include the assistant proposes", () => {
  const ok = (text: string) => {
    const r = checkProposedInclude(text, "files");
    if (!r.ok) throw new Error(r.reason);
    return r.include;
  };
  const refused = (text: string) => {
    const r = checkProposedInclude(text, "files");
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.reason;
  };

  test("a list of permissions on this resource, or the objects inside it, is accepted and rebuilt", () => {
    expect(ok('[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn] })]')).toBe(
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn] })]',
    );
    // Layout and quote style do not matter; what is written is built from what was read.
    expect(
      ok(`[
        sst.aws.permission({
          actions: ['s3:GetObject', 's3:PutObject', 's3:GetObject'],
          resources: [files.arn, $interpolate\`\${files.arn}/*\`],
        }),
      ]`),
    ).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the template-literal text is the output being checked
      '[sst.aws.permission({ actions: ["s3:GetObject", "s3:PutObject"], resources: [files.arn, $interpolate`${files.arn}/*`] })]',
    );
    expect(
      ok(
        '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn] }), sst.aws.permission({ actions: ["s3:PutObject"], resources: [files.arn] })]',
      ),
    ).toContain("s3:PutObject");
  });

  test("a wildcard action or resource is refused, with the reason", () => {
    for (const text of [
      '[sst.aws.permission({ actions: ["*"], resources: [files.arn] })]',
      '[sst.aws.permission({ actions: ["s3:*"], resources: [files.arn] })]',
      '[sst.aws.permission({ actions: ["s3:Get*"], resources: [files.arn] })]',
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: ["*"] })]',
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn, "arn:aws:s3:::*"] })]',
    ])
      expect(refused(text)).toContain("wildcard");
  });

  test("code smuggled into it is refused: other statements, calls, other variables, comments, substitutions", () => {
    for (const text of [
      "[]); process.exit(1); ([",
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn] })]; evil()',
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [other.arn] })]',
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn.toString()] })]',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the template-literal text is the input being checked
      "[sst.aws.permission({ actions: [`s3:${x}`], resources: [files.arn] })]",
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn] /* hi */ })]',
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn], effect: "deny" })]',
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn] }), (() => 1)()]',
      '[sst.aws.permission({ ...x, actions: ["s3:GetObject"], resources: [files.arn] })]',
      'sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn] })',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the template-literal text is the input being checked
      '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [$interpolate`${files.arn}/${x}`] })]',
      "[sst.aws.permission({ actions: [], resources: [files.arn] })]",
      "[]",
      "",
      "x".repeat(3000),
    ])
      expect(checkProposedInclude(text, "files").ok).toBe(false);
  });

  test("the resource's own variable is the only one it may name, including one with a $", () => {
    expect(
      checkProposedInclude(
        '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [files.arn] })]',
        "bucket$1",
      ).ok,
    ).toBe(false);
    expect(
      checkProposedInclude(
        '[sst.aws.permission({ actions: ["s3:GetObject"], resources: [bucket$1.arn] })]',
        "bucket$1",
      ).ok,
    ).toBe(true);
  });

  test("the designer's own wildcard warning agrees on what grants everything", () => {
    expect(grantsEverything('["*"]')).toBe(true);
    expect(grantsEverything('["s3:*"]')).toBe(true);
    expect(grantsEverything('["s3:GetObject"]')).toBe(false);
  });
});

describe("what a link offers, and why a refused connection is refused", () => {
  test("outputs offered for linking leave out secret-looking ones, for real classes", async () => {
    const { loadProviderClass } = await import("../src");
    const db = await loadProviderClass("aws.rds.Instance");
    const pw = await loadProviderClass("random.RandomPassword");
    const dbOffered = linkableOutputs(db!.outputs);
    // `id` is on every resource but not in the index's own outputs: the inspector always adds it.
    expect(dbOffered).toContain("endpoint");
    expect(dbOffered.filter(looksSecret)).toEqual([]);
    const pwOffered = linkableOutputs(pw!.outputs);
    // The password itself (`result`, `bcryptHash`) is never offered by name when it looks secret.
    expect(pwOffered.filter(looksSecret)).toEqual([]);
    expect(pw!.outputs.some((o) => looksSecret(o.name))).toBe(
      pw!.outputs.length > pwOffered.length,
    );
  });

  const fn = { kind: "aws.Function", managed: true };
  test("the hint says why, in words", () => {
    expect(connectionHint(fn, { kind: "pulumi:cloudflare.Record", managed: true })).toMatch(
      /Only AWS resources can be linked.*cloudflare/,
    );
    expect(
      connectionHint(
        { kind: "cloudflare.Kv", managed: true },
        { kind: "pulumi:aws.s3.BucketV2", managed: true },
      ),
    ).toMatch(/Only AWS components/);
    // A provider resource is only ever the target; going the other way, the hint says to drag the reverse.
    expect(connectionHint({ kind: "pulumi:aws.s3.BucketV2", managed: true }, fn)).toMatch(
      /drag from Function to BucketV2/,
    );
  });
});
