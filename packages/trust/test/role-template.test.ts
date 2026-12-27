import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parameterizedOidcRoleTemplate, toJson } from "../src/role-template";

describe("parameterizedOidcRoleTemplate", () => {
  test("GitHub template matches committed cfn/github-oidc-role.json and uses AWS pseudo-parameters", () => {
    const template = parameterizedOidcRoleTemplate("github");
    const serialized = toJson(template);
    const committed = JSON.parse(
      readFileSync(resolve(import.meta.dir, "../cfn/github-oidc-role.json"), "utf8"),
    );
    expect(template).toEqual(committed);
    expect(serialized).toContain('"GitHubOwner"');
    expect(serialized).toContain('"CreateOidcProvider"');
    expect(serialized).toContain(`repo:\${GitHubOwner}/*:ref:refs/heads/\${Branch}`);
    expect(serialized).toContain(`\${AWS::AccountId}`);
    expect(serialized).toContain(`\${AWS::Region}`);
    expect(serialized).not.toContain("000000000000");
  });

  test("GitLab template matches committed cfn/gitlab-oidc-role.json and uses AWS pseudo-parameters", () => {
    const template = parameterizedOidcRoleTemplate("gitlab");
    const serialized = toJson(template);
    const committed = JSON.parse(
      readFileSync(resolve(import.meta.dir, "../cfn/gitlab-oidc-role.json"), "utf8"),
    );
    expect(template).toEqual(committed);
    expect(serialized).toContain('"GitLabNamespace"');
    expect(serialized).toContain('"CreateOidcProvider"');
    expect(serialized).toContain(
      `project_path:\${GitLabNamespace}/*:ref_type:branch:ref:\${Branch}`,
    );
    expect(serialized).toContain(`\${AWS::AccountId}`);
    expect(serialized).toContain(`\${AWS::Region}`);
    expect(serialized).not.toContain("000000000000");
  });
});
