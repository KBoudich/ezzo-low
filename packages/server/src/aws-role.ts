import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { oidcRoleTemplate, sstDeployPolicy, toJson } from "@ezzo-low/trust";
import { z } from "zod";
import { AwsError, identityFor, PROFILE } from "./aws";
import { loadPreview, type PreviewGitHub, type PreviewService } from "./preview";
import { exec, type Runner } from "./runner";
import { StackError } from "./stacks";

/** The repository variable the deploy workflow reads to know which role to assume. */
export const AWS_ROLE_VARIABLE = "AWS_ROLE_ARN";

const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;
const OIDC_PROVIDER = "token.actions.githubusercontent.com";

export type RoleStatus =
  | { state: "none" }
  | { state: "running"; step: string }
  | { state: "failed"; error: string }
  | { state: "done"; roleArn: string; account: string; stackName: string; at: string };

const Saved = z.object({
  /** The repository the role was set up for. It is not "done" for a different repository. */
  repoId: z.number().optional(),
  roleArn: z.string(),
  account: z.string(),
  stackName: z.string(),
  at: z.string(),
  /** Records from when each stack had its own role do not have this, and are not used. */
  shared: z.literal(true),
});

const fileOf = (homeDir: string, stackId: string) =>
  join(homeDir, "stacks", stackId, "aws-role.json");

/**
 * One role per AWS account and GitHub owner, shared by every stack, as in SST's GitHub Actions guide. The owner
 * is a GitHub login (letters, digits and hyphens), so the names are safe.
 */
export const roleNameFor = (owner: string) => `ezzo-low-deploy-${owner}`.slice(0, 64);
export const awsStackNameFor = (owner: string) => `ezzo-low-deploy-${owner}`.slice(0, 128);

/** The last line or two of what the AWS CLI said, which names the problem and carries no secrets. */
const reason = (stderr: string) =>
  stderr
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-2)
    .join(" ")
    .slice(0, 300);

/**
 * Sets up, in the person's own AWS account and with their own AWS profile, the role GitHub Actions assumes to
 * deploy, then tells the repository about it. It is gated like a dev-stage deploy: a profile, and the account
 * id typed by the person, checked again against what AWS says.
 *
 * The role is made once per account and GitHub owner. A second stack finds it and just points its repository at
 * it, so changing a stack never needs a change to the role.
 */
export function createAwsRoleService(options: {
  homeDir: string;
  runner: Runner;
  github: () => PreviewGitHub | undefined;
  previews: PreviewService;
  /** The stack's AWS region, where the role's CloudFormation stack is made. */
  stack: (stackId: string) => Promise<{ region: string }>;
}) {
  const running = new Map<string, { step: string }>();
  const failed = new Map<string, string>();
  const jobs = new Map<string, Promise<void>>();

  async function status(stackId: string): Promise<RoleStatus> {
    const live = running.get(stackId);
    if (live) return { state: "running", step: live.step };
    const error = failed.get(stackId);
    if (error) return { state: "failed", error };
    try {
      const saved = Saved.parse(
        JSON.parse(await readFile(fileOf(options.homeDir, stackId), "utf8")),
      );
      const record = await loadPreview(options.homeDir, stackId);
      if (!record || (saved.repoId !== undefined && saved.repoId !== record.repo.id))
        return { state: "none" };
      const { repoId: _repoId, shared: _shared, ...rest } = saved;
      return { state: "done", ...rest };
    } catch {
      return { state: "none" };
    }
  }

  async function job(stackId: string, input: { profile: string; account: string; repoId: number }) {
    const step = (text: string) => running.set(stackId, { step: text });
    try {
      // The repository checked when this was requested must still be the one linked, and still ours.
      const stillOurs = async () => {
        const current = await loadPreview(options.homeDir, stackId);
        if (!current?.createdByUs || current.repo.id !== input.repoId)
          throw new Error("The repository for this stack changed, so nothing more was done.");
        return current;
      };
      const record = await stillOurs();
      const github = options.github();
      if (!github) throw new Error("The GitHub connection is gone");
      const { region } = await options.stack(stackId);
      if (!REGION.test(region)) throw new Error("The stack's AWS region is not valid");
      const env = { AWS_PAGER: "", AWS_REGION: region };
      const aws = (args: string[], timeoutMs: number) =>
        exec(options.runner, ["aws", ...args, "--profile", input.profile], { env, timeoutMs });
      const roleName = roleNameFor(record.repo.owner);
      const name = awsStackNameFor(record.repo.owner);
      const roleArnPattern = new RegExp(`^arn:aws:iam::${input.account}:role/[\\w+=,.@/-]+$`);

      step("Looking for the deploy role in your AWS account");
      const found = await aws(
        ["iam", "get-role", "--role-name", roleName, "--query", "Role.Arn", "--output", "text"],
        30_000,
      );
      let roleArn = "";
      if (found.code === 0) {
        // Made earlier, for another stack: nothing to change in AWS.
        roleArn = found.stdout.trim();
      } else if (!/NoSuchEntity/.test(found.stderr)) {
        throw new Error(`AWS refused: ${reason(found.stderr) || "no answer from AWS"}`);
      }

      if (roleArn === "") {
        step("Looking for GitHub's identity provider in your AWS account");
        const providers = await aws(
          ["iam", "list-open-id-connect-providers", "--output", "json"],
          30_000,
        );
        if (providers.code !== 0) throw new Error(`AWS refused: ${reason(providers.stderr)}`);
        const existing = (
          JSON.parse(providers.stdout || "{}") as { OpenIDConnectProviderList?: { Arn: string }[] }
        ).OpenIDConnectProviderList?.find((p) =>
          p.Arn.endsWith(`oidc-provider/${OIDC_PROVIDER}`),
        )?.Arn;

        // If this role's stack made GitHub's provider, keep "creating" it so an update does not remove it (it is
        // also retained on delete). If the account already had one, never touch it.
        const owned =
          existing !== undefined &&
          (
            await aws(
              [
                "cloudformation",
                "describe-stack-resource",
                "--stack-name",
                name,
                "--logical-resource-id",
                "GitHubOidcProvider",
                "--region",
                region,
                "--output",
                "json",
              ],
              30_000,
            )
          ).code === 0;
        const createProvider = existing === undefined || owned;

        // SST's documented policy, and trust for this GitHub owner's repositories on their default branch.
        const template = oidcRoleTemplate({
          owner: record.repo.owner,
          ownerId: record.repo.ownerId,
          anyRepo: true,
          subjectFormat: "immutable",
          allow: [{ branch: record.repo.defaultBranch }],
          roleName,
          managedPolicyArns: [],
          inlinePolicies: [
            { name: "sst-deploy", document: sstDeployPolicy({ account: input.account, region }) },
          ],
          maxSessionSeconds: 3600,
          createOidcProvider: createProvider,
        });
        const templatePath = join(options.homeDir, "stacks", stackId, "aws-role-template.json");
        await writeFile(templatePath, toJson(template));

        // Credentials can change between the check and now (an SSO login, a credential process): ask again.
        const again = await identityFor(options.runner, input.profile);
        if (again.account !== input.account)
          throw new Error(
            "The AWS profile now belongs to a different account, so nothing was created.",
          );
        await stillOurs();

        step("Creating the role in your AWS account (this takes about a minute)");
        const deployed = await aws(
          [
            "cloudformation",
            "deploy",
            "--template-file",
            templatePath,
            "--stack-name",
            name,
            "--region",
            region,
            "--capabilities",
            "CAPABILITY_NAMED_IAM",
            "--no-fail-on-empty-changeset",
            "--parameter-overrides",
            `CreateOidcProvider=${createProvider}`,
            `ExistingProviderArn=${createProvider ? "" : (existing ?? "")}`,
          ],
          10 * 60_000,
        );
        if (deployed.code !== 0)
          throw new Error(`AWS could not create the role: ${reason(deployed.stderr)}`);

        step("Reading the role's address");
        const described = await aws(
          [
            "cloudformation",
            "describe-stacks",
            "--stack-name",
            name,
            "--region",
            region,
            "--output",
            "json",
          ],
          30_000,
        );
        if (described.code !== 0) throw new Error(`AWS refused: ${reason(described.stderr)}`);
        roleArn =
          (
            JSON.parse(described.stdout || "{}") as {
              Stacks?: { Outputs?: { OutputKey: string; OutputValue: string }[] }[];
            }
          ).Stacks?.[0]?.Outputs?.find((o) => o.OutputKey === "RoleArn")?.OutputValue ?? "";
      }
      // The role must be in the account the person confirmed; anything else is not written anywhere.
      if (!roleArnPattern.test(roleArn))
        throw new Error("AWS did not return a role in the account you confirmed");

      step("Telling your repository about the role");
      await stillOurs();
      try {
        await github.setActionsVariable({
          owner: record.repo.owner,
          repo: record.repo.name,
          name: AWS_ROLE_VARIABLE,
          value: roleArn,
        });
      } catch (error: unknown) {
        const status = (error as { status?: number }).status;
        throw new Error(
          status === 401 || status === 403 || status === 404
            ? `The role is ready (${roleArn}), but the token may not set repository variables. It needs "Variables: Read and write". Make a new token with "Connect GitHub", then try again.`
            : `The role is ready (${roleArn}), but GitHub would not take the variable.`,
        );
      }

      await writeFile(
        fileOf(options.homeDir, stackId),
        `${JSON.stringify({ repoId: input.repoId, shared: true, roleArn, account: input.account, stackName: name, at: new Date().toISOString() })}\n`,
      );
      failed.delete(stackId);
    } catch (error) {
      failed.set(stackId, error instanceof Error ? error.message : "Something went wrong");
    } finally {
      running.delete(stackId);
    }
  }

  return {
    status,

    /**
     * Starts setting up the role. Everything that can be refused is refused here, before AWS is touched; the
     * work itself runs in the background and is followed with `status`.
     */
    async start(
      stackId: string,
      input: { profile: string; confirmAccountId: string },
    ): Promise<RoleStatus> {
      if (running.has(stackId)) throw new StackError("The role is already being set up", 409);
      // Claim the slot before the first await, so two requests cannot both get past the check above.
      running.set(stackId, { step: "Checking" });
      let identity: Awaited<ReturnType<typeof identityFor>>;
      let repoId = 0;
      try {
        if (!options.github())
          throw new StackError(
            'GitHub is not connected. Open "Test in cloud" and choose "Connect GitHub".',
            409,
          );
        const record = await loadPreview(options.homeDir, stackId);
        if (!record) throw new StackError("Create or link a repository first", 409);
        if (!record.createdByUs)
          throw new StackError(
            `This role is only set up for repositories ezzo-low created. For ${record.repo.owner}/${record.repo.name}, create the role yourself and set the ${AWS_ROLE_VARIABLE} repository variable (see the README).`,
            409,
          );
        repoId = record.repo.id;
        if (!PROFILE.test(input.profile)) throw new StackError("Invalid AWS profile name");
        try {
          // Ask AWS who this profile is now and compare with what the person typed. The screen is not trusted.
          identity = await identityFor(options.runner, input.profile);
        } catch (error) {
          if (error instanceof AwsError) throw new StackError(error.message, 409);
          throw error;
        }
        if (identity.account !== input.confirmAccountId)
          throw new StackError(
            `The profile belongs to account ${identity.account}, not the one you confirmed`,
            409,
          );
      } catch (error) {
        running.delete(stackId);
        throw error;
      }
      failed.delete(stackId);
      running.set(stackId, { step: "Starting" });
      jobs.set(
        stackId,
        job(stackId, { profile: input.profile, account: identity.account, repoId }).finally(() =>
          jobs.delete(stackId),
        ),
      );
      return { state: "running", step: "Starting" };
    },

    /** Resolves when the stack's background job has finished. For tests and a clean shutdown. */
    settled: (stackId: string) => jobs.get(stackId) ?? Promise.resolve(),
  };
}

export type AwsRoleService = ReturnType<typeof createAwsRoleService>;
