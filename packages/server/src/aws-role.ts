import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type NameProblem,
  oidcRoleTemplate,
  type ScopedPolicies,
  StageLostInNamesError,
  scopedDeployPolicies,
  toJson,
  UnsupportedKindError,
} from "@ezzo-low/trust";
import { z } from "zod";
import { AwsError, identityFor, PROFILE } from "./aws";
import { loadPreview, type PreviewGitHub, type PreviewService } from "./preview";
import { exec, type Runner } from "./runner";
import { StackError } from "./stacks";

/** The repository variable the deploy workflow reads to know which role to assume. */
export const AWS_ROLE_VARIABLE = "AWS_ROLE_ARN";
/** Full access. Only used when the person explicitly chooses it; the default is a role scoped to this app. */
export const ROLE_POLICY_ARN = "arn:aws:iam::aws:policy/AdministratorAccess";
/** Tells the deploy workflow which permissions boundary SST must put on the roles it creates. */
export const BOUNDARY_VARIABLE = "AWS_PERMISSIONS_BOUNDARY_ARN";

export type RoleMode = "scoped" | "full";

const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;
const OIDC_PROVIDER = "token.actions.githubusercontent.com";

export type RoleStatus =
  | { state: "none" }
  | { state: "running"; step: string }
  | { state: "failed"; error: string }
  | {
      state: "done";
      roleArn: string;
      account: string;
      stackName: string;
      at: string;
      /** "scoped" for a role limited to this app and stage; "full" for AdministratorAccess. */
      mode: RoleMode;
      /** The AWS services a scoped role may use. */
      services?: string[];
      stage?: string;
    };

const Saved = z.object({
  /** The repository the role was made for. A role is not "done" for a different repository. */
  repoId: z.number().optional(),
  roleArn: z.string(),
  account: z.string(),
  stackName: z.string(),
  at: z.string(),
  // Roles made before the scoped option existed were full access.
  mode: z.enum(["scoped", "full"]).default("full"),
  services: z.array(z.string()).optional(),
  stage: z.string().optional(),
});

const fileOf = (homeDir: string, stackId: string) =>
  join(homeDir, "stacks", stackId, "aws-role.json");

/** Names are derived from the validated stack id, never from free text. */
export const roleNameFor = (stackId: string) => `ezzo-low-${stackId}`.slice(0, 64);
export const awsStackNameFor = (stackId: string) => `ezzo-low-${stackId}-github`.slice(0, 128);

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
 * Creates, in the person's own AWS account and with their own AWS profile, the role GitHub Actions assumes to
 * deploy, then tells the repository about it. It is gated like a dev-stage deploy: a profile, and the account
 * id typed by the person, checked again against what AWS says.
 */
export function createAwsRoleService(options: {
  homeDir: string;
  runner: Runner;
  github: () => PreviewGitHub | undefined;
  previews: PreviewService;
  /** What the stack contains: its AWS region, the app name and the kinds of its components. */
  stack: (stackId: string) => Promise<{
    region: string;
    app: string;
    kinds: string[];
    /** Each component's name and kind, so names SST would shorten until the stage is lost are refused. */
    components?: { name: string; kind: string }[];
    /** True when any component has a custom domain, which needs certificates and DNS permissions. */
    customDomain?: boolean;
  }>;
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
      const { repoId: _repoId, ...rest } = saved;
      return { state: "done", ...rest };
    } catch {
      return { state: "none" };
    }
  }

  async function job(
    stackId: string,
    input: { profile: string; account: string; repoId: number; mode: RoleMode },
  ) {
    const step = (text: string) => running.set(stackId, { step: text });
    try {
      // The repository checked when this was requested must still be the one linked, and still ours: a role with
      // full access is only ever made for it.
      const stillOurs = async () => {
        const current = await loadPreview(options.homeDir, stackId);
        if (!current?.createdByUs || current.repo.id !== input.repoId)
          throw new Error("The repository for this stack changed, so nothing more was done.");
        return current;
      };
      const record = await stillOurs();
      const github = options.github();
      if (!github) throw new Error("The GitHub connection is gone");
      const { region, app, kinds, components, customDomain } = await options.stack(stackId);
      if (!REGION.test(region)) throw new Error("The stack's AWS region is not valid");
      const env = { AWS_PAGER: "", AWS_REGION: region };
      const aws = (args: string[], timeoutMs: number) =>
        exec(options.runner, ["aws", ...args, "--profile", input.profile], { env, timeoutMs });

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

      // Provider ownership. If this stack made GitHub's provider, keep "creating" it so an update does not
      // remove it (it is also retained on delete). If the account already had one, never touch it.
      const owned =
        existing !== undefined &&
        (
          await aws(
            [
              "cloudformation",
              "describe-stack-resource",
              "--stack-name",
              awsStackNameFor(stackId),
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

      // Only workflows of this exact repository (by id, so a re-created or renamed one is refused),
      // running on its default branch, can assume the role.
      // The default: a role that can only do what this app and stage need, with the boundary that caps the
      // roles SST creates. Full access is only used when the person chose it.
      // SST writes /sst/bootstrap once it has set up the shared buckets in a region. When it exists, the role does
      // not get the permissions that only that first setup needs.
      let bootstrapped = false;
      if (input.mode === "scoped") {
        const check = await aws(
          ["ssm", "get-parameter", "--name", "/sst/bootstrap", "--region", region],
          30_000,
        );
        if (check.code === 0) bootstrapped = true;
        // Only "it is not there" means not bootstrapped. Any other failure (no permission, throttling, a lost
        // connection) says nothing, and guessing "not bootstrapped" would hand out the bootstrap permissions.
        else if (!/ParameterNotFound/.test(check.stderr))
          throw new Error(
            `Could not check whether SST is already set up in this account, so no role was made: ${reason(check.stderr) || "no answer from AWS"}`,
          );
      }
      const scoped: ScopedPolicies | undefined =
        input.mode === "scoped"
          ? scopedDeployPolicies({
              bootstrapped,
              account: input.account,
              region,
              app,
              stage: record.stage,
              kinds,
              components,
              customDomain,
            })
          : undefined;
      const template = oidcRoleTemplate({
        owner: record.repo.owner,
        repo: record.repo.name,
        ownerId: record.repo.ownerId,
        repoId: record.repo.id,
        subjectFormat: "immutable",
        allow: [{ branch: record.repo.defaultBranch }],
        roleName: roleNameFor(stackId),
        managedPolicyArns: scoped ? [] : [ROLE_POLICY_ARN],
        ...(scoped
          ? {
              inlinePolicies: [{ name: "ezzo-low-deploy", document: scoped.deployPolicy }],
              boundaryPolicy: { name: scoped.boundaryName, document: scoped.boundaryPolicy },
            }
          : {}),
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
      const name = awsStackNameFor(stackId);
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
      const outputs = (
        JSON.parse(described.stdout || "{}") as {
          Stacks?: { Outputs?: { OutputKey: string; OutputValue: string }[] }[];
        }
      ).Stacks?.[0]?.Outputs;
      const roleArn = outputs?.find((o) => o.OutputKey === "RoleArn")?.OutputValue ?? "";
      // The role must be in the account the person confirmed; anything else is not written anywhere.
      if (!new RegExp(`^arn:aws:iam::${input.account}:role/[\\w+=,.@/-]+$`).test(roleArn))
        throw new Error("AWS did not return a role in the account you confirmed");

      // In scoped mode the stack also made the boundary, and it must be the one the policy expects.
      const boundaryArn = outputs?.find((o) => o.OutputKey === "BoundaryArn")?.OutputValue ?? "";
      if (scoped && boundaryArn !== scoped.boundaryArn)
        throw new Error("AWS did not return the permissions boundary the role depends on");

      step("Telling your repository about the role");
      await stillOurs();
      const setVariable = (name: string, value: string) =>
        github.setActionsVariable({
          owner: record.repo.owner,
          repo: record.repo.name,
          name,
          value,
        });
      try {
        await setVariable(AWS_ROLE_VARIABLE, roleArn);
        // The workflow reads this to put the boundary on every role SST creates. "none" means no boundary.
        await setVariable(BOUNDARY_VARIABLE, scoped ? scoped.boundaryArn : "none");
      } catch (error: unknown) {
        const status = (error as { status?: number }).status;
        throw new Error(
          status === 401 || status === 403 || status === 404
            ? `The role was created (${roleArn}), but the token may not set repository variables. It needs "Variables: Read and write". Make a new token with "Connect GitHub", then try again.`
            : `The role was created (${roleArn}), but GitHub would not take the variable.`,
        );
      }

      await writeFile(
        fileOf(options.homeDir, stackId),
        `${JSON.stringify({ repoId: input.repoId, mode: input.mode, services: scoped?.services, stage: scoped ? record.stage : undefined, roleArn, account: input.account, stackName: name, at: new Date().toISOString() })}\n`,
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
     * What a scoped role would allow for this stack, so the person can see it before choosing. Nothing in
     * AWS is touched.
     */
    async plan(stackId: string): Promise<{
      stage: string;
      services: string[];
      /** Components scoped access cannot cover yet. Full access is then the only way to deploy them. */
      unsupported: string[];
      /** Components whose names SST would shorten until the stage is lost, with the longest name that works. */
      tooLong: NameProblem[];
    }> {
      const record = await loadPreview(options.homeDir, stackId);
      if (!record) throw new StackError("Create or link a repository first", 409);
      const { region, app, kinds, components, customDomain } = await options.stack(stackId);
      try {
        const { services } = scopedDeployPolicies({
          account: "000000000000",
          region,
          app,
          stage: record.stage,
          kinds,
          components,
          customDomain,
        });
        return { stage: record.stage, services, unsupported: [], tooLong: [] };
      } catch (error) {
        if (error instanceof UnsupportedKindError)
          return { stage: record.stage, services: [], unsupported: error.kinds, tooLong: [] };
        if (error instanceof StageLostInNamesError)
          return { stage: record.stage, services: [], unsupported: [], tooLong: error.problems };
        throw error;
      }
    },

    /**
     * Starts creating the role. Everything that can be refused is refused here, before AWS is touched; the
     * work itself runs in the background and is followed with `status`.
     */
    async start(
      stackId: string,
      input: {
        profile: string;
        confirmAccountId: string;
        mode?: RoleMode;
        /** Required for full access: it must be chosen on purpose, never by default. */
        confirmFullAccess?: boolean;
      },
    ): Promise<RoleStatus> {
      const mode: RoleMode = input.mode ?? "scoped";
      if (mode === "full" && input.confirmFullAccess !== true)
        throw new StackError(
          "Full access gives the role control of the whole AWS account. Confirm that you want it.",
        );
      if (running.has(stackId)) throw new StackError("The role is already being created", 409);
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
        if (mode === "scoped") {
          // Refuse before touching AWS if a component has no scoped permissions yet.
          try {
            const { region, app, kinds, components, customDomain } = await options.stack(stackId);
            scopedDeployPolicies({
              account: "000000000000",
              region,
              app,
              stage: record.stage,
              kinds,
              components,
              customDomain,
            });
          } catch (error) {
            if (error instanceof UnsupportedKindError)
              throw new StackError(
                `Scoped access does not cover ${error.kinds.join(", ")} yet. Remove it from the stack, or choose full access.`,
                409,
              );
            if (error instanceof StageLostInNamesError) throw new StackError(error.message, 409);
            throw error;
          }
        }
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
        job(stackId, {
          profile: input.profile,
          account: identity.account,
          repoId,
          mode,
        }).finally(() => jobs.delete(stackId)),
      );
      return { state: "running", step: "Starting" };
    },

    /** Resolves when the stack's background job has finished. For tests and a clean shutdown. */
    settled: (stackId: string) => jobs.get(stackId) ?? Promise.resolve(),
  };
}

export type AwsRoleService = ReturnType<typeof createAwsRoleService>;
