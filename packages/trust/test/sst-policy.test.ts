import { describe, expect, test } from "bun:test";
import { oidcRoleTemplate, sstDeployPolicy } from "../src";

describe("SST's documented deploy policy", () => {
  const policy = sstDeployPolicy({ account: "123456789012", region: "eu-west-1" });
  const sid = (name: string) => policy.Statement.find((x) => x.Sid === name);

  test("has the statements SST lists, in its order, with letters-and-digits ids IAM accepts", () => {
    expect(policy.Statement.map((x) => x.Sid)).toEqual([
      "ManageBootstrapStateBucket",
      "ManageBootstrapAssetBucket",
      "ManageBootstrapECRRepo",
      "ManageBootstrapSSMParameter",
      "Deployments",
      "ManageSecrets",
      "LiveLambdaSocketConnection",
    ]);
    for (const x of policy.Statement) expect(x.Sid).toMatch(/^[0-9A-Za-z]+$/);
  });

  test("the Deployments statement is SST's template as shipped: every action on every resource", () => {
    expect(sid("Deployments")).toMatchObject({ Effect: "Allow", Action: ["*"], Resource: ["*"] });
  });

  test("the bootstrap and CLI statements name this account and region, and SST's own resources", () => {
    expect(sid("ManageBootstrapStateBucket")?.Resource).toEqual(["arn:aws:s3:::sst-state-*"]);
    expect(sid("ManageBootstrapAssetBucket")?.Resource).toEqual(["arn:aws:s3:::sst-asset-*"]);
    expect(sid("ManageBootstrapECRRepo")?.Resource).toEqual([
      "arn:aws:ecr:eu-west-1:123456789012:repository/sst-asset",
    ]);
    expect(sid("ManageBootstrapSSMParameter")?.Resource).toEqual([
      "arn:aws:ssm:eu-west-1:123456789012:parameter/sst/passphrase/*",
      "arn:aws:ssm:eu-west-1:123456789012:parameter/sst/bootstrap",
    ]);
    expect(sid("ManageSecrets")?.Resource).toEqual([
      "arn:aws:ssm:eu-west-1:123456789012:parameter/sst/*",
    ]);
  });

  test("fits in a role's inline policy with room to spare", () => {
    expect(JSON.stringify(policy).replace(/\s/g, "").length).toBeLessThan(10_240);
  });

  test("rejects an account or region that could change what the policy means", () => {
    for (const bad of [
      { account: "12345" },
      { account: "123456789012; x" },
      { region: "eu-west-1*" },
      { region: "us" },
    ])
      expect(() =>
        sstDeployPolicy({ account: "123456789012", region: "eu-west-1", ...bad }),
      ).toThrow();
  });
});

describe("a role every repository of one owner can use, as in SST's GitHub Actions guide", () => {
  const base = {
    owner: "KBoudich",
    ownerId: 65,
    anyRepo: true,
    subjectFormat: "immutable" as const,
    allow: [{ branch: "main" }],
    roleName: "ezzo-low-deploy-KBoudich",
    managedPolicyArns: [],
    maxSessionSeconds: 3600,
    createOidcProvider: true,
  };
  const trust = (options = base) => {
    const t = oidcRoleTemplate(options) as {
      Resources: {
        DeployRole: {
          Properties: {
            AssumeRolePolicyDocument: {
              Statement: { Condition: Record<string, Record<string, unknown>> }[];
            };
          };
        };
      };
    };
    return t.Resources.DeployRole.Properties.AssumeRolePolicyDocument.Statement[0]?.Condition ?? {};
  };

  test("matches the owner's repositories on the branch, in GitHub's two subject formats", () => {
    const condition = trust();
    expect(condition.StringEquals).toEqual({
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
    });
    expect(condition.StringLike?.["token.actions.githubusercontent.com:sub"]).toEqual([
      "repo:KBoudich@65/*:ref:refs/heads/main",
      "repo:KBoudich/*:ref:refs/heads/main",
    ]);
  });

  test("without an owner id only the name form is trusted", () => {
    const { ownerId: _ownerId, ...noId } = base;
    expect(
      trust(noId as typeof base).StringLike?.["token.actions.githubusercontent.com:sub"],
    ).toEqual(["repo:KBoudich/*:ref:refs/heads/main"]);
  });

  test("never covers pull requests or environments, which a wildcard must not", () => {
    expect(() => oidcRoleTemplate({ ...base, allow: [{ pullRequests: true }] })).toThrow(
      "only allow branches",
    );
    expect(() => oidcRoleTemplate({ ...base, allow: [{ environment: "prod" }] })).toThrow(
      "only allow branches",
    );
  });

  test("a branch cannot smuggle in a wildcard or another subject part", () => {
    expect(() => oidcRoleTemplate({ ...base, allow: [{ branch: "*" }] })).toThrow("Invalid branch");
    expect(() => oidcRoleTemplate({ ...base, allow: [{ branch: "main:x" }] })).toThrow(
      "Invalid branch",
    );
  });

  test("the owner must be a plain name, so it cannot add pattern characters", () => {
    expect(() => oidcRoleTemplate({ ...base, owner: "Evil*" })).toThrow("Invalid owner");
  });

  test("one repository still uses exact matching, as before", () => {
    const t = oidcRoleTemplate({
      owner: "KBoudich",
      repo: "app",
      ownerId: 65,
      repoId: 77,
      subjectFormat: "immutable",
      allow: [{ branch: "main" }],
      roleName: "r",
      managedPolicyArns: [],
      maxSessionSeconds: 3600,
      createOidcProvider: true,
    }) as {
      Resources: {
        DeployRole: {
          Properties: {
            AssumeRolePolicyDocument: {
              Statement: { Condition: Record<string, Record<string, unknown>> }[];
            };
          };
        };
      };
    };
    const condition =
      t.Resources.DeployRole.Properties.AssumeRolePolicyDocument.Statement[0]?.Condition;
    expect(condition?.StringLike).toBeUndefined();
    expect(condition?.StringEquals?.["token.actions.githubusercontent.com:sub"]).toEqual([
      "repo:KBoudich@65/app@77:ref:refs/heads/main",
    ]);
  });
});
