/**
 * The IAM policy SST documents for deploying (sst.dev/docs/iam-credentials), written out once.
 *
 * SST lists three groups: what it needs to bootstrap an account and region (the state and asset buckets, the asset
 * repository, two SSM parameters), what its CLI needs (secrets, the Live socket), and a "Deployments" statement
 * that is only a template, `*` on `*`, for the person to customise. This is that policy with the template left as
 * SST ships it, so the role can deploy any app. It is not a minimal policy and it does not pretend to be one.
 */
export type SstPolicy = {
  Version: "2012-10-17";
  Statement: { Sid: string; Effect: "Allow"; Action: string[]; Resource: string[] }[];
};

export function sstDeployPolicy(input: { account: string; region: string }): SstPolicy {
  if (!/^\d{12}$/.test(input.account)) throw new Error("Invalid AWS account id");
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(input.region)) throw new Error("Invalid AWS region");
  const { account, region } = input;
  const bucketAdmin = [
    "s3:CreateBucket",
    "s3:PutBucketVersioning",
    "s3:PutBucketNotification",
    "s3:PutBucketPolicy",
    "s3:DeleteObject",
    "s3:GetObject",
    "s3:ListBucket",
    "s3:PutObject",
  ];
  return {
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "ManageBootstrapStateBucket",
        Effect: "Allow",
        Action: [...bucketAdmin, "s3:DeleteObjectVersion", "s3:ListBucketVersions"],
        Resource: ["arn:aws:s3:::sst-state-*"],
      },
      {
        Sid: "ManageBootstrapAssetBucket",
        Effect: "Allow",
        Action: bucketAdmin,
        Resource: ["arn:aws:s3:::sst-asset-*"],
      },
      {
        Sid: "ManageBootstrapECRRepo",
        Effect: "Allow",
        Action: ["ecr:CreateRepository", "ecr:DescribeRepositories"],
        Resource: [`arn:aws:ecr:${region}:${account}:repository/sst-asset`],
      },
      {
        Sid: "ManageBootstrapSSMParameter",
        Effect: "Allow",
        Action: ["ssm:GetParameters", "ssm:PutParameter"],
        Resource: [
          `arn:aws:ssm:${region}:${account}:parameter/sst/passphrase/*`,
          `arn:aws:ssm:${region}:${account}:parameter/sst/bootstrap`,
        ],
      },
      {
        Sid: "Deployments",
        Effect: "Allow",
        Action: ["*"],
        Resource: ["*"],
      },
      {
        Sid: "ManageSecrets",
        Effect: "Allow",
        Action: [
          "ssm:DeleteParameter",
          "ssm:GetParameter",
          "ssm:GetParameters",
          "ssm:GetParametersByPath",
          "ssm:PutParameter",
          "ssm:AddTagsToResource",
          "ssm:ListTagsForResource",
        ],
        Resource: [`arn:aws:ssm:${region}:${account}:parameter/sst/*`],
      },
      {
        Sid: "LiveLambdaSocketConnection",
        Effect: "Allow",
        Action: ["appsync:EventSubscribe", "appsync:EventPublish", "appsync:EventConnect"],
        Resource: ["*"],
      },
    ],
  };
}
