import { sstDeployPolicy } from "./sst-policy";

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
  /** The repository. Omit it with `anyRepo` to trust every repository of the owner. */
  repo?: string;
  /**
   * Trust all of the owner's repositories (on the allowed branches), as SST's GitHub Actions guide does for one
   * role shared by an account. Only branch rules are allowed with it: a wildcard must never cover pull requests.
   */
  anyRepo?: boolean;
  ownerId?: number;
  repoId?: number;
  subjectFormat: "immutable" | "legacy";
  allow: RoleAllowRule[];
  roleName: string;
  managedPolicyArns: string[];
  /** Policies written into the role itself, for a role that should do less than a managed policy gives it. */
  inlinePolicies?: { name: string; document: object }[];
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
/** Subject prefixes that identify the repository (one) or, with `anyRepo`, every repository of the owner. */
function repoPrefixes(options: OidcRoleTemplateOptions): string[] {
  if (options.anyRepo) {
    // GitHub's immutable subjects name the owner by id; repositories made before that format keep the name only.
    return [
      ...(options.ownerId !== undefined ? [`repo:${options.owner}@${options.ownerId}/*`] : []),
      `repo:${options.owner}/*`,
    ];
  }
  return [repoPrefix(options)];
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
  if (options.anyRepo) {
    if (options.allow.some((rule) => !("branch" in rule)))
      throw new Error("A role for every repository may only allow branches");
  } else assertName(options.repo ?? "", "repository");
  assertName(options.roleName, "role name");
  if (
    !Number.isInteger(options.maxSessionSeconds) ||
    options.maxSessionSeconds < 3600 ||
    options.maxSessionSeconds > 43200
  )
    throw new Error("maxSessionSeconds must be between 3600 and 43200");
  const prefixes = repoPrefixes(options);
  const subjects = prefixes.flatMap((prefix) =>
    options.allow.map((rule) => {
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
    }),
  );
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
    DeployRole: {
      Type: "AWS::IAM::Role",
      Properties: {
        RoleName: options.roleName,
        MaxSessionDuration: options.maxSessionSeconds,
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
                  ...(options.anyRepo
                    ? {}
                    : { "token.actions.githubusercontent.com:sub": subjects }),
                },
                ...(options.anyRepo
                  ? { StringLike: { "token.actions.githubusercontent.com:sub": subjects } }
                  : {}),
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
    },
  };
}

/** Serializes a CloudFormation template to JSON for download or inspection. */
export function toJson(template: Template): string {
  return JSON.stringify(template, null, 2);
}

/**
 * Produces a static, parameterized CloudFormation template suitable for hosting in a public
 * read-only Amazon S3 bucket and launching via AWS CloudFormation Quick-Create URLs
 * (`#/stacks/quickcreate?templateURL=https://...s3.../v1/...&param_GitHubOwner=...`).
 *
 * Uses `${AWS::AccountId}`, `${AWS::Region}`, and `${AWS::Partition}` so the same audited
 * template works across any user's AWS account and region without dynamic template generation.
 */
export function parameterizedOidcRoleTemplate(provider: "github" | "gitlab"): Template {
  const isGitLab = provider === "gitlab";
  const host = isGitLab ? "gitlab.com" : "token.actions.githubusercontent.com";
  const audience = isGitLab ? "https://sts.amazonaws.com" : "sts.amazonaws.com";
  const ownerParam = isGitLab ? "GitLabNamespace" : "GitHubOwner";
  const defaultRoleName = isGitLab ? "ezzo-low-gitlab" : "ezzo-low-deploy";

  const basePolicy = sstDeployPolicy({ account: "000000000000", region: "eu-west-1" });
  const portablePolicy = {
    ...basePolicy,
    Statement: basePolicy.Statement.map((stmt) => ({
      ...stmt,
      Resource: stmt.Resource.map((res) => {
        if (res.includes("000000000000") || res.includes("eu-west-1")) {
          return {
            "Fn::Sub": res
              .replaceAll("000000000000", "$" + "{AWS::AccountId}")
              .replaceAll("eu-west-1", "$" + "{AWS::Region}"),
          };
        }
        return res;
      }),
    })),
  };

  return {
    AWSTemplateFormatVersion: "2010-09-09",
    Description: isGitLab
      ? "Ezzo Low - GitLab CI OIDC deploy role for SST v4"
      : "Ezzo Low - GitHub Actions OIDC deploy role for SST v4",
    Parameters: {
      [ownerParam]: {
        Type: "String",
        AllowedPattern: "^[A-Za-z0-9_.-]{1,64}$",
        ConstraintDescription: isGitLab
          ? "Must be a valid GitLab username or top-level group name."
          : "Must be a valid GitHub username or organization name.",
        Description: isGitLab
          ? "GitLab username or group allowed to assume this deploy role."
          : "GitHub username or organization allowed to assume this deploy role.",
      },
      Branch: {
        Type: "String",
        Default: "main",
        AllowedPattern: "^[^:*]+$",
        ConstraintDescription: "Branch name cannot contain ':' or '*'.",
        Description: "Git branch allowed to assume this deploy role.",
      },
      RoleName: {
        Type: "String",
        Default: defaultRoleName,
        AllowedPattern: "^[A-Za-z0-9_.-]{1,64}$",
        ConstraintDescription: "Must be a valid IAM role name (1-64 characters).",
        Description: "Name of the IAM deploy role to create in your AWS account.",
      },
      CreateOidcProvider: {
        Type: "String",
        AllowedValues: ["true", "false"],
        Default: "true",
        Description: `Set to false if your AWS account already has the ${host} OIDC identity provider.`,
      },
    },
    Conditions: {
      CreateProviderCondition: { "Fn::Equals": [{ Ref: "CreateOidcProvider" }, "true"] },
    },
    Resources: {
      OidcProvider: {
        Type: "AWS::IAM::OIDCProvider",
        Condition: "CreateProviderCondition",
        DeletionPolicy: "Retain",
        UpdateReplacePolicy: "Retain",
        Properties: {
          Url: `https://${host}`,
          ClientIdList: [audience],
        },
      },
      DeployRole: {
        Type: "AWS::IAM::Role",
        Properties: {
          RoleName: { Ref: "RoleName" },
          MaxSessionDuration: 3600,
          Policies: [{ PolicyName: "sst-deploy", PolicyDocument: portablePolicy }],
          AssumeRolePolicyDocument: {
            Version: "2012-10-17",
            Statement: [
              {
                Effect: "Allow",
                Principal: {
                  Federated: {
                    "Fn::If": [
                      "CreateProviderCondition",
                      { "Fn::GetAtt": ["OidcProvider", "Arn"] },
                      {
                        "Fn::Sub": `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:oidc-provider/${host}`,
                      },
                    ],
                  },
                },
                Action: "sts:AssumeRoleWithWebIdentity",
                Condition: {
                  StringEquals: {
                    [`${host}:aud`]: audience,
                  },
                  StringLike: {
                    [`${host}:sub`]: {
                      "Fn::Sub": isGitLab
                        ? `project_path:\${GitLabNamespace}/*:ref_type:branch:ref:\${Branch}`
                        : `repo:\${GitHubOwner}/*:ref:refs/heads/\${Branch}`,
                    },
                  },
                },
              },
            ],
          },
        },
      },
    },
    Outputs: {
      RoleArn: {
        Description: "Copy this Role ARN into Ezzo Low (Step 2) to enable cloud previews.",
        Value: { "Fn::GetAtt": ["DeployRole", "Arn"] },
      },
    },
  };
}
