import { describe, expect, test } from "bun:test";
import catalog from "../../catalog/src/catalog.json";
import {
  assertAcceptableToIam,
  type PolicyDocument,
  type ScopedPolicyInput,
  SUPPORTED_KINDS,
  scopedDeployPolicies,
  UnsupportedKindError,
} from "../src";

const base: ScopedPolicyInput = {
  account: "123456789012",
  region: "eu-west-1",
  app: "orders-a1b2",
  stage: "preview-karim",
  kinds: ["aws.Function", "aws.Dynamo", "aws.ApiGatewayV2"],
};
// A first deploy of every component at once no longer fits one inline policy (see the size tests at the end),
// so the tests that need every component use the smaller, already-bootstrapped form.
const make = (over: Partial<ScopedPolicyInput> = {}) =>
  scopedDeployPolicies({
    ...base,
    ...((over.kinds?.length ?? 0) > 20 ? { bootstrapped: true } : {}),
    ...over,
  });
const allowed = (doc: PolicyDocument) => doc.Statement.filter((x) => x.Effect === "Allow");
const allowedActions = (doc: PolicyDocument) => allowed(doc).flatMap((x) => x.Action);
const sid = (doc: PolicyDocument, name: string) => doc.Statement.find((s) => s.Sid === name);

/** A small evaluator for the Allow statements of a document, ignoring conditions: does anything allow this? */
const glob = (pattern: string, value: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(value);
const allows = (doc: PolicyDocument, action: string, resource: string) =>
  allowed(doc).some(
    (x) => x.Action.some((a) => glob(a, action)) && x.Resource.some((r) => glob(r, resource)),
  );

const rolePatterns = [
  "arn:aws:iam::123456789012:role/*-preview-karim-*",
  "arn:aws:iam::123456789012:role/preview-karim-*",
];

describe("what the scoped deploy role may do", () => {
  test("uses only the services the stack's components need", () => {
    const p = make();
    expect([...p.services].sort()).toEqual(["apigateway", "dynamodb", "lambda", "logs"]);
    const actions = allowedActions(p.deployPolicy).join(" ");
    for (const unrelated of [
      "ec2:",
      "rds:",
      "cloudfront:",
      "sqs:",
      "iot:",
      "ses:",
      "organizations:",
      "billing:",
    ])
      expect(actions).not.toContain(unrelated);
  });

  test("never allows everything on everything, and never IAM or any other service on all resources", () => {
    for (const kinds of [base.kinds, SUPPORTED_KINDS]) {
      const p = make({ kinds });
      for (const doc of [p.deployPolicy, p.boundaryPolicy]) {
        for (const s of allowed(doc)) {
          expect(s.Action).not.toContain("*");
          expect(s.Action.some((a) => a === "*:*" || a.startsWith("*"))).toBe(false);
          if (s.Resource.includes("*")) {
            expect(
              s.Action.some(
                (a) =>
                  a.startsWith("iam:") &&
                  a !== "iam:ListAccountAliases" &&
                  a !== "iam:CreateServiceLinkedRole",
              ),
            ).toBe(false);
          }
        }
      }
    }
  });

  test("resources are matched by the stage SST puts in every name, so another stage's are out of reach", () => {
    const p = make();
    const named = JSON.stringify(sid(p.deployPolicy, "AppServicesNamedForThisStage"));
    expect(named).toContain("function:*-preview-karim-*");
    expect(named).toContain("function:preview-karim-*");
    expect(named).toContain("table/*-preview-karim-*");
    expect(named).not.toMatch(/function:\*"/);
    expect(
      allows(
        p.deployPolicy,
        "lambda:CreateFunction",
        "arn:aws:lambda:eu-west-1:123456789012:function:orders-a1b2-production-Fn",
      ),
    ).toBe(false);
    const production = JSON.stringify(make({ stage: "production" }).deployPolicy);
    expect(production).toContain("function:*-production-*");
    expect(production).not.toContain("preview-karim");
  });

  test("SST's real names for a long app are covered: it shortens the app part of a Lambda's name", () => {
    // From SST's own naming code: app "url-shortening-78a0", stage "preview-kboudich" gives a function named
    // like this, with the app cut to 11 characters. A policy keyed to the whole app name would refuse it.
    const real = make({
      app: "url-shortening-78a0",
      stage: "preview-kboudich",
      kinds: ["aws.Function", "aws.Dynamo", "aws.ApiGatewayV2", "aws.Astro"],
    });
    const names = {
      function:
        "arn:aws:lambda:eu-west-1:123456789012:function:url-shorten-preview-kboudich-CreateLinkFunctionFunction-abc12345",
      table:
        "arn:aws:dynamodb:eu-west-1:123456789012:table/url-shortening-78a0-preview-kboudich-LinksTableTable",
      logGroup:
        "arn:aws:logs:eu-west-1:123456789012:log-group:/aws/lambda/url-shorten-preview-kboudich-CreateLinkFunctionFunction-abc12345",
      apiLogs:
        "arn:aws:logs:eu-west-1:123456789012:log-group:/aws/vendedlogs/apis/url-shorten-preview-kboudich-Api-xyz",
    };
    expect(allows(real.deployPolicy, "lambda:CreateFunction", names.function)).toBe(true);
    expect(allows(real.deployPolicy, "dynamodb:CreateTable", names.table)).toBe(true);
    expect(allows(real.deployPolicy, "logs:CreateLogGroup", names.logGroup)).toBe(true);
    expect(allows(real.deployPolicy, "logs:CreateLogGroup", names.apiLogs)).toBe(true);
    // And it still refuses the same app's other stage.
    expect(
      allows(
        real.deployPolicy,
        "lambda:CreateFunction",
        "arn:aws:lambda:eu-west-1:123456789012:function:url-shorten-production-Fn-abc",
      ),
    ).toBe(false);
  });

  test("regional services are limited to the stack's region", () => {
    const p = make();
    expect(sid(p.deployPolicy, "AppServicesNamedForThisStage")?.Condition).toEqual({
      StringEquals: { "aws:RequestedRegion": ["eu-west-1"] },
    });
    const site = make({ kinds: ["aws.Astro"] });
    expect(sid(site.deployPolicy, "AppGlobalServices")?.Condition).toBeUndefined();
    expect(sid(site.deployPolicy, "AppGlobalServices")?.Action).toContain("cloudfront:*");
  });

  test("certificates and DNS are only granted when a component has a custom domain", () => {
    const site = { kinds: ["aws.Astro", "aws.Function"] };
    expect(allowedActions(make(site).deployPolicy).join(" ")).not.toMatch(/route53:|acm:/);
    const withDomain = allowedActions(make({ ...site, customDomain: true }).deployPolicy).join(" ");
    expect(withDomain).toContain("route53:*");
    expect(withDomain).toContain("acm:*");
    expect(make({ kinds: ["cloudflare.Worker"], customDomain: true }).services).toEqual([]);
  });

  test("carries SST's documented bootstrap permissions, scoped as SST documents them", () => {
    const p = make();
    expect(sid(p.deployPolicy, "ManageBootstrapStateBucket")?.Resource).toEqual([
      "arn:aws:s3:::sst-state-*",
    ]);
    expect(sid(p.deployPolicy, "ManageBootstrapAssetBucket")?.Resource).toEqual([
      "arn:aws:s3:::sst-asset-*",
    ]);
    expect(sid(p.deployPolicy, "ManageBootstrapECRRepo")?.Resource).toEqual([
      "arn:aws:ecr:eu-west-1:123456789012:repository/sst-asset",
    ]);
  });

  test("another stage's secrets and passphrase are out of reach, in the deploy role and in the boundary", () => {
    const p = make();
    expect(sid(p.deployPolicy, "ManageSstParameters")?.Resource).toEqual([
      "arn:aws:ssm:eu-west-1:123456789012:parameter/sst/passphrase/orders-a1b2/preview-karim",
      "arn:aws:ssm:eu-west-1:123456789012:parameter/sst/orders-a1b2/preview-karim/*",
    ]);
    const ssm = (stage: string) =>
      `arn:aws:ssm:eu-west-1:123456789012:parameter/sst/orders-a1b2/${stage}/Secret/Key/value`;
    for (const doc of [p.deployPolicy, p.boundaryPolicy]) {
      expect(allows(doc, "ssm:GetParameter", ssm("preview-karim"))).toBe(true);
      expect(allows(doc, "ssm:GetParameter", ssm("production"))).toBe(false);
      expect(
        allows(
          doc,
          "ssm:GetParameter",
          "arn:aws:ssm:eu-west-1:123456789012:parameter/sst/passphrase/orders-a1b2/production",
        ),
      ).toBe(false);
      expect(
        allows(
          doc,
          "ssm:GetParameter",
          "arn:aws:ssm:eu-west-1:123456789012:parameter/sst/payroll/prod/Secret/K/value",
        ),
      ).toBe(false);
    }
  });

  test("has no unfilled placeholders", () => {
    const text = JSON.stringify(make({ kinds: SUPPORTED_KINDS }));
    expect(text).not.toMatch(/\bREGION\b|\bACCOUNT\b|undefined|\$\{/);
    expect(text).toContain("123456789012");
    expect(text).toContain("eu-west-1");
  });

  test("fits in an inline role policy even for every component at once", () => {
    expect(JSON.stringify(make({ kinds: SUPPORTED_KINDS }).deployPolicy).length).toBeLessThan(
      10_000,
    );
  });

  test("a shared registry is pushed to and pulled from, never administered", () => {
    const container = make({ kinds: ["aws.Service"] });
    const actions = allowedActions(container.deployPolicy);
    expect(actions).toContain("ecr:PutImage");
    for (const bad of [
      "ecr:*",
      "ecr:SetRepositoryPolicy",
      "ecr:DeleteRepository",
      "ecr:DeleteRepositoryPolicy",
    ])
      expect(actions).not.toContain(bad);
  });

  test("log delivery covers Step Functions as well as API Gateway, and Step Functions' own log groups", () => {
    const sfn = make({ kinds: ["aws.StepFunctions"] });
    expect(sid(sfn.deployPolicy, "LogDelivery")?.Action).toEqual(
      expect.arrayContaining([
        "logs:CreateLogDelivery",
        "logs:UpdateLogDelivery",
        "logs:ListLogDeliveries",
        "logs:GetLogDelivery",
      ]),
    );
    expect(
      allows(
        sfn.deployPolicy,
        "logs:CreateLogGroup",
        "arn:aws:logs:eu-west-1:123456789012:log-group:/aws/states/orders-a1b2-preview-karim-Flow",
      ),
    ).toBe(true);
  });

  test("a stack with no cluster or VPC gets no cluster parameters", () => {
    expect(sid(make().deployPolicy, "ClusterAndVpcParameters")).toBeUndefined();
    expect(
      sid(make({ kinds: ["aws.Cluster"] }).deployPolicy, "ClusterAndVpcParameters"),
    ).toBeDefined();
  });
});

describe("IAM, where privilege escalation happens", () => {
  const p = make();
  const iam = p.deployPolicy.Statement.filter((s) => s.Action.some((a) => a.startsWith("iam:")));

  test("creating or changing a role's permissions requires the boundary on that role", () => {
    const guarded = sid(p.deployPolicy, "CreateAndChangeRolesOnlyWithTheBoundary");
    expect(guarded?.Action).toEqual(
      expect.arrayContaining(["iam:CreateRole", "iam:AttachRolePolicy", "iam:PutRolePolicy"]),
    );
    expect(guarded?.Resource).toEqual(rolePatterns);
    expect(guarded?.Condition).toEqual({
      StringEquals: { "iam:PermissionsBoundary": p.boundaryArn },
    });
    for (const s of iam.filter(
      (x) => x.Sid !== "CreateAndChangeRolesOnlyWithTheBoundary" && x.Effect === "Allow",
    ))
      for (const risky of [
        "iam:CreateRole",
        "iam:AttachRolePolicy",
        "iam:PutRolePolicy",
        "iam:CreatePolicy",
        "iam:AttachUserPolicy",
        "iam:PutUserPolicy",
        "iam:CreateUser",
        "iam:CreateAccessKey",
        "iam:CreatePolicyVersion",
      ])
        expect(s.Action).not.toContain(risky);
  });

  test("taking permissions away from a role is not tied to the boundary, so older roles can be cleaned up", () => {
    const manage = sid(p.deployPolicy, "ManageTheseRoles");
    expect(manage?.Action).toEqual(
      expect.arrayContaining(["iam:DetachRolePolicy", "iam:DeleteRolePolicy"]),
    );
    expect(manage?.Condition).toBeUndefined();
  });

  test("every IAM permission is limited to roles named for this stage, or to reading the boundary", () => {
    for (const s of iam.filter((x) => x.Effect === "Allow")) {
      if (s.Sid === "WhoAmI" || s.Sid === "ServiceLinkedRoles") continue;
      expect(s.Resource.every((r) => rolePatterns.includes(r) || r === p.boundaryArn)).toBe(true);
    }
  });

  test("the deploy role cannot change or remove the boundary, or put a different one on a role", () => {
    const policy = sid(p.deployPolicy, "NeverChangeOrRemoveTheBoundary");
    expect(policy?.Effect).toBe("Deny");
    expect(policy?.Resource).toEqual([p.boundaryArn]);
    expect(sid(p.deployPolicy, "NeverRemoveTheBoundaryFromARole")).toMatchObject({
      Effect: "Deny",
      Action: ["iam:DeleteRolePermissionsBoundary"],
      Resource: rolePatterns,
    });
    const other = sid(p.deployPolicy, "NeverPutAnyOtherBoundaryOnARole");
    expect(other).toMatchObject({
      Effect: "Deny",
      Action: ["iam:PutRolePermissionsBoundary"],
      Resource: rolePatterns,
    });
    expect(other?.Condition).toEqual({
      StringNotEquals: { "iam:PermissionsBoundary": p.boundaryArn },
    });
    expect(sid(p.deployPolicy, "CreateAndChangeRolesOnlyWithTheBoundary")?.Action).toContain(
      "iam:PutRolePermissionsBoundary",
    );
  });

  test("nobody can rewrite who may assume a role, which would hand it to an outside account", () => {
    expect(allowedActions(p.deployPolicy)).not.toContain("iam:UpdateAssumeRolePolicy");
  });

  test("actions that would let a workflow act as another workload, or share its data, are refused outright", () => {
    const deny = sid(p.deployPolicy, "NeverActAsAnotherWorkloadOrShareItsData");
    expect(deny?.Effect).toBe("Deny");
    expect(deny?.Resource).toEqual(["*"]);
    expect(deny?.Action).toEqual(
      expect.arrayContaining([
        "ecs:ExecuteCommand",
        "ec2:ModifySnapshotAttribute",
        "rds:ModifyDBSnapshotAttribute",
        "cognito-idp:AdminSetUserPassword",
      ]),
    );
    // None of them is also allowed somewhere.
    for (const a of deny?.Action ?? [])
      expect(allowedActions(make({ kinds: SUPPORTED_KINDS }).deployPolicy)).not.toContain(a);
  });

  test("a role may be handed only to services the stack uses", () => {
    const pass = sid(p.deployPolicy, "HandRolesOnlyToTheServicesTheAppUses");
    expect(pass?.Condition).toEqual({
      StringEquals: { "iam:PassedToService": expect.arrayContaining(["lambda.amazonaws.com"]) },
    });
    expect(JSON.stringify(pass)).not.toContain("ec2.amazonaws.com");
  });

  test("the boundary has no IAM, billing or organisation access, and only the app's services", () => {
    const text = allowedActions(p.boundaryPolicy).join(" ");
    expect(text).not.toMatch(/iam:|organizations:|account:|billing:|sts:|kms:/);
    expect(text).toContain("dynamodb:GetItem");
    expect(text).not.toContain("ec2:");
    expect(p.boundaryArn).toBe(`arn:aws:iam::123456789012:policy/${p.boundaryName}`);
    expect(p.boundaryName.length).toBeLessThanOrEqual(128);
  });
});

describe("what a role made through the deploy role can do", () => {
  // The workflow writes whatever policy it likes into a role it creates; the boundary is what limits it.
  const p = make({
    kinds: ["aws.Function", "aws.Dynamo", "aws.Bucket", "aws.Queue", "aws.ApiGatewayV2"],
  });
  const other = "arn:aws:lambda:eu-west-1:123456789012:function:payroll-prod-Worker";

  test("it can use the app's own resources, whichever way SST shortened their names", () => {
    expect(
      allows(
        p.boundaryPolicy,
        "dynamodb:PutItem",
        "arn:aws:dynamodb:eu-west-1:123456789012:table/orders-a1b2-preview-karim-LinksTable",
      ),
    ).toBe(true);
    expect(
      allows(p.boundaryPolicy, "s3:PutObject", "arn:aws:s3:::orders-a1b2-preview-karim-files/key"),
    ).toBe(true);
    expect(
      allows(
        p.boundaryPolicy,
        "sqs:SendMessage",
        "arn:aws:sqs:eu-west-1:123456789012:orders-a1b2-preview-karim-Jobs",
      ),
    ).toBe(true);
    expect(
      allows(
        p.boundaryPolicy,
        "lambda:InvokeFunction",
        "arn:aws:lambda:eu-west-1:123456789012:function:orders-preview-karim-Fn-abc",
      ),
    ).toBe(true);
    expect(
      allows(
        p.boundaryPolicy,
        "logs:PutLogEvents",
        "arn:aws:logs:eu-west-1:123456789012:log-group:/aws/lambda/orders-a1b2-preview-karim-Fn:log-stream:x",
      ),
    ).toBe(true);
  });

  test("it cannot take over another workload in the account, the way a broad boundary would allow", () => {
    for (const action of [
      "lambda:UpdateFunctionCode",
      "lambda:UpdateFunctionConfiguration",
      "lambda:CreateFunction",
      "lambda:AddPermission",
      "lambda:InvokeFunction",
    ])
      expect(allows(p.boundaryPolicy, action, other)).toBe(false);
  });

  test("it cannot touch other apps' data, other stages, or manage anything", () => {
    expect(
      allows(
        p.boundaryPolicy,
        "dynamodb:GetItem",
        "arn:aws:dynamodb:eu-west-1:123456789012:table/payroll-prod-Salaries",
      ),
    ).toBe(false);
    expect(allows(p.boundaryPolicy, "s3:GetObject", "arn:aws:s3:::payroll-backups/2026.zip")).toBe(
      false,
    );
    expect(
      allows(p.boundaryPolicy, "s3:GetObject", "arn:aws:s3:::orders-a1b2-production-files/key"),
    ).toBe(false);
    expect(
      allows(
        p.boundaryPolicy,
        "dynamodb:DeleteTable",
        "arn:aws:dynamodb:eu-west-1:123456789012:table/orders-a1b2-preview-karim-LinksTable",
      ),
    ).toBe(false);
    for (const action of [
      "iam:CreateRole",
      "iam:AttachRolePolicy",
      "sts:AssumeRole",
      "kms:Decrypt",
      "ec2:RunInstances",
      "apigateway:PATCH",
      "cloudfront:UpdateDistribution",
    ])
      expect(allows(p.boundaryPolicy, action, "*")).toBe(false);
  });

  test("no statement in the boundary allows a whole service on every resource, for any stack", () => {
    for (const kinds of [base.kinds, SUPPORTED_KINDS]) {
      for (const x of make({ kinds }).boundaryPolicy.Statement) {
        expect(x.Action.some((a) => a.endsWith(":*"))).toBe(false);
        if (x.Resource.includes("*")) {
          expect(x.Action.every((a) => a.startsWith("ses:Send") || a.startsWith("ec2:"))).toBe(
            true,
          );
          expect(
            x.Action.some((a) =>
              /Update|Create(?!NetworkInterface)|Delete(?!NetworkInterface)|Put|Run|Terminate/.test(
                a,
              ),
            ),
          ).toBe(false);
        }
      }
    }
  });
});

describe("bootstrap, names and statements that only exist when they make sense", () => {
  test("after SST is bootstrapped the role cannot create or re-policy the shared buckets, the repository, or the bootstrap record", () => {
    const first = make();
    const later = make({ bootstrapped: true });
    const creation = [
      "s3:CreateBucket",
      "s3:PutBucketPolicy",
      "s3:PutBucketNotification",
      "s3:PutBucketVersioning",
      "ecr:CreateRepository",
    ];
    for (const a of creation) {
      expect(allowedActions(first.deployPolicy)).toContain(a);
      expect(allowedActions(later.deployPolicy)).not.toContain(a);
    }
    expect(allowedActions(later.deployPolicy)).toEqual(
      expect.arrayContaining(["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]),
    );
    // The bootstrap record every SST app reads: written once, read afterwards.
    expect(sid(first.deployPolicy, "SstBootstrapRecord")?.Action).toContain("ssm:PutParameter");
    expect(sid(later.deployPolicy, "SstBootstrapRecord")?.Action).not.toContain("ssm:PutParameter");
    expect(sid(later.deployPolicy, "SstBootstrapRecord")?.Action).toContain("ssm:GetParameter");
  });

  test("AppSync on every API in the region is only for the first deploy's bootstrap", () => {
    expect(sid(make().deployPolicy, "CreateBootstrapLiveApi")).toBeDefined();
    expect(
      sid(make({ bootstrapped: true }).deployPolicy, "CreateBootstrapLiveApi"),
    ).toBeUndefined();
    expect(allowedActions(make({ bootstrapped: true }).deployPolicy)).not.toContain("appsync:*");
  });

  test("the hand-over statement is left out when no service takes a role, instead of an empty condition", () => {
    const vpc = make({ kinds: ["aws.Vpc"] });
    expect(sid(vpc.deployPolicy, "HandRolesOnlyToTheServicesTheAppUses")).toBeUndefined();
    expect(JSON.stringify(vpc.deployPolicy)).not.toContain('"iam:PassedToService":[]');
    expect(sid(make().deployPolicy, "HandRolesOnlyToTheServicesTheAppUses")).toBeDefined();
  });

  test("a stage whose names would cover the deploy role's own name is refused", () => {
    // The role is ezzo-low-<app>: a stage of "low" (names containing -low-) or "ezzo" (names starting ezzo-)
    // would let the role edit or delete itself.
    expect(() => make({ stage: "low" })).toThrow("overlap");
    expect(() => make({ stage: "ezzo" })).toThrow("overlap");
    expect(() => make({ stage: "preview-karim" })).not.toThrow();
    expect(() => make({ stage: "production" })).not.toThrow();
  });

  test("log groups are limited to Lambda's, API Gateway's, Step Functions' and vended logs for this stage", () => {
    const logs = JSON.stringify(sid(make().deployPolicy, "AppServicesNamedForThisStage")?.Resource);
    expect(logs).toContain("log-group:/aws/lambda/*-preview-karim-*");
    expect(logs).toContain("log-group:/aws/lambda/preview-karim-*");
    expect(logs).not.toContain('log-group:*"');
    expect(logs).not.toContain("log-group:*preview");
  });
});

describe("components and inputs", () => {
  test("every AWS component in the catalog has permissions defined, and none are stale", () => {
    const aws = catalog.components
      .map((c: { kind: string }) => c.kind)
      .filter((k: string) => k.startsWith("aws."));
    expect(aws.filter((k: string) => !SUPPORTED_KINDS.includes(k))).toEqual([]);
    expect(SUPPORTED_KINDS.filter((k) => !aws.includes(k))).toEqual([]);
  });

  test("a component it knows nothing about is refused, never silently allowed", () => {
    expect(() => make({ kinds: ["aws.Function", "aws.SomethingNew"] })).toThrow(
      UnsupportedKindError,
    );
    try {
      make({ kinds: ["aws.NewOne", "aws.Another"] });
    } catch (error) {
      expect((error as UnsupportedKindError).kinds).toEqual(["aws.NewOne", "aws.Another"]);
    }
  });

  test("Cloudflare and hand-written components need no AWS permissions", () => {
    const p = make({ kinds: ["cloudflare.Worker", "custom"] });
    expect(p.services).toEqual([]);
    expect(sid(p.deployPolicy, "ManageBootstrapStateBucket")).toBeDefined();
  });

  test("rejects an account, region, app or stage that could change what the policy means", () => {
    for (const bad of [
      { account: "12345" },
      { account: "123456789012; rm" },
      { region: "eu-west-1*" },
      { region: "us" },
      { app: "a*" },
      { app: 'x", "Action": "*' },
      { app: "" },
      { app: "Orders" }, // SST lowercases bucket names, so a capital would never match
      { stage: "Production" },
      { stage: "a*b" },
      { stage: "x".repeat(30) },
    ])
      expect(() => make(bad)).toThrow();
  });
});

describe("findings from the third review (Codex and Claude)", () => {
  const A = "123456789012";
  const denied = (doc: PolicyDocument, action: string, resource: string) =>
    doc.Statement.filter((x) => x.Effect === "Deny").some(
      (x) => x.Action.some((a) => glob(a, action)) && x.Resource.some((r) => glob(r, resource)),
    );

  test("Scheduler is limited to this stage's schedules and groups, not every group in the region", () => {
    const p = make({ kinds: ["aws.CronV2"] });
    const other = `arn:aws:scheduler:eu-west-1:${A}:schedule-group/production-other-app`;
    expect(allows(p.deployPolicy, "scheduler:DeleteScheduleGroup", other)).toBe(false);
    expect(
      allows(
        p.deployPolicy,
        "scheduler:CreateScheduleGroup",
        `arn:aws:scheduler:eu-west-1:${A}:schedule-group/orders-preview-karim-Cron`,
      ),
    ).toBe(true);
  });

  test("an app cannot be named after SST's own parameter paths, which would overlap another app's passphrase", () => {
    for (const app of ["passphrase", "bootstrap", "cluster", "vpc"])
      expect(() => make({ app, stage: "shop" })).toThrow("reserved");
    expect(() => make({ app: "passphrase-shop" })).not.toThrow();
  });

  test("no stack's deploy role can be changed, deleted or handed over, whatever stage it matches", () => {
    const p = make({ stage: "dev" });
    for (const action of [
      "iam:DeleteRole",
      "iam:DeleteRolePolicy",
      "iam:DetachRolePolicy",
      "iam:PutRolePolicy",
      "iam:PassRole",
    ])
      expect(denied(p.deployPolicy, action, `arn:aws:iam::${A}:role/ezzo-low-my-dev-app`)).toBe(
        true,
      );
    // ...while an app's own role of that stage is still managed.
    expect(denied(p.deployPolicy, "iam:DeleteRole", `arn:aws:iam::${A}:role/orders-dev-Fn`)).toBe(
      false,
    );
  });

  test("roles in an IAM path are never managed, though '*' in an ARN would match across the slash", () => {
    const p = make({ stage: "dev" });
    for (const action of ["iam:DeleteRole", "iam:AttachRolePolicy", "iam:PassRole"])
      expect(
        denied(p.deployPolicy, action, `arn:aws:iam::${A}:role/team-dev-tools/BreakGlassAdmin`),
      ).toBe(true);
    expect(denied(p.deployPolicy, "iam:DeleteRole", `arn:aws:iam::${A}:role/orders-dev-Fn`)).toBe(
      false,
    );
  });

  test("boundary policy names are unambiguous, so two stacks never share one", () => {
    const one = make({ app: "a-b", stage: "c", kinds: [] }).boundaryName;
    const two = make({ app: "a", stage: "b-c", kinds: [] }).boundaryName;
    expect(one).not.toBe(two);
  });

  test("a kind that looks like an AWS one but is misspelled is refused, not ignored", () => {
    for (const kind of ["Aws.Function", "aws-Function", "AWS.Dynamo"])
      expect(() => make({ kinds: [kind] })).toThrow(UnsupportedKindError);
  });
});

describe("what IAM itself refuses (the first real run failed on a statement id)", () => {
  const stack = {
    account: "567686919184",
    region: "eu-west-1",
    app: "url-shortening-78a0",
    stage: "preview-kboudich",
  };
  const userStack = ["aws.Dynamo", "aws.Function", "aws.ApiGatewayV2", "aws.Astro"];

  test("every statement id is letters and digits only, in both documents, for every component", () => {
    for (const kinds of [userStack, SUPPORTED_KINDS])
      for (const bootstrapped of [true, false]) {
        if (kinds === SUPPORTED_KINDS && !bootstrapped) continue; // too big for one inline policy, tested below
        const p = scopedDeployPolicies({ ...stack, kinds, bootstrapped });
        for (const doc of [p.deployPolicy, p.boundaryPolicy]) {
          const ids = doc.Statement.map((x) => x.Sid ?? "");
          for (const id of ids) expect(id).toMatch(/^[0-9A-Za-z]+$/);
          expect(new Set(ids).size).toBe(ids.length);
        }
      }
  });

  test("the stack that failed for real now passes IAM's rules, with room to spare under both size limits", () => {
    const p = scopedDeployPolicies({ ...stack, kinds: userStack, bootstrapped: true });
    expect(() => assertAcceptableToIam(p.deployPolicy, "deploy policy", 10_240)).not.toThrow();
    expect(() => assertAcceptableToIam(p.boundaryPolicy, "boundary", 6_144)).not.toThrow();
    expect(JSON.stringify(p.boundaryPolicy).replace(/\s/g, "").length).toBeLessThan(6_144);
  });

  test("the checker refuses what IAM refuses: a bad id, a repeated id, a bad action, a bad resource, too big", () => {
    const ok = {
      Sid: "Fine",
      Effect: "Allow" as const,
      Action: ["s3:GetObject"],
      Resource: ["arn:aws:s3:::b/*"],
    };
    const doc = (...Statement: (typeof ok)[]): PolicyDocument => ({
      Version: "2012-10-17",
      Statement,
    });
    expect(() => assertAcceptableToIam(doc(ok), "p", 10_240)).not.toThrow();
    expect(() =>
      assertAcceptableToIam(doc({ ...ok, Sid: "With_Underscore" }), "p", 10_240),
    ).toThrow("letters and digits");
    expect(() => assertAcceptableToIam(doc({ ...ok, Sid: "With-Dash" }), "p", 10_240)).toThrow(
      "letters and digits",
    );
    expect(() => assertAcceptableToIam(doc({ ...ok, Sid: "" }), "p", 10_240)).toThrow(
      "letters and digits",
    );
    expect(() => assertAcceptableToIam(doc(ok, ok), "p", 10_240)).toThrow("used twice");
    expect(() =>
      assertAcceptableToIam(doc({ ...ok, Action: ["not an action"] }), "p", 10_240),
    ).toThrow("action name");
    expect(() => assertAcceptableToIam(doc({ ...ok, Resource: ["bucket"] }), "p", 10_240)).toThrow(
      "not an ARN",
    );
    expect(() => assertAcceptableToIam(doc({ ...ok, Resource: [] }), "p", 10_240)).toThrow(
      "no resources",
    );
    expect(() => assertAcceptableToIam(doc(ok), "p", 20)).toThrow("IAM allows 20");
  });

  test("even every component at once, first deploy, with a custom domain, fits IAM's size limits", () => {
    const p = scopedDeployPolicies({ ...stack, kinds: SUPPORTED_KINDS, customDomain: true });
    const size = (doc: PolicyDocument) => JSON.stringify(doc).replace(/\s/g, "").length;
    expect(size(p.deployPolicy)).toBeLessThan(10_240);
    expect(size(p.boundaryPolicy)).toBeLessThan(6_144);
  });

  test("resource patterns another pattern already covers are dropped, and access is unchanged", () => {
    const p = scopedDeployPolicies({
      ...stack,
      kinds: ["aws.Dynamo", "aws.Function"],
      bootstrapped: true,
    });
    const text = JSON.stringify(p.deployPolicy);
    expect(text).not.toContain("table/*-preview-kboudich-*/*"); // covered by table/*-preview-kboudich-*
    expect(text).not.toContain("**");
    const table = "arn:aws:dynamodb:eu-west-1:567686919184:table/url-sh-preview-kboudich-Links";
    for (const doc of [p.deployPolicy, p.boundaryPolicy]) {
      expect(allows(doc, "dynamodb:Query", `${table}/index/byCode`)).toBe(true);
      expect(
        allows(
          doc,
          "dynamodb:Query",
          "arn:aws:dynamodb:eu-west-1:567686919184:table/orders-production-Links",
        ),
      ).toBe(false);
    }
  });
});

describe("action names IAM does not know", () => {
  test("no policy names an action Access Analyzer reports as non-existent", () => {
    // Found by running `aws accessanalyzer validate-policy` over every component's policy: DynamoDB transactions are
    // authorised by the ordinary item actions, so dynamodb:TransactGetItems / TransactWriteItems do not exist.
    const text = JSON.stringify(scopedDeployPolicies({ ...base, kinds: ["aws.Dynamo"] }));
    expect(text).not.toContain("dynamodb:Transact");
    expect(text).toContain("dynamodb:PutItem"); // what a transaction write actually needs
  });
});

describe("what the first real deploy was refused", () => {
  const stack = {
    account: "567686919184",
    region: "eu-west-1",
    app: "url-shortening-78a0",
    stage: "preview-kboudich",
  };

  test("API Gateway's first-use service-linked role may be created, and only when the stack has an API", () => {
    const withApi = scopedDeployPolicies({
      ...stack,
      kinds: ["aws.ApiGatewayV2", "aws.Function"],
      bootstrapped: true,
    });
    const slr = withApi.deployPolicy.Statement.find((x) => x.Sid === "ServiceLinkedRoles");
    expect(slr?.Action).toEqual(["iam:CreateServiceLinkedRole"]);
    expect(slr?.Condition).toEqual({
      StringEquals: { "iam:AWSServiceName": ["ops.apigateway.amazonaws.com"] },
    });
    const noApi = scopedDeployPolicies({
      ...stack,
      kinds: ["aws.Function", "aws.Dynamo"],
      bootstrapped: true,
    });
    expect(
      noApi.deployPolicy.Statement.find((x) => x.Sid === "ServiceLinkedRoles"),
    ).toBeUndefined();
  });

  test("code archives can be uploaded to SST's asset bucket with their tags, in one piece or in parts", () => {
    const p = scopedDeployPolicies({ ...stack, kinds: ["aws.Function"], bootstrapped: true });
    const asset = p.deployPolicy.Statement.find((x) => x.Sid === "ManageBootstrapAssetBucket");
    for (const action of [
      "s3:PutObject",
      "s3:PutObjectTagging",
      "s3:GetObjectTagging",
      "s3:AbortMultipartUpload",
      "s3:ListMultipartUploadParts",
    ])
      expect(asset?.Action).toContain(action);
    expect(asset?.Resource).toEqual(["arn:aws:s3:::sst-asset-*"]);
  });
});
