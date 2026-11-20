import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubError } from "@ezzo-low/github";
import { createServer } from "../src/app";
import type { PreviewGitHub } from "../src/preview";
import type { Runner, Stream } from "../src/runner";

const ACCOUNT = "123456789012";
const OTHER_ACCOUNT = "999999999999";
const PROVIDER = `arn:aws:iam::${ACCOUNT}:oidc-provider/token.actions.githubusercontent.com`;

type Call = { cmd: string[]; env: Record<string, string | undefined> };
type Reply = { lines?: [string, Stream][]; code?: number; holdMs?: number };

function fakeRunner(
  reply: (cmd: string[]) => Reply,
): Runner & { calls: Call[]; hooks: Map<string, () => Promise<void> | void> } {
  const calls: Call[] = [];
  /** Runs when a command starts, so a test can change the world in the middle of a job. */
  const hooks = new Map<string, () => Promise<void> | void>();
  return {
    calls,
    hooks,
    start(cmd, options, onLine) {
      calls.push({ cmd, env: options.env ?? {} });
      void hooks.get(cmd.slice(1, 3).join(" "))?.();
      const answer = reply(cmd);
      let release: () => void = () => {};
      const exited = new Promise<number>((resolve) => {
        const finish = () => resolve(answer.code ?? 0);
        release = finish;
        for (const [line, stream] of answer.lines ?? []) onLine(line, stream);
        if (answer.holdMs) setTimeout(finish, answer.holdMs);
        else finish();
      });
      return { exited, kill: () => release() };
    },
  };
}

const out = (value: unknown): Reply => ({ lines: [[JSON.stringify(value), "stdout"]] });

type World = {
  providers: string[];
  roleArn: string;
  deployCode: number;
  deployError: string;
  holdMs: number;
  identity: string;
  /** What `sts get-caller-identity` answers from the second call on (credentials changed). */
  identityLater?: string;
  stsCalls: number;
  /** What the stack reports as its permissions boundary. Empty means it reports none. */
  boundaryArn?: string;
  /** Makes the bootstrap check fail for a reason other than "not found" (no permission, throttled...). */
  bootstrapCheckError?: string;
  /** Whether SST has already bootstrapped the account in this region (its /sst/bootstrap parameter exists). */
  bootstrapped: boolean;
  /** Whether this stack's own CloudFormation stack already holds GitHub's identity provider. */
  ownsProvider: boolean;
};
const world = (): World => ({
  providers: [],
  roleArn: `arn:aws:iam::${ACCOUNT}:role/ezzo-low-demo`,
  deployCode: 0,
  deployError: "",
  holdMs: 0,
  identity: ACCOUNT,
  stsCalls: 0,
  bootstrapped: false,
  ownsProvider: false,
});

function aws(w: World) {
  return (cmd: string[]): Reply => {
    const key = cmd.slice(1, 3).join(" ");
    if (key === "sts get-caller-identity") {
      w.stsCalls++;
      const account = w.stsCalls > 1 && w.identityLater ? w.identityLater : w.identity;
      return out({ Account: account, Arn: `arn:aws:iam::${account}:user/dev`, UserId: "AID" });
    }
    if (key === "ssm get-parameter") {
      if (w.bootstrapCheckError) return { code: 255, lines: [[w.bootstrapCheckError, "stderr"]] };
      return w.bootstrapped
        ? out({ Parameter: {} })
        : {
            code: 254,
            lines: [["An error occurred (ParameterNotFound) when calling GetParameter", "stderr"]],
          };
    }
    if (key === "cloudformation describe-stack-resource")
      return w.ownsProvider ? out({ StackResourceDetail: {} }) : { code: 255 };
    if (key === "iam list-open-id-connect-providers")
      return out({ OpenIDConnectProviderList: w.providers.map((Arn) => ({ Arn })) });
    if (key === "cloudformation deploy")
      return {
        code: w.deployCode,
        holdMs: w.holdMs,
        lines: w.deployError ? [[w.deployError, "stderr"]] : [],
      };
    if (key === "cloudformation describe-stacks") {
      // Scoped mode also makes a permissions boundary named for the app and stage; the stack name carries the app.
      const name = cmd[cmd.indexOf("--stack-name") + 1] ?? "";
      const app = name.replace(/^ezzo-low-/, "").replace(/-github$/, "");
      const boundary =
        w.boundaryArn ?? `arn:aws:iam::${ACCOUNT}:policy/ezzo-low-${app}_preview-kboudich-boundary`;
      return out({
        Stacks: [
          {
            Outputs: [
              { OutputKey: "RoleArn", OutputValue: w.roleArn },
              ...(boundary ? [{ OutputKey: "BoundaryArn", OutputValue: boundary }] : []),
            ],
          },
        ],
      });
    }
    return {};
  };
}

function fakeGithub() {
  const variables: { owner: string; repo: string; name: string; value: string }[] = [];
  const state = { variableStatus: 0 };
  const github = {
    async getAuthenticatedLogin() {
      return "KBoudich";
    },
    async createRepoForAuthenticatedUser(name: string) {
      return { owner: "KBoudich", repo: name, id: 81, ownerId: 65, defaultBranch: "main" };
    },
    async commitFiles() {
      return "commit-1";
    },
    async getRepo(input: { owner: string; repo: string }) {
      return { owner: input.owner, repo: input.repo, id: 77, ownerId: 65, defaultBranch: "main" };
    },
    async setActionsVariable(input: { owner: string; repo: string; name: string; value: string }) {
      if (state.variableStatus)
        throw new GitHubError("nope", {
          status: state.variableStatus,
          requestId: null,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
        });
      variables.push(input);
    },
  } as unknown as PreviewGitHub;
  return { github, variables, state };
}

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ezzo-awsrole-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

async function setup(options: { connected?: boolean } = {}) {
  const w = world();
  const runner = fakeRunner(aws(w));
  const gh = fakeGithub();
  const server = createServer(
    { homeDir: home, port: 5190, webPort: 5199 },
    runner,
    options.connected === false ? {} : { github: gh.github },
  );
  const call = (path: string, method = "GET", body?: unknown) =>
    server.app.request(`http://127.0.0.1:5190${path}`, {
      method,
      headers: {
        host: "127.0.0.1:5190",
        ...(method !== "GET" ? { "x-ezzo-low": "1", "content-type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const stack = async (created = true) => {
    const res = await call("/api/stacks", "POST", { name: "Demo", template: "sample" });
    const id = ((await res.json()) as { stack: { id: string } }).stack.id;
    if (created) await call(`/api/stacks/${id}/repo`, "POST", {});
    else await call(`/api/stacks/${id}/preview/repo`, "PUT", { owner: "KBoudich", name: "mine" });
    return id;
  };
  const start = (id: string, body: unknown = { profile: "work", confirmAccountId: ACCOUNT }) =>
    call(`/api/stacks/${id}/aws-role`, "POST", body);
  const status = async (id: string) =>
    (await (await call(`/api/stacks/${id}/aws-role`)).json()) as Record<string, string>;
  const cmds = (prefix: string) =>
    runner.calls.filter((c) => c.cmd.slice(1, 3).join(" ") === prefix);
  return { ...server, w, runner, gh, call, stack, start, status, cmds };
}

describe("creating the AWS deploy role", () => {
  test("creates the role, tells the repository, and remembers it", async () => {
    const s = await setup();
    const id = await s.stack();
    const res = await s.start(id);
    expect(res.status).toBe(202);
    expect(((await res.json()) as { state: string }).state).toBe("running");
    await s.awsRole.settled(id);
    const done = await s.status(id);
    expect(done).toMatchObject({ state: "done", account: ACCOUNT });
    expect(s.gh.variables).toContainEqual({
      owner: "KBoudich",
      repo: id,
      name: "AWS_ROLE_ARN",
      value: s.w.roleArn,
    });
    // Still known after a restart.
    const again = createServer({ homeDir: home, port: 5190, webPort: 5199 }, s.runner, {
      github: s.gh.github,
    });
    const after = await again.awsRole.status(id);
    expect(after).toMatchObject({ state: "done", roleArn: s.w.roleArn });
  });

  test("the role trusts only this repository, by id, on its default branch", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const template = JSON.parse(
      await readFile(join(home, "stacks", id, "aws-role-template.json"), "utf8"),
    ) as {
      Resources: {
        DeployRole: {
          Properties: {
            RoleName: string;
            ManagedPolicyArns: string[];
            AssumeRolePolicyDocument: {
              Statement: { Condition: { StringEquals: Record<string, unknown> } }[];
            };
          };
        };
      };
    };
    const role = template.Resources.DeployRole.Properties;
    const condition = role.AssumeRolePolicyDocument.Statement[0]?.Condition.StringEquals;
    expect(condition?.["token.actions.githubusercontent.com:sub"]).toEqual([
      `repo:KBoudich@65/${id}@81:ref:refs/heads/main`,
    ]);
    expect(condition?.["token.actions.githubusercontent.com:aud"]).toBe("sts.amazonaws.com");
    expect(role.RoleName).toBe(`ezzo-low-${id}`);
    // The default role is scoped to this app: no managed admin policy, and its permissions are inline.
    expect(role.ManagedPolicyArns).toEqual([]);
    // Nothing broader than that one branch of that one repository may assume it.
    const trust = JSON.stringify(role.AssumeRolePolicyDocument);
    expect(trust).not.toContain("*");
    expect(trust).not.toContain("pull_request");
  });

  test("uses the AWS profile and region it was given, with exactly the commands it needs", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id, { profile: "work", confirmAccountId: ACCOUNT });
    await s.awsRole.settled(id);
    const deploy = s.cmds("cloudformation deploy")[0]!;
    expect(deploy.cmd).toContain("CAPABILITY_NAMED_IAM");
    expect(
      deploy.cmd.slice(deploy.cmd.indexOf("--profile"), deploy.cmd.indexOf("--profile") + 2),
    ).toEqual(["--profile", "work"]);
    expect(deploy.cmd[deploy.cmd.indexOf("--stack-name") + 1]).toBe(`ezzo-low-${id}-github`);
    expect(deploy.env.AWS_REGION).toBe("eu-west-1");
    // Only these AWS calls, nothing else.
    const kinds = new Set(s.runner.calls.map((c) => c.cmd.slice(1, 3).join(" ")));
    expect([...kinds].sort()).toEqual([
      "cloudformation deploy",
      "cloudformation describe-stacks",
      "iam list-open-id-connect-providers",
      "ssm get-parameter",
      "sts get-caller-identity",
    ]);
  });

  test("creates GitHub's identity provider only when the account has none", async () => {
    const none = await setup();
    const a = await none.stack();
    await none.start(a);
    await none.awsRole.settled(a);
    const args = none.cmds("cloudformation deploy")[0]!.cmd;
    expect(args).toContain("CreateOidcProvider=true");
    expect(args).toContain("ExistingProviderArn=");

    await rm(home, { recursive: true, force: true });
    home = await mkdtemp(join(tmpdir(), "ezzo-awsrole-"));
    const has = await setup();
    has.w.providers = [`arn:aws:iam::${ACCOUNT}:oidc-provider/other.example.com`, PROVIDER];
    const b = await has.stack();
    await has.start(b);
    await has.awsRole.settled(b);
    const args2 = has.cmds("cloudformation deploy")[0]!.cmd;
    expect(args2).toContain("CreateOidcProvider=false");
    expect(args2).toContain(`ExistingProviderArn=${PROVIDER}`);
  });

  test("a wrong account id, or a profile AWS cannot use, is refused before anything is created", async () => {
    const s = await setup();
    const id = await s.stack();
    const wrong = await s.start(id, { profile: "work", confirmAccountId: OTHER_ACCOUNT });
    expect(wrong.status).toBe(409);
    expect(((await wrong.json()) as { error: string }).error).toContain(ACCOUNT);
    expect((await s.start(id, { profile: "-rf", confirmAccountId: ACCOUNT })).status).toBe(400);
    expect((await s.start(id, {})).status).toBe(400);
    expect(s.cmds("cloudformation deploy")).toHaveLength(0);
    expect(s.gh.variables).toHaveLength(0);
    expect((await s.status(id)).state).toBe("none");
  });

  test("only for a repository ezzo-low created, and only with GitHub connected", async () => {
    const s = await setup();
    const mine = await s.stack(false);
    const res = await s.start(mine);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain(
      "only set up for repositories ezzo-low created",
    );
    const offline = await setup({ connected: false });
    const id = (
      (await (await offline.call("/api/stacks", "POST", { name: "Demo" })).json()) as {
        stack: { id: string };
      }
    ).stack.id;
    const refused = await offline.start(id);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain("Connect GitHub");
    expect(offline.cmds("cloudformation deploy")).toHaveLength(0);
  });

  test("a stack without a repository is told to create one first", async () => {
    const s = await setup();
    const res = await s.call("/api/stacks", "POST", { name: "Bare" });
    const id = ((await res.json()) as { stack: { id: string } }).stack.id;
    expect((await s.start(id)).status).toBe(409);
  });

  test("when AWS fails, the reason is shown, the role is not recorded, and the repository is not told", async () => {
    const s = await setup();
    s.w.deployCode = 1;
    s.w.deployError = "User is not authorized to perform: iam:CreateRole";
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const got = await s.status(id);
    expect(got.state).toBe("failed");
    expect(got.error).toContain("not authorized");
    expect(s.gh.variables).toHaveLength(0);
    await expect(stat(join(home, "stacks", id, "aws-role.json"))).rejects.toThrow();
    // And it can be tried again.
    s.w.deployCode = 0;
    s.w.deployError = "";
    await s.start(id);
    await s.awsRole.settled(id);
    expect((await s.status(id)).state).toBe("done");
  });

  test("a role in some other account is never written to the repository", async () => {
    const s = await setup();
    s.w.roleArn = `arn:aws:iam::${OTHER_ACCOUNT}:role/ezzo-low-demo`;
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    expect((await s.status(id)).state).toBe("failed");
    expect(s.gh.variables).toHaveLength(0);
    for (const bad of ["", "not an arn", `arn:aws:iam::${ACCOUNT}:role/x; rm -rf /`]) {
      s.w.roleArn = bad;
      await s.start(id);
      await s.awsRole.settled(id);
      expect((await s.status(id)).state).toBe("failed");
    }
    expect(s.gh.variables).toHaveLength(0);
  });

  test("a token that may not set variables says so and says the role was created", async () => {
    const s = await setup();
    s.gh.state.variableStatus = 403;
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const got = await s.status(id);
    expect(got.state).toBe("failed");
    expect(got.error).toContain("The role was created");
    expect(got.error).toContain("Variables");
  });

  test("two requests at once create one role, not two", async () => {
    const s = await setup();
    s.w.holdMs = 200;
    const id = await s.stack();
    const [a, b] = await Promise.all([s.start(id), s.start(id)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    await s.awsRole.settled(id);
    expect(s.cmds("cloudformation deploy")).toHaveLength(1);
  });

  test("running it again never turns an owned identity provider into a deletion", async () => {
    // First run: the account has no provider, so this stack creates it.
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    expect(s.cmds("cloudformation deploy")[0]!.cmd).toContain("CreateOidcProvider=true");
    // Second run (a retry, or a click after "done"): the provider now exists, and it is this stack's own.
    s.w.providers = [PROVIDER];
    s.w.ownsProvider = true;
    await s.start(id);
    await s.awsRole.settled(id);
    const second = s.cmds("cloudformation deploy")[1]!.cmd;
    expect(second).toContain("CreateOidcProvider=true"); // still "created" by this stack, so not removed
    expect(second).not.toContain(`ExistingProviderArn=${PROVIDER}`);
  });

  test("the provider is kept even if the stack is deleted or updated", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const template = JSON.parse(
      await readFile(join(home, "stacks", id, "aws-role-template.json"), "utf8"),
    ) as { Resources: { GitHubOidcProvider: Record<string, unknown> } };
    expect(template.Resources.GitHubOidcProvider.DeletionPolicy).toBe("Retain");
    expect(template.Resources.GitHubOidcProvider.UpdateReplacePolicy).toBe("Retain");
  });

  test("if the linked repository changes while the job runs, no role is made for the new one", async () => {
    const s = await setup();
    const id = await s.stack();
    // A direct request swaps the repository while AWS is being asked about providers.
    s.runner.hooks.set("iam list-open-id-connect-providers", async () => {
      const path = join(home, "stacks", id, "preview.json");
      const record = JSON.parse(await readFile(path, "utf8"));
      record.repo.id = 12345;
      record.createdByUs = false;
      await writeFile(path, JSON.stringify(record));
    });
    await s.start(id);
    await s.awsRole.settled(id);
    const got = await s.status(id);
    expect(got.state).toBe("failed");
    expect(got.error).toContain("changed");
    expect(s.cmds("cloudformation deploy")).toHaveLength(0);
    expect(s.gh.variables).toHaveLength(0);
  });

  test("if the profile's account changes between the check and the deploy, nothing is created", async () => {
    const s = await setup();
    s.w.identityLater = OTHER_ACCOUNT;
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const got = await s.status(id);
    expect(got.state).toBe("failed");
    expect(got.error).toContain("different account");
    expect(s.cmds("cloudformation deploy")).toHaveLength(0);
  });

  test("a role made for one repository is not shown as done for another", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    expect((await s.status(id)).state).toBe("done");
    const path = join(home, "stacks", id, "preview.json");
    const record = JSON.parse(await readFile(path, "utf8"));
    record.repo.id = 4242;
    await writeFile(path, JSON.stringify(record));
    expect((await s.status(id)).state).toBe("none");
  });

  test("deleting a stack that has a deploy role asks first, and says how to remove the role", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const refused = await s.call(`/api/stacks/${id}`, "DELETE");
    expect(refused.status).toBe(409);
    const error = ((await refused.json()) as { error: string }).error;
    expect(error).toContain(`ezzo-low-${id}-github`);
    expect((await s.call(`/api/stacks/${id}?orphan=1`, "DELETE")).status).toBe(200);
  });

  test("a record that lost its created-by-us flag in an older version gets it back from the role made for it", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const path = join(home, "stacks", id, "preview.json");
    const record = JSON.parse(await readFile(path, "utf8"));
    delete record.createdByUs; // what the older version wrote after the first deploy
    await writeFile(path, JSON.stringify(record));
    const got = (await (await s.call(`/api/stacks/${id}/preview`)).json()) as {
      preview: { createdByUs?: boolean };
    };
    expect(got.preview.createdByUs).toBe(true);
    // The role was made for this repository only: another repository does not inherit the flag.
    record.repo.id = 4242;
    await writeFile(path, JSON.stringify(record));
    const other = (await (await s.call(`/api/stacks/${id}/preview`)).json()) as {
      preview: { createdByUs?: boolean };
    };
    expect(other.preview.createdByUs).toBeUndefined();
  });

  type Template = {
    Resources: Record<string, { Properties: Record<string, unknown> }>;
  };
  const templateOf = async (id: string) =>
    JSON.parse(
      await readFile(join(home, "stacks", id, "aws-role-template.json"), "utf8"),
    ) as Template;

  test("by default the role is scoped to this app and stage, not administrator", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const template = await templateOf(id);
    const role = template.Resources.DeployRole?.Properties as {
      ManagedPolicyArns: string[];
      Policies: {
        PolicyName: string;
        PolicyDocument: { Statement: { Sid: string; Resource: string[] }[] };
      }[];
    };
    expect(role.ManagedPolicyArns).toEqual([]);
    const policy = role.Policies[0]!.PolicyDocument;
    const text = JSON.stringify(policy);
    expect(text).toContain("function:*-preview-kboudich-*"); // only this stage, however SST shortened the name
    expect(text).not.toContain("AdministratorAccess");
    // The boundary exists in the same stack, and the deploy policy requires it on every role it makes.
    expect(template.Resources.BoundaryPolicy).toBeDefined();
    expect(text).toContain(`policy/ezzo-low-${id}_preview-kboudich-boundary`);
    const done = await s.status(id);
    expect(done).toMatchObject({ state: "done", mode: "scoped", stage: "preview-kboudich" });
    expect(JSON.parse(JSON.stringify(done)).services).toEqual(
      expect.arrayContaining(["lambda", "dynamodb", "apigateway"]),
    );
  });

  test("the repository is told which boundary SST must put on the roles it creates", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const variable = (name: string) => s.gh.variables.find((v) => v.name === name)?.value;
    expect(variable("AWS_ROLE_ARN")).toBe(s.w.roleArn);
    expect(variable("AWS_PERMISSIONS_BOUNDARY_ARN")).toBe(
      `arn:aws:iam::${ACCOUNT}:policy/ezzo-low-${id}_preview-kboudich-boundary`,
    );
  });

  test("full access is never the default, and needs to be confirmed on purpose", async () => {
    const s = await setup();
    const id = await s.stack();
    expect(
      (await s.start(id, { profile: "work", confirmAccountId: ACCOUNT, mode: "full" })).status,
    ).toBe(400);
    expect(s.cmds("cloudformation deploy")).toHaveLength(0);
    const ok = await s.start(id, {
      profile: "work",
      confirmAccountId: ACCOUNT,
      mode: "full",
      confirmFullAccess: true,
    });
    expect(ok.status).toBe(202);
    await s.awsRole.settled(id);
    const template = await templateOf(id);
    const role = template.Resources.DeployRole?.Properties as { ManagedPolicyArns: string[] };
    expect(role.ManagedPolicyArns).toEqual(["arn:aws:iam::aws:policy/AdministratorAccess"]);
    expect(template.Resources.BoundaryPolicy).toBeUndefined();
    expect(await s.status(id)).toMatchObject({ state: "done", mode: "full" });
    // No boundary is asked of the roles SST creates.
    expect(s.gh.variables.find((v) => v.name === "AWS_PERMISSIONS_BOUNDARY_ARN")?.value).toBe(
      "none",
    );
  });

  test("a scoped role is refused if AWS reports a different boundary than the policy depends on", async () => {
    const s = await setup();
    s.w.boundaryArn = `arn:aws:iam::${ACCOUNT}:policy/something-else`;
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    expect((await s.status(id)).state).toBe("failed");
    expect(s.gh.variables).toHaveLength(0);
  });

  test("a component with no scoped permissions is refused before AWS is touched", async () => {
    const s = await setup();
    const id = await s.stack();
    const { createAwsRoleService } = await import("../src/aws-role");
    const svc = createAwsRoleService({
      homeDir: home,
      runner: s.runner,
      github: () => s.gh.github,
      previews: s.previews,
      stack: async () => ({
        region: "eu-west-1",
        app: id,
        kinds: ["aws.Function", "aws.Invented"],
      }),
    });
    await expect(svc.start(id, { profile: "work", confirmAccountId: ACCOUNT })).rejects.toThrow(
      "Scoped access does not cover aws.Invented",
    );
    expect(s.cmds("cloudformation deploy")).toHaveLength(0);
    expect(s.runner.calls.some((c) => c.cmd.join(" ").includes("sts get-caller-identity"))).toBe(
      false,
    );
  });

  test("a role made before the scoped option existed is shown as full access", async () => {
    const s = await setup();
    const id = await s.stack();
    const preview = JSON.parse(await readFile(join(home, "stacks", id, "preview.json"), "utf8"));
    await writeFile(
      join(home, "stacks", id, "aws-role.json"),
      JSON.stringify({
        repoId: preview.repo.id,
        roleArn: s.w.roleArn,
        account: ACCOUNT,
        stackName: `ezzo-low-${id}-github`,
        at: "2026-11-18T00:00:00.000Z",
      }),
    );
    expect(await s.status(id)).toMatchObject({ state: "done", mode: "full" });
  });

  test("shows what a scoped role would allow before anything is created", async () => {
    const s = await setup();
    const id = await s.stack();
    const plan = (await (await s.call(`/api/stacks/${id}/aws-role/plan`)).json()) as {
      stage: string;
      services: string[];
      unsupported: string[];
    };
    expect(plan.stage).toBe("preview-kboudich");
    expect(plan.services).toEqual(expect.arrayContaining(["lambda", "dynamodb", "apigateway"]));
    expect(plan.services).not.toContain("ec2");
    expect(plan.unsupported).toEqual([]);
    expect(s.runner.calls).toHaveLength(0); // nothing in AWS was touched
  });

  test("the plan names components scoped access cannot cover, and needs a repository", async () => {
    const s = await setup();
    const id = await s.stack();
    const { createAwsRoleService } = await import("../src/aws-role");
    const svc = createAwsRoleService({
      homeDir: home,
      runner: s.runner,
      github: () => s.gh.github,
      previews: s.previews,
      stack: async () => ({
        region: "eu-west-1",
        app: id,
        kinds: ["aws.Function", "aws.Invented"],
      }),
    });
    expect((await svc.plan(id)).unsupported).toEqual(["aws.Invented"]);
    const bare = (await (await s.call("/api/stacks", "POST", { name: "Bare" })).json()) as {
      stack: { id: string };
    };
    expect((await s.call(`/api/stacks/${bare.stack.id}/aws-role/plan`)).status).toBe(409);
  });

  test("a stack with a custom domain gets certificate and DNS permissions; one without does not", async () => {
    for (const customDomain of [false, true]) {
      await rm(home, { recursive: true, force: true });
      home = await mkdtemp(join(tmpdir(), "ezzo-awsrole-"));
      const s = await setup();
      const id = await s.stack();
      const { createAwsRoleService } = await import("../src/aws-role");
      const svc = createAwsRoleService({
        homeDir: home,
        runner: s.runner,
        github: () => s.gh.github,
        previews: s.previews,
        stack: async () => ({ region: "eu-west-1", app: id, kinds: ["aws.Astro"], customDomain }),
      });
      expect((await svc.plan(id)).services.includes("route53")).toBe(customDomain);
      await svc.start(id, { profile: "work", confirmAccountId: ACCOUNT });
      await svc.settled(id);
      const text = await readFile(join(home, "stacks", id, "aws-role-template.json"), "utf8");
      expect(text.includes("route53:*")).toBe(customDomain);
    }
  });

  test("a bootstrapped account gets a role without the permissions that only the first deploy needs", async () => {
    const policyText = async (bootstrapped: boolean) => {
      await rm(home, { recursive: true, force: true });
      home = await mkdtemp(join(tmpdir(), "ezzo-awsrole-"));
      const s = await setup();
      s.w.bootstrapped = bootstrapped;
      const id = await s.stack();
      await s.start(id);
      await s.awsRole.settled(id);
      expect((await s.status(id)).state).toBe("done");
      return readFile(join(home, "stacks", id, "aws-role-template.json"), "utf8");
    };
    const fresh = await policyText(false);
    const later = await policyText(true);
    for (const action of ["s3:CreateBucket", "s3:PutBucketPolicy", "ecr:CreateRepository"]) {
      expect(fresh).toContain(action);
      expect(later).not.toContain(action);
    }
    // Reading and writing the state is still allowed: a deploy needs it.
    expect(later).toContain("s3:PutObject");
  });

  test("full access asks nothing about bootstrap, and the check never changes what a scoped role may do beyond that", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id, {
      profile: "work",
      confirmAccountId: ACCOUNT,
      mode: "full",
      confirmFullAccess: true,
    });
    await s.awsRole.settled(id);
    expect(s.cmds("ssm get-parameter")).toHaveLength(0);
  });

  test("if the bootstrap check fails for any reason but 'not found', no role is made, instead of guessing", async () => {
    for (const error of [
      "An error occurred (AccessDeniedException) when calling the GetParameter operation",
      "An error occurred (ThrottlingException): Rate exceeded",
      "Could not connect to the endpoint URL",
    ]) {
      await rm(home, { recursive: true, force: true });
      home = await mkdtemp(join(tmpdir(), "ezzo-awsrole-"));
      const s = await setup();
      s.w.bootstrapCheckError = error;
      const id = await s.stack();
      await s.start(id);
      await s.awsRole.settled(id);
      const got = await s.status(id);
      expect(got.state).toBe("failed");
      expect(got.error).toContain("Could not check whether SST is already set up");
      expect(s.cmds("cloudformation deploy")).toHaveLength(0);
      expect(s.gh.variables).toHaveLength(0);
    }
  });

  describe("names SST would shorten until the stage is lost", () => {
    const longName = "A".repeat(40);
    const service = async (s: Awaited<ReturnType<typeof setup>>, id: string, name: string) => {
      const { createAwsRoleService } = await import("../src/aws-role");
      return createAwsRoleService({
        homeDir: home,
        runner: s.runner,
        github: () => s.gh.github,
        previews: s.previews,
        stack: async () => ({
          region: "eu-west-1",
          app: id,
          kinds: ["aws.Function", "aws.Dynamo"],
          components: [
            { name, kind: "aws.Function" },
            { name: "LinksTable", kind: "aws.Dynamo" },
          ],
        }),
      });
    };

    test("the plan names the component and the longest name that works", async () => {
      const s = await setup();
      const id = await s.stack();
      const plan = await (await service(s, id, longName)).plan(id);
      expect(plan.unsupported).toEqual([]);
      expect(plan.tooLong).toEqual([
        { component: longName, kind: "aws.Function", maxNameLength: 30, estimated: false },
      ]);
    });

    test("starting is refused before AWS is touched, saying what to shorten", async () => {
      const s = await setup();
      const id = await s.stack();
      const svc = await service(s, id, longName);
      await expect(svc.start(id, { profile: "work", confirmAccountId: ACCOUNT })).rejects.toThrow(
        "at most 30 characters",
      );
      expect(s.cmds("cloudformation deploy")).toHaveLength(0);
      expect(s.runner.calls.some((c) => c.cmd.join(" ").includes("sts get-caller-identity"))).toBe(
        false,
      );
    });

    test("a name that fits is planned and started as usual, and full access is never blocked by names", async () => {
      const s = await setup();
      const id = await s.stack();
      const ok = await service(s, id, "CreateLinkFunction");
      expect((await ok.plan(id)).tooLong).toEqual([]);
      const long = await service(s, id, longName);
      const res = await long.start(id, {
        profile: "work",
        confirmAccountId: ACCOUNT,
        mode: "full",
        confirmFullAccess: true,
      });
      expect(res).toMatchObject({ state: "running" });
      await long.settled(id);
    });

    test("through the real server: the names in the saved graph are what the plan checks", async () => {
      const s = await setup();
      const id = await s.stack();
      const got = (await (await s.call(`/api/stacks/${id}`)).json()) as {
        graph: { nodes: { kind: string; name: string }[] };
        code: unknown;
        userFiles: unknown;
      };
      const fn = got.graph.nodes.find((node) => node.kind === "aws.Function");
      expect(fn).toBeDefined();
      if (fn) fn.name = longName;
      const saved = await s.call(`/api/stacks/${id}`, "PUT", {
        graph: got.graph,
        code: got.code,
        userFiles: got.userFiles,
      });
      expect(saved.status).toBe(200);
      const plan = (await (await s.call(`/api/stacks/${id}/aws-role/plan`)).json()) as {
        tooLong: { component: string }[];
      };
      expect(plan.tooLong.map((p) => p.component)).toEqual([longName]);
    });
  });
});
