import { describe, expect, test } from "bun:test";
import { deniedActionsFrom } from "../src/denied";

const role = "arn:aws:sts::123456789012:assumed-role/ezzo-low-demo/GitHubActions";

describe("reading denied AWS actions from a deploy log", () => {
  test("names the action, the resource and why, as AWS words it", () => {
    const log = [
      `error: AccessDenied: User: ${role} is not authorized to perform: s3:CreateBucket on resource: "arn:aws:s3:::other-bucket" because no identity-based policy allows the s3:CreateBucket action`,
      `   Error: User: ${role} is not authorized to perform: lambda:CreateFunction on resource: arn:aws:lambda:eu-west-1:123456789012:function:x with an explicit deny in a permissions boundary`,
    ].join("\n");
    expect(deniedActionsFrom(log)).toEqual([
      { action: "s3:CreateBucket", resource: "arn:aws:s3:::other-bucket", because: "role" },
      {
        action: "lambda:CreateFunction",
        resource: "arn:aws:lambda:eu-west-1:123456789012:function:x",
        because: "boundary",
      },
    ]);
  });

  test("an organisation policy is told apart", () => {
    const log = `User: ${role} is not authorized to perform: ec2:RunInstances on resource: * with an explicit deny in a service control policy`;
    expect(deniedActionsFrom(log)[0]?.because).toBe("organisation");
  });

  test("the same refusal repeated many times is listed once", () => {
    const line = `User: ${role} is not authorized to perform: iam:PassRole on resource: arn:aws:iam::123456789012:role/r`;
    expect(deniedActionsFrom(Array(50).fill(line).join("\n"))).toHaveLength(1);
  });

  test("colour codes and timestamps around the message do not matter", () => {
    const line = `2026-11-18T21:41:09.123Z \u001b[31m|  Error\u001b[0m User: ${role} is not authorized to perform: dynamodb:CreateTable on resource: arn:aws:dynamodb:eu-west-1:123456789012:table/t`;
    expect(deniedActionsFrom(line)).toEqual([
      {
        action: "dynamodb:CreateTable",
        resource: "arn:aws:dynamodb:eu-west-1:123456789012:table/t",
      },
    ]);
  });

  test("a log with no refusals gives nothing, and an unrelated failure is not mistaken for one", () => {
    expect(
      deniedActionsFrom("astro: command not found\nerror: script build exited with code 127"),
    ).toEqual([]);
    expect(deniedActionsFrom("")).toEqual([]);
    expect(deniedActionsFrom("not authorized to perform: lowercase-only")).toEqual([]);
  });

  test("at most a handful are kept, and a huge log cannot hang or flood", () => {
    const many = Array.from(
      { length: 200 },
      (_, i) =>
        `User: ${role} is not authorized to perform: s3:Action${i} on resource: arn:aws:s3:::b${i}`,
    ).join("\n");
    expect(deniedActionsFrom(many)).toHaveLength(15);
    const started = Date.now();
    deniedActionsFrom("x".repeat(10_000_000));
    expect(Date.now() - started).toBeLessThan(1500);
  });

  test("keeps nothing from the log but the action, the resource and the reason", () => {
    const secretish = `token=ghs_SECRETSECRET User: ${role} is not authorized to perform: s3:GetObject on resource: arn:aws:s3:::b/k because no identity-based policy allows it`;
    const out = JSON.stringify(deniedActionsFrom(secretish));
    expect(out).not.toContain("ghs_SECRET");
  });
});
