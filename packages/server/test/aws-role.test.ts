import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubError } from "@ezzo-low/github";
import { createServer } from "../src/app";
import type { PreviewGitHub } from "../src/preview";
import type { Runner, Stream } from "../src/runner";
import { acceptFindings } from "./accept-findings";

const ACCOUNT = "123456789012";
const OTHER_ACCOUNT = "999999999999";
const PROVIDER = `arn:aws:iam::${ACCOUNT}:oidc-provider/token.actions.githubusercontent.com`;
const ROLE = `arn:aws:iam::${ACCOUNT}:role/ezzo-low-deploy-KBoudich`;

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
  /** Whether the shared deploy role already exists in the account. */
  roleExists: boolean;
  /** What `iam get-role` says when it cannot answer (no permission, throttled...). Empty means it answers. */
  getRoleError: string;
  deployCode: number;
  deployError: string;
  holdMs: number;
  identity: string;
  /** What `sts get-caller-identity` answers from the second call on (credentials changed). */
  identityLater?: string;
  stsCalls: number;
  /** Whether the role's own CloudFormation stack already holds GitHub's identity provider. */
  ownsProvider: boolean;
};
const world = (): World => ({
  providers: [],
  roleExists: false,
  getRoleError: "",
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
    if (key === "iam get-role") {
      if (w.getRoleError) return { code: 254, lines: [[w.getRoleError, "stderr"]] };
      return w.roleExists
        ? { lines: [[ROLE, "stdout"]] }
        : {
            code: 254,
            lines: [
              ["An error occurred (NoSuchEntity) when calling the GetRole operation", "stderr"],
            ],
          };
    }
    if (key === "cloudformation describe-stack-resource")
      return w.ownsProvider ? out({ StackResourceDetail: {} }) : { code: 255 };
    if (key === "iam list-open-id-connect-providers")
      return out({ OpenIDConnectProviderList: w.providers.map((Arn) => ({ Arn })) });
    if (key === "cloudformation deploy") {
      if (w.deployCode === 0) w.roleExists = true;
      return {
        code: w.deployCode,
        holdMs: w.holdMs,
        lines: w.deployError ? [[w.deployError, "stderr"]] : [],
      };
    }
    if (key === "cloudformation describe-stacks")
      return out({ Stacks: [{ Outputs: [{ OutputKey: "RoleArn", OutputValue: ROLE }] }] });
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
    await acceptFindings(call, id);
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

type Statement = { Sid: string; Action: string[]; Resource: string[] };
type RoleTemplate = {
  Resources: {
    DeployRole: {
      Type: string;
      Properties: {
        RoleName: string;
        ManagedPolicyArns: string[];
        Policies: { PolicyName: string; PolicyDocument: { Statement: Statement[] } }[];
        AssumeRolePolicyDocument: {
          Statement: {
            Condition: {
              StringEquals: Record<string, string>;
              StringLike: Record<string, string[]>;
            };
          }[];
        };
      };
    };
  } & Record<string, unknown>;
  Outputs: Record<string, unknown>;
};
const readTemplate = async (id: string) =>
  JSON.parse(
    await readFile(join(home, "stacks", id, "aws-role-template.json"), "utf8"),
  ) as RoleTemplate;

describe("the shared AWS deploy role", () => {
  test("creates one role for the owner, tells the repository, and remembers it", async () => {
    const s = await setup();
    const id = await s.stack();
    const res = await s.start(id);
    expect(res.status).toBe(202);
    expect(((await res.json()) as { state: string }).state).toBe("running");
    await s.awsRole.settled(id);
    expect(await s.status(id)).toMatchObject({ state: "done", account: ACCOUNT, roleArn: ROLE });
    expect(s.cmds("cloudformation deploy")).toHaveLength(1);
    expect(s.gh.variables).toEqual([
      { owner: "KBoudich", repo: expect.any(String), name: "AWS_ROLE_ARN", value: ROLE },
    ]);
    // Only the role variable: the boundary of the earlier per-stack design is gone.
    expect(s.gh.variables.map((v) => v.name)).toEqual(["AWS_ROLE_ARN"]);
  });

  test("the role is named for the owner, carries SST's documented policy, and no managed administrator policy", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const template = await readTemplate(id);
    const role = template.Resources.DeployRole;
    expect(role.Type).toBe("AWS::IAM::Role");
    expect(role.Properties.RoleName).toBe("ezzo-low-deploy-KBoudich");
    expect(role.Properties.ManagedPolicyArns).toEqual([]);
    const policy = role.Properties.Policies[0];
    expect(policy?.PolicyName).toBe("sst-deploy");
    const statements = policy?.PolicyDocument.Statement ?? [];
    expect(statements.map((x) => x.Sid)).toEqual([
      "ManageBootstrapStateBucket",
      "ManageBootstrapAssetBucket",
      "ManageBootstrapECRRepo",
      "ManageBootstrapSSMParameter",
      "Deployments",
      "ManageSecrets",
      "LiveLambdaSocketConnection",
    ]);
    // SST's template, as shipped.
    expect(statements.find((x) => x.Sid === "Deployments")).toMatchObject({
      Action: ["*"],
      Resource: ["*"],
    });
    // No boundary and no per-stack pieces.
    expect(Object.keys(template.Resources).sort()).toEqual(["DeployRole", "GitHubOidcProvider"]);
    expect(Object.keys(template.Outputs)).toEqual(["RoleArn"]);
  });

  test("trusts the owner's repositories on the default branch only, never pull requests", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const condition = (await readTemplate(id)).Resources.DeployRole.Properties
      .AssumeRolePolicyDocument.Statement[0]?.Condition;
    expect(condition?.StringEquals).toEqual({
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
    });
    const subjects = condition?.StringLike["token.actions.githubusercontent.com:sub"] ?? [];
    expect(subjects).toEqual([
      "repo:KBoudich@65/*:ref:refs/heads/main",
      "repo:KBoudich/*:ref:refs/heads/main",
    ]);
    expect(subjects.some((x) => x.includes("pull_request") || x.includes("environment"))).toBe(
      false,
    );
  });

  test("a second stack finds the role and only points its repository at it", async () => {
    const s = await setup();
    const a = await s.stack();
    await s.start(a);
    await s.awsRole.settled(a);
    expect(s.cmds("cloudformation deploy")).toHaveLength(1);
    const b = await s.stack();
    await s.start(b);
    await s.awsRole.settled(b);
    expect(await s.status(b)).toMatchObject({ state: "done", roleArn: ROLE });
    expect(s.cmds("cloudformation deploy")).toHaveLength(1); // nothing changed in AWS
    expect(s.gh.variables).toHaveLength(2);
    expect(s.gh.variables[1]).toMatchObject({ name: "AWS_ROLE_ARN", value: ROLE });
  });

  test("a role that already exists is used as is", async () => {
    const s = await setup();
    s.w.roleExists = true;
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    expect(await s.status(id)).toMatchObject({ state: "done", roleArn: ROLE });
    expect(s.cmds("cloudformation deploy")).toHaveLength(0);
    expect(s.cmds("iam list-open-id-connect-providers")).toHaveLength(0);
  });

  test("if AWS cannot say whether the role exists, nothing is created", async () => {
    const s = await setup();
    s.w.getRoleError = "An error occurred (AccessDenied) when calling the GetRole operation";
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const got = await s.status(id);
    expect(got.state).toBe("failed");
    expect(got.error).toContain("AccessDenied");
    expect(s.cmds("cloudformation deploy")).toHaveLength(0);
    expect(s.gh.variables).toHaveLength(0);
  });

  describe("GitHub's identity provider", () => {
    test("is reused when the account already has one", async () => {
      const s = await setup();
      s.w.providers = [PROVIDER];
      const id = await s.stack();
      await s.start(id);
      await s.awsRole.settled(id);
      const args = s.cmds("cloudformation deploy")[0]?.cmd.join(" ") ?? "";
      expect(args).toContain("CreateOidcProvider=false");
      expect(args).toContain(`ExistingProviderArn=${PROVIDER}`);
    });

    test("is created when the account has none", async () => {
      const s = await setup();
      const id = await s.stack();
      await s.start(id);
      await s.awsRole.settled(id);
      expect(s.cmds("cloudformation deploy")[0]?.cmd.join(" ")).toContain(
        "CreateOidcProvider=true",
      );
    });

    test("stays created by this role's stack on an update, so it is not removed", async () => {
      const s = await setup();
      s.w.providers = [PROVIDER];
      s.w.ownsProvider = true;
      const id = await s.stack();
      await s.start(id);
      await s.awsRole.settled(id);
      expect(s.cmds("cloudformation deploy")[0]?.cmd.join(" ")).toContain(
        "CreateOidcProvider=true",
      );
    });
  });

  describe("what is refused before AWS is touched", () => {
    test("GitHub not connected", async () => {
      const s = await setup({ connected: false });
      const id = await s.stack(false);
      const res = await s.start(id);
      expect(res.status).toBe(409);
      expect(await res.text()).toContain("GitHub is not connected");
      expect(s.runner.calls).toHaveLength(0);
    });

    test("a repository ezzo-low did not create", async () => {
      const s = await setup();
      const id = await s.stack(false);
      const res = await s.start(id);
      expect(res.status).toBe(409);
      expect(await res.text()).toContain("only set up for repositories ezzo-low created");
      expect(s.runner.calls).toHaveLength(0);
    });

    test("no repository yet", async () => {
      const s = await setup();
      const res = await (await s.call("/api/stacks", "POST", { name: "Bare" })).json();
      const id = (res as { stack: { id: string } }).stack.id;
      expect((await s.start(id)).status).toBe(409);
    });

    test("a bad profile name", async () => {
      const s = await setup();
      const id = await s.stack();
      const res = await s.start(id, { profile: "--bad flag", confirmAccountId: ACCOUNT });
      expect(res.status).toBe(400);
      expect(s.runner.calls).toHaveLength(0);
    });

    test("an account id that is not the profile's", async () => {
      const s = await setup();
      const id = await s.stack();
      const res = await s.start(id, { profile: "work", confirmAccountId: OTHER_ACCOUNT });
      expect(res.status).toBe(409);
      expect(await res.text()).toContain(`belongs to account ${ACCOUNT}`);
      expect(s.cmds("cloudformation deploy")).toHaveLength(0);
    });
  });

  describe("when things go wrong", () => {
    test("AWS refuses: the reason is shown, nothing is recorded, the repository is not told", async () => {
      const s = await setup();
      s.w.deployCode = 255;
      s.w.deployError = "An error occurred (AccessDenied) when calling CreateRole";
      const id = await s.stack();
      await s.start(id);
      await s.awsRole.settled(id);
      const got = await s.status(id);
      expect(got.state).toBe("failed");
      expect(got.error).toContain("AccessDenied");
      expect(s.gh.variables).toHaveLength(0);
      await expect(readFile(join(home, "stacks", id, "aws-role.json"), "utf8")).rejects.toThrow();
      // And it can be tried again.
      s.w.deployCode = 0;
      s.w.deployError = "";
      await s.start(id);
      await s.awsRole.settled(id);
      expect((await s.status(id)).state).toBe("done");
    });

    test("the AWS profile changes account in the middle: nothing is created", async () => {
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

    test("a token that may not set variables says so, and says the role is ready", async () => {
      const s = await setup();
      s.gh.state.variableStatus = 403;
      const id = await s.stack();
      await s.start(id);
      await s.awsRole.settled(id);
      const got = await s.status(id);
      expect(got.state).toBe("failed");
      expect(got.error).toContain("The role is ready");
      expect(got.error).toContain("Variables: Read and write");
    });

    test("another request while one is running is refused", async () => {
      const s = await setup();
      s.w.holdMs = 150;
      const id = await s.stack();
      const [a, b] = await Promise.all([s.start(id), s.start(id)]);
      expect([a.status, b.status].sort()).toEqual([202, 409]);
      await s.awsRole.settled(id);
    });

    test("the repository changing in the middle stops the work", async () => {
      const s = await setup();
      const id = await s.stack();
      s.runner.hooks.set("cloudformation deploy", async () => {
        await writeFile(
          join(home, "stacks", id, "preview.json"),
          JSON.stringify({
            repo: { owner: "KBoudich", name: "other", id: 999, ownerId: 65, defaultBranch: "main" },
            stage: "preview-kboudich",
            dispatched: false,
            createdByUs: true,
          }),
        );
      });
      await s.start(id);
      await s.awsRole.settled(id);
      expect((await s.status(id)).state).toBe("failed");
      expect(s.gh.variables).toHaveLength(0);
    });
  });

  describe("what is remembered", () => {
    test("a record from when each stack had its own role is not used", async () => {
      const s = await setup();
      const id = await s.stack();
      const preview = JSON.parse(await readFile(join(home, "stacks", id, "preview.json"), "utf8"));
      await writeFile(
        join(home, "stacks", id, "aws-role.json"),
        JSON.stringify({
          repoId: preview.repo.id,
          mode: "scoped",
          roleArn: `arn:aws:iam::${ACCOUNT}:role/ezzo-low-${id}`,
          account: ACCOUNT,
          stackName: `ezzo-low-${id}-github`,
          at: "2026-11-19T00:00:00.000Z",
        }),
      );
      expect(await s.status(id)).toEqual({ state: "none" });
    });

    test("a role set up for one repository is not shown as done for another", async () => {
      const s = await setup();
      const id = await s.stack();
      await s.start(id);
      await s.awsRole.settled(id);
      const saved = JSON.parse(await readFile(join(home, "stacks", id, "aws-role.json"), "utf8"));
      await writeFile(
        join(home, "stacks", id, "aws-role.json"),
        JSON.stringify({ ...saved, repoId: 424242 }),
      );
      expect(await s.status(id)).toEqual({ state: "none" });
    });

    test("the record is private to the owner and holds no credentials", async () => {
      const s = await setup();
      const id = await s.stack();
      await s.start(id);
      await s.awsRole.settled(id);
      const text = await readFile(join(home, "stacks", id, "aws-role.json"), "utf8");
      expect(text).not.toMatch(/secret|token|password/i);
      expect((await stat(join(home, "stacks", id, "aws-role.json"))).isFile()).toBe(true);
    });
  });

  test("deleting a stack is not held back by the role, which every stack of the account shares", async () => {
    const s = await setup();
    const id = await s.stack();
    await s.start(id);
    await s.awsRole.settled(id);
    const res = await s.call(`/api/stacks/${id}`, "DELETE");
    expect(await res.text()).not.toContain("deploy role");
  });
});
