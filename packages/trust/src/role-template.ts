/**
 * Allow one branch, environment, or pull-request subject for the repository. With
 * `{ pullRequests: true }`, anyone who can push a branch to the repository can open
 * a pull request whose workflow assumes this role with its full permissions. Use that
 * only for limited permissions or a sandbox account; a protected `{ environment }`
 * is the safer production choice.
 */
export type RoleAllowRule = { branch: string } | { environment: string } | { pullRequests: true };
/** Inputs used to produce a customer-owned CloudFormation OIDC role template. */
export type OidcRoleTemplateOptions = {
  owner: string;
  repo: string;
  ownerId?: number;
  repoId?: number;
  subjectFormat: "immutable" | "legacy";
  allow: RoleAllowRule[];
  roleName: string;
  managedPolicyArns: string[];
  /** Policies written into the role itself, for a role that should do less than a managed policy gives it. */
  inlinePolicies?: { name: string; document: object }[];
  /** A permissions boundary policy created in the same stack, for the roles the deploy role creates. */
  boundaryPolicy?: { name: string; document: object };
  permissionsBoundaryArn?: string;
  maxSessionSeconds: number;
  createOidcProvider: boolean;
};
type Template = Record<string, unknown>;

function assertName(value: string, label: string): void {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(value)) throw new Error(`Invalid ${label}`);
}
/** IAM allows policy names up to 128 characters. */
function assertPolicyName(value: string, label: string): void {
  if (!/^[A-Za-z0-9_+=,.@-]{1,128}$/.test(value)) throw new Error(`Invalid ${label}`);
}
function repoPrefix(options: OidcRoleTemplateOptions): string {
  if (options.subjectFormat === "immutable") {
    if (options.ownerId === undefined || options.repoId === undefined)
      throw new Error("Immutable subjects require ownerId and repoId");
    return `repo:${options.owner}@${options.ownerId}/${options.repo}@${options.repoId}`;
  }
  return `repo:${options.owner}/${options.repo}`;
}

/** Creates a least-subject CloudFormation trust template; throws on invalid identity or session inputs. */
export function oidcRoleTemplate(options: OidcRoleTemplateOptions): Template {
  assertName(options.owner, "owner");
  assertName(options.repo, "repository");
  assertName(options.roleName, "role name");
  if (options.boundaryPolicy) assertPolicyName(options.boundaryPolicy.name, "boundary policy name");
  if (
    !Number.isInteger(options.maxSessionSeconds) ||
    options.maxSessionSeconds < 3600 ||
    options.maxSessionSeconds > 43200
  )
    throw new Error("maxSessionSeconds must be between 3600 and 43200");
  const prefix = repoPrefix(options);
  const subjects = options.allow.map((rule) => {
    if ("branch" in rule) {
      if (!rule.branch || rule.branch.includes(":") || rule.branch.includes("*"))
        throw new Error("Invalid branch");
      return `${prefix}:ref:refs/heads/${rule.branch}`;
    }
    if ("environment" in rule) {
      if (!rule.environment || rule.environment.includes(":"))
        throw new Error("Invalid environment");
      return `${prefix}:environment:${rule.environment}`;
    }
    return `${prefix}:pull_request`;
  });
  if (subjects.length === 0) throw new Error("At least one subject rule is required");
  const resources: Record<string, unknown> = {
    GitHubOidcProvider: {
      Type: "AWS::IAM::OIDCProvider",
      Condition: "CreateProviderCondition",
      // One provider per account is shared by every GitHub role in it. Deleting this stack, or a later
      // update that stops creating it, must never delete it.
      DeletionPolicy: "Retain",
      UpdateReplacePolicy: "Retain",
      Properties: {
        Url: "https://token.actions.githubusercontent.com",
        ClientIdList: ["sts.amazonaws.com"],
      },
    },
    ...(options.boundaryPolicy
      ? {
          BoundaryPolicy: {
            Type: "AWS::IAM::ManagedPolicy",
            Properties: {
              ManagedPolicyName: options.boundaryPolicy.name,
              Description: "Caps every role the deploy role creates",
              PolicyDocument: options.boundaryPolicy.document,
            },
          },
        }
      : {}),
    DeployRole: {
      Type: "AWS::IAM::Role",
      // The boundary must exist before the deploy role can be used to create anything under it.
      ...(options.boundaryPolicy ? { DependsOn: ["BoundaryPolicy"] } : {}),
      Properties: {
        RoleName: options.roleName,
        MaxSessionDuration: options.maxSessionSeconds,
        ...(options.permissionsBoundaryArn
          ? { PermissionsBoundary: options.permissionsBoundaryArn }
          : {}),
        ManagedPolicyArns: options.managedPolicyArns,
        ...(options.inlinePolicies?.length
          ? {
              Policies: options.inlinePolicies.map((p) => {
                assertPolicyName(p.name, "policy name");
                return { PolicyName: p.name, PolicyDocument: p.document };
              }),
            }
          : {}),
        AssumeRolePolicyDocument: {
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: {
                Federated: {
                  "Fn::If": [
                    "CreateProviderCondition",
                    { "Fn::GetAtt": ["GitHubOidcProvider", "Arn"] },
                    { Ref: "ExistingProviderArn" },
                  ],
                },
              },
              Action: "sts:AssumeRoleWithWebIdentity",
              Condition: {
                StringEquals: {
                  "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
                  "token.actions.githubusercontent.com:sub": subjects,
                },
              },
            },
          ],
        },
      },
    },
  };
  // IAM allows only one provider per issuer URL in an account; reuse its ARN when this stack must not create another.
  return {
    AWSTemplateFormatVersion: "2010-09-09",
    Description: "GitHub Actions OIDC deploy role",
    Parameters: {
      CreateOidcProvider: {
        Type: "String",
        AllowedValues: ["true", "false"],
        Default: options.createOidcProvider ? "true" : "false",
        Description:
          "Set true only if this AWS account does not already have the GitHub OIDC provider.",
      },
      ExistingProviderArn: {
        Type: "String",
        Default: "",
        Description: "ARN of the existing GitHub OIDC provider when creation is disabled.",
      },
    },
    Rules: {
      ExistingProviderRequiredWhenReusing: {
        RuleCondition: { "Fn::Equals": [{ Ref: "CreateOidcProvider" }, "false"] },
        Assertions: [
          {
            Assert: { "Fn::Not": [{ "Fn::Equals": [{ Ref: "ExistingProviderArn" }, ""] }] },
            AssertDescription:
              "ExistingProviderArn must be provided when CreateOidcProvider is false.",
          },
        ],
      },
    },
    Conditions: {
      CreateProviderCondition: { "Fn::Equals": [{ Ref: "CreateOidcProvider" }, "true"] },
    },
    Resources: resources,
    Outputs: {
      RoleArn: {
        Description: "Role ARN for the deployment workflow",
        Value: { "Fn::GetAtt": ["DeployRole", "Arn"] },
      },
      ...(options.boundaryPolicy
        ? {
            BoundaryArn: {
              Description: "Permissions boundary the deployed app's roles must carry",
              Value: { Ref: "BoundaryPolicy" },
            },
          }
        : {}),
    },
  };
}

/** Serializes a CloudFormation template to JSON for download or inspection. */
export function toJson(template: Template): string {
  return JSON.stringify(template, null, 2);
}
