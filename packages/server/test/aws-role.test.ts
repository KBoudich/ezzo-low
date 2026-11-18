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
    if (key === "cloudformation describe-stacks")
      return out({ Stacks: [{ Outputs: [{ OutputKey: "RoleArn", OutputValue: w.roleArn }] }] });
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
    expect(s.gh.variables).toEqual([
      { owner: "KBoudich", repo: id, name: "AWS_ROLE_ARN", value: s.w.roleArn },
    ]);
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
    expect(role.ManagedPolicyArns).toEqual(["arn:aws:iam::aws:policy/AdministratorAccess"]);
    // Nothing broader than that one branch of that one repository.
    expect(JSON.stringify(template)).not.toContain("*");
    expect(JSON.stringify(template)).not.toContain("pull_request");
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
});
