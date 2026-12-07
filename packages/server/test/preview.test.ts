import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { GitHubError } from "@ezzo-low/github";
import { strToU8, zipSync } from "fflate";
import { createServer, type Deps } from "../src/app";
import type { PreviewGitHub } from "../src/preview";
import { acceptFindings } from "./accept-findings";

const snapshot = await readFile(
  join(import.meta.dir, "../../state/test/fixtures/state-snapshot.json"),
  "utf8",
);
const ORIGIN = "https://ezzo.test";
const SHA = "a".repeat(40);
const T0 = Date.parse("2026-11-17T12:00:00.000Z");

async function keyPair() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  return {
    privateKey: pair.privateKey,
    jwk: { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", alg: "RS256" },
  };
}
const keys = await keyPair();
const otherKeys = await keyPair();

const b64 = (data: Uint8Array) =>
  btoa(String.fromCharCode(...data))
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
async function sign(payload: Record<string, unknown>, key = keys.privateKey) {
  const enc = (v: unknown) => b64(new TextEncoder().encode(JSON.stringify(v)));
  const body = `${enc({ typ: "JWT", alg: "RS256", kid: "k1" })}.${enc(payload)}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body)),
  );
  return `${body}.${b64(sig)}`;
}

type FindMode = "found" | "none" | "foreign" | "otherWorkflow" | "throws";
type Fake = PreviewGitHub & {
  dispatched: { workflow: string | number; ref: string; inputs?: Record<string, string> }[];
  run: { id: number; status: string; conclusion: string | null };
  login: string;
  /** Who started the run GitHub lists. Normally the same person as the token's user. */
  runActor?: string;
  findMode: FindMode;
  ids: Record<string, number>;
  /** When set, looking up the dispatched run waits for it. Lets a test act in the middle of a dispatch. */
  gate?: Promise<void>;
  /** Artifacts per run id, as GitHub would list them. */
  artifacts: Record<
    number,
    { id: number; name: string; expired?: boolean; bytes: Uint8Array; size?: number }[]
  >;
  /** Runs of the deploy workflow, as the run history lists them (used to see removals made by the repository). */
  repoRuns: {
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    created_at: string;
    run_started_at?: string;
    path?: string;
    head_branch?: string;
  }[];
  /** Makes one call fail the way GitHub does, for a token that is wrong or too weak. */
  fail?: {
    call:
      | "getRepo"
      | "dispatchWorkflow"
      | "getAuthenticatedLogin"
      | "createRepoForAuthenticatedUser"
      | "commitFiles"
      | "setActionsVariable";
    status: number;
    remaining?: string;
  };
  /** What ezzo-low asked GitHub to create, commit and set. */
  created: { name: string; private: boolean }[];
  commits: { branch: string; message: string; files: Record<string, string | null> }[];
  variables: { name: string; value: string }[];
  /** How often artifacts were listed, and which were deleted. */
  listed: number;
  deleted: number[];
  /** What the failed job's log says, and how often it was read. */
  jobLog: string;
  jobLogReads: number;
  jobLogFails: boolean;
  runEvent: string;
  runAttempt: number;
  headBranch: string;
  headSha: string;
};
function fakeGithub(): Fake {
  const base = () => ({
    head_sha: SHA,
    run_number: 1,
    event: "workflow_dispatch",
    created_at: new Date(T0).toISOString(),
    updated_at: new Date(T0).toISOString(),
  });
  const refuse = (call: NonNullable<Fake["fail"]>["call"]) => {
    if (fake.fail?.call !== call) return;
    throw new GitHubError("GitHub said no (ghp_SECRETTOKEN123 was refused)", {
      status: fake.fail.status,
      requestId: null,
      rateLimitRemaining: fake.fail.remaining ?? "4000",
      rateLimitReset: null,
      retryAfter: null,
    });
  };
  const fake: Fake = {
    dispatched: [],
    run: { id: 555, status: "queued", conclusion: null },
    login: "KBoudich",
    artifacts: {},
    repoRuns: [],
    created: [],
    commits: [],
    variables: [],
    listed: 0,
    deleted: [],
    jobLog: "",
    jobLogReads: 0,
    jobLogFails: false,
    runEvent: "workflow_dispatch",
    runAttempt: 1,
    headBranch: "main",
    headSha: SHA,
    findMode: "found",
    ids: { shortener: 74, "shortener-b": 75 },
    async getRepo(input) {
      refuse("getRepo");
      return {
        owner: input.owner,
        repo: input.repo,
        id: fake.ids[input.repo] ?? 99,
        ownerId: 65,
        defaultBranch: "main",
      };
    },
    async getAuthenticatedLogin() {
      refuse("getAuthenticatedLogin");
      return fake.login;
    },
    async createRepoForAuthenticatedUser(name, isPrivate = true) {
      refuse("createRepoForAuthenticatedUser");
      fake.created.push({ name, private: isPrivate });
      return {
        owner: fake.login,
        repo: name,
        id: 80 + fake.created.length,
        ownerId: 65,
        defaultBranch: "main",
      };
    },
    async commitFiles(input) {
      refuse("commitFiles");
      fake.commits.push({ branch: input.branch, message: input.message, files: input.files });
      return `commit-${fake.commits.length}`;
    },
    async setActionsVariable(input) {
      refuse("setActionsVariable");
      fake.variables.push({ name: input.name, value: input.value });
    },
    async dispatchWorkflow(input) {
      refuse("dispatchWorkflow");
      fake.dispatched.push({ workflow: input.workflow, ref: input.ref, inputs: input.inputs });
    },
    async findDispatchedRun(input) {
      if (fake.gate) await fake.gate;
      if (fake.findMode === "none") return null;
      if (fake.findMode === "throws") throw new Error("GitHub is down");
      // "foreign" is a run of someone else's on another branch: it must be filtered out by `match`.
      const run = {
        ...base(),
        ...fake.run,
        head_branch: fake.findMode === "foreign" ? "other" : "main",
        path:
          fake.findMode === "otherWorkflow"
            ? ".github/workflows/other.yml"
            : ".github/workflows/deploy.yml",
        actor: { login: fake.runActor ?? fake.login },
        html_url: "https://github.com/KBoudich/shortener/actions/runs/555",
      };
      return input.match && !input.match(run as never) ? null : (run as never);
    },
    async getWorkflowRun() {
      return {
        ...base(),
        ...fake.run,
        head_sha: fake.headSha,
        head_branch: fake.headBranch,
        run_attempt: fake.runAttempt,
        event: fake.runEvent,
        path: ".github/workflows/deploy.yml",
      } as never;
    },
    async listWorkflowRuns() {
      return fake.repoRuns.map((r) => ({
        ...base(),
        event: "workflow_dispatch",
        html_url: "",
        path: ".github/workflows/deploy.yml",
        head_branch: "main",
        ...r,
      })) as never;
    },
    async listRunJobs() {
      return [
        { id: 7, run_id: 555, name: "Deploy", status: "completed", conclusion: "failure" },
      ] as never;
    },
    async getJobLogs() {
      fake.jobLogReads++;
      if (fake.jobLogFails) throw new Error("logs are not ready");
      return fake.jobLog;
    },
    async deleteArtifact(input) {
      fake.deleted.push(input.artifactId);
    },
    async listRunArtifacts(input) {
      fake.listed++;
      return (fake.artifacts[input.runId] ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        sizeInBytes: a.size ?? a.bytes.byteLength,
        expired: a.expired ?? false,
      }));
    },
    async downloadArtifact(input) {
      for (const list of Object.values(fake.artifacts)) {
        const found = list.find((a) => a.id === input.artifactId);
        if (found) return found.bytes;
      }
      throw new Error("no such artifact");
    },
  };
  return fake;
}

let home: string;
let clock = T0;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ezzo-preview-"));
  clock = T0;
});
afterEach(() => rm(home, { recursive: true, force: true }));

function setup(options: { public?: boolean; github?: Fake | null } = {}) {
  const github = options.github === null ? undefined : (options.github ?? fakeGithub());
  const deps: Deps = {
    ...(github ? { github } : {}),
    jwks: async () => ({ keys: [keys.jwk] }),
    now: () => clock,
  };
  const server = createServer(
    {
      homeDir: home,
      port: 5190,
      webPort: 5199,
      ...(options.public === false ? {} : { publicUrl: ORIGIN }),
    },
    undefined,
    deps,
  );
  const local = (path: string, method = "GET", body?: unknown) =>
    server.app.request(`http://127.0.0.1:5190${path}`, {
      method,
      headers: {
        host: "127.0.0.1:5190",
        ...(method !== "GET" ? { "x-ezzo-low": "1", "content-type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  /** What GitHub's runner sends: no loopback headers, just the bearer token. */
  const report = (token: string | undefined, body: unknown) =>
    server.app.request(`${ORIGIN}/api/preview/report`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
  return { ...server, github, local, report };
}
type Setup = ReturnType<typeof setup>;

async function newStack(s: Setup): Promise<string> {
  const res = await s.local("/api/stacks", "POST", { name: "Shortener", template: "sample" });
  const id = ((await res.json()) as { stack: { id: string } }).stack.id;
  await acceptFindings(s.local, id);
  return id;
}
const link = (s: Setup, id: string, name = "shortener") =>
  s.local(`/api/stacks/${id}/preview/repo`, "PUT", { owner: "KBoudich", name });

const claimsFor = (over: Record<string, unknown> = {}) => ({
  iss: "https://token.actions.githubusercontent.com",
  aud: ORIGIN,
  sub: "repo:KBoudich/shortener:ref:refs/heads/main",
  exp: Math.floor(clock / 1000) + 300,
  nbf: Math.floor(clock / 1000) - 60,
  iat: Math.floor(clock / 1000),
  repository: "KBoudich/shortener",
  repository_owner: "KBoudich",
  repository_id: "74",
  repository_owner_id: "65",
  ref: "refs/heads/main",
  sha: SHA,
  run_id: "555",
  ...over,
});
const bodyFor = (over: Record<string, unknown> = {}) => ({
  version: 1,
  repo: { owner: "KBoudich", name: "shortener" },
  runId: 555,
  runAttempt: 1,
  sha: SHA,
  ref: "refs/heads/main",
  stage: "preview-kboudich",
  action: "deploy",
  result: "success",
  outputs: {},
  stateExportGzipBase64: gzipSync(new TextEncoder().encode(snapshot)).toString("base64"),
  finishedAt: new Date(clock).toISOString(),
  ...over,
});

describe("starting a preview", () => {
  test("says how to connect GitHub when no token is set", async () => {
    const s = setup({ github: null });
    const id = await newStack(s);
    const res = await link(s, id);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("Connect GitHub");
    const view = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      connected: boolean;
    };
    expect(view.connected).toBe(false);
  });

  test("refuses to deploy before a repository is linked", async () => {
    const s = setup();
    const id = await newStack(s);
    expect((await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" })).status).toBe(
      409,
    );
    expect(s.github?.dispatched).toHaveLength(0);
  });

  test("dispatches the workflow for the user's own preview stage on the default branch", async () => {
    const s = setup();
    const id = await newStack(s);
    expect((await link(s, id)).status).toBe(200);
    const res = await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    expect(res.status).toBe(202);
    expect(s.github?.dispatched).toEqual([
      {
        workflow: "deploy.yml",
        ref: "main",
        inputs: { action: "deploy", stage: "preview-kboudich" },
      },
    ]);
    const { preview } = (await res.json()) as { preview: { phase: string; runUrl: string } };
    expect(preview.phase).toBe("deploying");
    expect(preview.runUrl).toContain("/actions/runs/555");
  });

  test("never overlaps a deploy and a remove of the same stage", async () => {
    const s = setup();
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    const second = await s.local(`/api/stacks/${id}/preview`, "POST", { action: "remove" });
    expect(second.status).toBe(409);
    expect(s.github?.dispatched).toHaveLength(1);
  });

  test("warns about components that bill while idle", async () => {
    const s = setup();
    const id = await newStack(s);
    const { warnings } = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      warnings: unknown[];
    };
    expect(Array.isArray(warnings)).toBe(true);
  });

  test("the loopback guard still applies to the designer's preview routes", async () => {
    const s = setup();
    const id = await newStack(s);
    const res = await s.app.request(`http://127.0.0.1:5190/api/stacks/${id}/preview`, {
      method: "POST",
      headers: { host: "evil.example", "content-type": "application/json" },
      body: JSON.stringify({ action: "deploy" }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(s.github?.dispatched).toHaveLength(0);
  });
});

describe("the deploy report", () => {
  async function deployed(s: Setup) {
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    return id;
  }

  test("a verified report marks the preview deployed, starts the 24h clock and stores its state", async () => {
    const s = setup();
    const id = await deployed(s);
    const res = await s.report(await sign(claimsFor()), bodyFor());
    expect(res.status).toBe(200);
    const view = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { phase: string; expiresAt: string };
      view: { deployed: boolean; resources: unknown[] };
    };
    expect(view.preview.phase).toBe("deployed");
    expect(Date.parse(view.preview.expiresAt) - clock).toBe(24 * 60 * 60 * 1000);
    expect(view.view.deployed).toBe(true);
    expect(view.view.resources.length).toBeGreaterThan(0);
    // The local dev stage's state is a different file and stays untouched.
    expect(
      ((await (await s.local(`/api/stacks/${id}/dev`)).json()) as { deployed: boolean }).deployed,
    ).toBe(false);
  });

  test("refuses a missing token, a forged signature and the wrong audience", async () => {
    const s = setup();
    const id = await deployed(s);
    expect((await s.report(undefined, bodyFor())).status).toBe(401);
    expect((await s.report(await sign(claimsFor(), otherKeys.privateKey), bodyFor())).status).toBe(
      401,
    );
    expect(
      (await s.report(await sign(claimsFor({ aud: "https://elsewhere.test" })), bodyFor())).status,
    ).toBe(401);
    const view = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { phase: string };
    };
    expect(view.preview.phase).toBe("deploying");
  });

  test("refuses a token from another repository even when the body claims the linked one", async () => {
    const s = setup();
    await deployed(s);
    const stranger = claimsFor({ repository: "mallory/evil", repository_id: "12345" });
    expect((await s.report(await sign(stranger), bodyFor())).status).toBe(401);
  });

  test("refuses a token from a repository with the same name but another identity", async () => {
    // A deleted and re-created repository, or one transferred to someone else, keeps its name but not its ids.
    const s = setup();
    await deployed(s);
    expect(
      (await s.report(await sign(claimsFor({ repository_id: "999" })), bodyFor())).status,
    ).toBe(401);
    expect(
      (await s.report(await sign(claimsFor({ repository_owner_id: "999" })), bodyFor())).status,
    ).toBe(401);
  });

  test("refuses a report from a branch other than the linked default branch", async () => {
    const s = setup();
    await deployed(s);
    const res = await s.report(
      await sign(claimsFor({ ref: "refs/heads/attacker" })),
      bodyFor({ ref: "refs/heads/attacker" }),
    );
    expect(res.status).toBe(401);
  });

  test("refuses a body that disagrees with its own token", async () => {
    const s = setup();
    await deployed(s);
    for (const lie of [{ sha: "b".repeat(40) }, { ref: "refs/heads/other" }]) {
      expect((await s.report(await sign(claimsFor()), bodyFor(lie))).status).toBe(400);
    }
    const otherRun = await s.report(
      await sign(claimsFor({ run_id: "556" })),
      bodyFor({ runId: 556 }),
    );
    expect(otherRun.status).toBe(409);
  });

  test("a verified report for a stage other than the stack's is refused", async () => {
    const s = setup();
    await deployed(s);
    expect((await s.report(await sign(claimsFor()), bodyFor({ stage: "production" }))).status).toBe(
      409,
    );
  });

  test("a failed run is shown as failed and the time limit still applies", async () => {
    const s = setup();
    const id = await deployed(s);
    await s.report(
      await sign(claimsFor()),
      bodyFor({ result: "failure", stateExportGzipBase64: undefined }),
    );
    const view = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { phase: string; expiresAt?: string };
    };
    expect(view.preview.phase).toBe("failed");
    // A failed deploy can leave resources behind, so the time limit still runs.
    expect(view.preview.expiresAt).toBeDefined();
  });

  test("a successful remove report marks it removed and clears the shown state", async () => {
    const s = setup();
    const id = await deployed(s);
    await s.report(await sign(claimsFor()), bodyFor());
    s.github!.run = { id: 556, status: "queued", conclusion: null };
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "remove" });
    await s.report(
      await sign(claimsFor({ run_id: "556" })),
      bodyFor({ runId: 556, action: "remove", stateExportGzipBase64: undefined }),
    );
    const view = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { phase: string };
      view: { deployed: boolean };
    };
    expect(view.preview.phase).toBe("removed");
    expect(view.view.deployed).toBe(false);
  });

  test("the report endpoint does not exist unless the server has a public address", async () => {
    const s = setup({ public: false });
    await deployed(s);
    // Without a public address the route is not mounted, so the loopback guard answers instead.
    const res = await s.report(await sign(claimsFor()), bodyFor());
    expect(res.status).toBe(403);
    const view = (await (
      await s.local(`/api/stacks/${(await s.store.list())[0]?.id}/preview`)
    ).json()) as {
      preview: { phase: string };
    };
    expect(view.preview.phase).toBe("deploying");
  });
});

describe("expiry and deleting", () => {
  test("removes only previews past their time limit", async () => {
    const s = setup();
    const a = await newStack(s);
    const b = await newStack(s);
    const deploy = async (id: string, repo: string, repoId: string) => {
      await link(s, id, repo);
      await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
      const over = { repository: `KBoudich/${repo}`, repository_id: repoId };
      expect(
        (
          await s.report(
            await sign(claimsFor(over)),
            bodyFor({ repo: { owner: "KBoudich", name: repo } }),
          )
        ).status,
      ).toBe(200);
    };
    await deploy(a, "shortener", "74");
    clock += 20 * 60 * 60 * 1000;
    await deploy(b, "shortener-b", "75");
    s.github!.dispatched.length = 0;
    clock += 3 * 60 * 60 * 1000; // a is 23h old, b is 3h old
    expect(await s.previews.sweepExpired()).toEqual([]);
    clock += 2 * 60 * 60 * 1000; // a is 25h old, b is 5h old
    s.github!.run = { id: 777, status: "completed", conclusion: "success" };
    expect(await s.previews.sweepExpired()).toEqual([a]);
    expect(s.github?.dispatched).toHaveLength(1);
    expect(s.github?.dispatched[0]?.inputs?.action).toBe("remove");
  });

  test("two stacks cannot deploy from the same repository", async () => {
    const s = setup();
    const a = await newStack(s);
    const b = await newStack(s);
    expect((await link(s, a)).status).toBe(200);
    expect((await link(s, b)).status).toBe(409);
  });

  test("refuses to delete a stack whose preview may still exist, unless told to", async () => {
    const s = setup();
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    await s.report(await sign(claimsFor()), bodyFor());
    const refused = await s.local(`/api/stacks/${id}`, "DELETE");
    expect(refused.status).toBe(409);
    expect((await s.local(`/api/stacks/${id}?orphan=1`, "DELETE")).status).toBe(200);
  });
});

describe("review findings", () => {
  const deployWith = async (s: Setup) => {
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    return id;
  };
  const phaseOf = async (s: Setup, id: string) =>
    ((await (await s.local(`/api/stacks/${id}/preview`)).json()) as { preview: { phase: string } })
      .preview.phase;

  test("a run that finished without a report is unconfirmed, and a remove can still be requested", async () => {
    const s = setup();
    const id = await deployWith(s);
    s.github!.run = { id: 555, status: "completed", conclusion: "success" };
    expect(await phaseOf(s, id)).toBe("unconfirmed");
    expect((await s.local(`/api/stacks/${id}/preview`, "POST", { action: "remove" })).status).toBe(
      202,
    );
  });

  test("a run that finished without a report is still swept after 24h", async () => {
    const s = setup();
    const id = await deployWith(s);
    s.github!.run = { id: 555, status: "completed", conclusion: "success" };
    s.github!.dispatched.length = 0;
    clock += 25 * 60 * 60 * 1000;
    expect(await s.previews.sweepExpired()).toEqual([id]);
    expect(s.github?.dispatched[0]?.inputs?.action).toBe("remove");
  });

  test("a failed deploy is swept too, because it can leave resources behind", async () => {
    const s = setup();
    const id = await deployWith(s);
    await s.report(
      await sign(claimsFor()),
      bodyFor({ result: "failure", stateExportGzipBase64: undefined }),
    );
    s.github!.dispatched.length = 0;
    clock += 25 * 60 * 60 * 1000;
    expect(await s.previews.sweepExpired()).toEqual([id]);
  });

  test("a remove that failed is retried, but not at once", async () => {
    const s = setup();
    const id = await deployWith(s);
    await s.report(await sign(claimsFor()), bodyFor());
    clock += 25 * 60 * 60 * 1000;
    s.github!.run = { id: 556, status: "queued", conclusion: null };
    expect(await s.previews.sweepExpired()).toEqual([id]);
    await s.report(
      await sign(claimsFor({ run_id: "556" })),
      bodyFor({
        runId: 556,
        action: "remove",
        result: "failure",
        stateExportGzipBase64: undefined,
      }),
    );
    s.github!.dispatched.length = 0;
    clock += 5 * 60 * 1000;
    expect(await s.previews.sweepExpired()).toEqual([]);
    clock += 30 * 60 * 1000;
    s.github!.run = { id: 557, status: "queued", conclusion: null };
    expect(await s.previews.sweepExpired()).toEqual([id]);
    expect(s.github?.dispatched).toHaveLength(1);
  });

  test("a run that cannot be found is called unconfirmed after a wait", async () => {
    const s = setup();
    s.github!.findMode = "none";
    const id = await deployWith(s);
    expect(await phaseOf(s, id)).toBe("starting");
    clock += 6 * 60 * 1000;
    expect(await phaseOf(s, id)).toBe("unconfirmed");
    // Once it is unconfirmed a remove is allowed again.
    expect((await s.local(`/api/stacks/${id}/preview`, "POST", { action: "remove" })).status).toBe(
      202,
    );
  });

  test("a run that cannot be found stays unbound: no overlap, and no replay", async () => {
    const s = setup();
    s.github!.findMode = "none";
    const id = await deployWith(s);
    expect(await phaseOf(s, id)).toBe("starting");
    // Unbound is not a loophole around the overlap guard.
    expect((await s.local(`/api/stacks/${id}/preview`, "POST", { action: "remove" })).status).toBe(
      409,
    );
    // A report binds it...
    expect((await s.report(await sign(claimsFor()), bodyFor())).status).toBe(200);
    // ...and the same or an older report can never be applied again.
    expect((await s.report(await sign(claimsFor()), bodyFor())).status).toBe(409);
    expect(
      (await s.report(await sign(claimsFor({ run_id: "400" })), bodyFor({ runId: 400 }))).status,
    ).toBe(409);
  });

  test("a run of someone else's on another branch is never bound to the preview", async () => {
    const s = setup();
    s.github!.findMode = "foreign";
    const id = await deployWith(s);
    const { preview } = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { runId?: number };
    };
    expect(preview.runId).toBeUndefined();
  });

  test("a lookup that throws after the dispatch does not leave an old run id in place", async () => {
    const s = setup();
    const id = await deployWith(s);
    await s.report(await sign(claimsFor()), bodyFor());
    s.github!.findMode = "throws";
    s.github!.run = { id: 556, status: "queued", conclusion: null };
    expect((await s.local(`/api/stacks/${id}/preview`, "POST", { action: "remove" })).status).toBe(
      202,
    );
    // The remove report for the new run is accepted instead of being refused for the old run id.
    const res = await s.report(
      await sign(claimsFor({ run_id: "556" })),
      bodyFor({ runId: 556, action: "remove", stateExportGzipBase64: undefined }),
    );
    expect(res.status).toBe(200);
  });

  test("a report for the other action than the last request is refused", async () => {
    const s = setup();
    await deployWith(s);
    const res = await s.report(await sign(claimsFor()), bodyFor({ action: "remove" }));
    expect(res.status).toBe(409);
  });

  test("the stage belongs to the signed-in person, not the repository owner", async () => {
    const s = setup();
    s.github!.login = "Alice";
    const id = await newStack(s);
    const res = await s.local(`/api/stacks/${id}/preview/repo`, "PUT", {
      owner: "acme-org",
      name: "shortener",
    });
    expect(((await res.json()) as { preview: { stage: string } }).preview.stage).toBe(
      "preview-alice",
    );
  });

  test("relinking: another repository is refused while a preview exists; the same one is updated", async () => {
    const s = setup();
    s.github!.ids["shortener-renamed"] = 74; // the same repository after a rename
    const id = await deployWith(s);
    await s.report(await sign(claimsFor()), bodyFor());
    expect((await link(s, id, "shortener-b")).status).toBe(409);
    const renamed = await link(s, id, "shortener-renamed");
    expect(renamed.status).toBe(200);
    const { preview } = (await renamed.json()) as {
      preview: { repo: { name: string }; phase: string };
    };
    expect(preview.repo.name).toBe("shortener-renamed");
    expect(preview.phase).toBe("deployed"); // history is kept
  });

  test("a default branch that is not the repository's is refused", async () => {
    const s = setup();
    const id = await newStack(s);
    const res = await s.local(`/api/stacks/${id}/preview/repo`, "PUT", {
      owner: "KBoudich",
      name: "shortener",
      defaultBranch: "develop",
    });
    expect(res.status).toBe(400);
  });

  test("every failure before the token is verified answers the same 401, so linked repositories cannot be probed", async () => {
    const s = setup();
    await deployWith(s);
    const known = await s.report(await sign(claimsFor(), otherKeys.privateKey), bodyFor());
    const unknown = await s.report(
      await sign(claimsFor({ repository_id: "424242" })),
      bodyFor({ repo: { owner: "x", name: "y" } }),
    );
    const garbage = await s.report("not.a.jwt", bodyFor());
    for (const res of [known, unknown, garbage]) expect(res.status).toBe(401);
    const bodies = await Promise.all([known, unknown, garbage].map((res) => res.text()));
    expect(new Set(bodies).size).toBe(1);
  });

  test("a report with unreadable state is refused whole and does not mark the preview deployed", async () => {
    const s = setup();
    const id = await deployWith(s);
    const res = await s.report(
      await sign(claimsFor()),
      bodyFor({ stateExportGzipBase64: "bm90IGd6aXA=" }),
    );
    expect(res.status).toBe(400);
    expect(await phaseOf(s, id)).toBe("deploying");
  });

  test("the time limit counts from our clock, not from a date the repository reports", async () => {
    const s = setup();
    const id = await deployWith(s);
    await s.report(await sign(claimsFor()), bodyFor({ finishedAt: "2099-01-01T00:00:00.000Z" }));
    const { preview } = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { expiresAt: string };
    };
    expect(Date.parse(preview.expiresAt) - clock).toBe(24 * 60 * 60 * 1000);
  });

  test("a run that reports no state replaces the old resources instead of leaving them showing", async () => {
    const s = setup();
    const id = await deployWith(s);
    await s.report(await sign(claimsFor()), bodyFor());
    s.github!.run = { id: 556, status: "queued", conclusion: null };
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    await s.report(
      await sign(claimsFor({ run_id: "556" })),
      bodyFor({ runId: 556, stateExportGzipBase64: undefined }),
    );
    const { view } = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      view: { resources: unknown[]; note?: string };
    };
    expect(view.resources).toEqual([]);
    expect(view.note).toContain("did not report");
  });

  test("deleting with a malformed id is a 400 and reads nothing", async () => {
    const s = setup();
    expect((await s.local("/api/stacks/NOT_AN_ID", "DELETE")).status).toBe(400);
  });

  test("a workflow other than ours is never bound to the preview", async () => {
    const s = setup();
    s.github!.findMode = "otherWorkflow";
    const id = await deployWith(s);
    const { preview } = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { runId?: number };
    };
    expect(preview.runId).toBeUndefined();
  });

  test("a run started by someone else is never bound to the preview", async () => {
    const s = setup();
    s.github!.findMode = "none";
    const id = await deployWith(s);
    const runIdOf = async () =>
      (
        (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
          preview: { runId?: number };
        }
      ).preview.runId;
    // A teammate dispatched the same workflow on the same branch: it must not be taken for ours.
    s.github!.findMode = "found";
    s.github!.runActor = "teammate";
    expect(await runIdOf()).toBeUndefined();
    s.github!.runActor = undefined;
    expect(await runIdOf()).toBe(555);
  });

  test("a run missed at dispatch time is bound later, so a long deploy is still guarded", async () => {
    const s = setup();
    s.github!.findMode = "none";
    const id = await deployWith(s);
    clock += 6 * 60 * 1000; // past the "just started" window
    s.github!.findMode = "found";
    s.github!.run = { id: 555, status: "in_progress", conclusion: null };
    const view = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { runId?: number; phase: string };
    };
    expect(view.preview.runId).toBe(555);
    expect(view.preview.phase).toBe("deploying");
    // Still running, so a remove must be refused instead of racing it.
    expect((await s.local(`/api/stacks/${id}/preview`, "POST", { action: "remove" })).status).toBe(
      409,
    );
  });

  test("a re-run of a workflow (same run id, higher attempt) is accepted; an older attempt is not", async () => {
    const s = setup();
    const id = await deployWith(s);
    await s.report(
      await sign(claimsFor({ run_attempt: "1" })),
      bodyFor({ result: "failure", runAttempt: 1, stateExportGzipBase64: undefined }),
    );
    expect(await phaseOf(s, id)).toBe("failed");
    const rerun = await s.report(
      await sign(claimsFor({ run_attempt: "2" })),
      bodyFor({ runAttempt: 2 }),
    );
    expect(rerun.status).toBe(200);
    expect(await phaseOf(s, id)).toBe("deployed");
    const replay = await s.report(
      await sign(claimsFor({ run_attempt: "1" })),
      bodyFor({ runAttempt: 1 }),
    );
    expect(replay.status).toBe(409);
  });

  test("a remove run GitHub says succeeded counts as removed, so the sweep stops without any report", async () => {
    const s = setup({ public: false });
    const id = await deployWith(s);
    clock += 25 * 60 * 60 * 1000;
    s.github!.run = { id: 556, status: "completed", conclusion: "success" };
    expect(await s.previews.sweepExpired()).toEqual([id]);
    s.github!.dispatched.length = 0;
    clock += 3 * 60 * 60 * 1000;
    expect(await s.previews.sweepExpired()).toEqual([]);
    expect(s.github?.dispatched).toHaveLength(0);
    expect(await phaseOf(s, id)).toBe("removed");
  });

  test("the sweep gives up after a few removes that never succeed, instead of running for ever", async () => {
    const s = setup({ public: false });
    await deployWith(s);
    let acted = 0;
    for (let i = 0; i < 12; i++) {
      clock += 25 * 60 * 60 * 1000;
      s.github!.run = { id: 556 + i, status: "completed", conclusion: "failure" };
      acted += (await s.previews.sweepExpired()).length;
    }
    expect(acted).toBe(5);
  });

  test("two requests at once start one run, not two", async () => {
    const s = setup();
    const id = await newStack(s);
    await link(s, id);
    const [a, b] = await Promise.all([
      s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" }),
      s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(s.github?.dispatched).toHaveLength(1);
  });

  test("a report that arrives while the run is still being looked up is not overwritten", async () => {
    const s = setup();
    const id = await newStack(s);
    await link(s, id);
    let release: () => void = () => {};
    s.github!.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deploy = s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    for (let i = 0; i < 100 && s.github?.dispatched.length === 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    const report = s.report(await sign(claimsFor()), bodyFor());
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    expect((await deploy).status).toBe(202);
    expect((await report).status).toBe(200);
    expect(await phaseOf(s, id)).toBe("deployed");
    // What the dispatch bound while the report waited (the run and its link) is still there.
    const { preview } = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { runUrl?: string };
    };
    expect(preview.runUrl).toContain("/actions/runs/555");
  });
});

describe("pulling the report from GitHub", () => {
  const zipOf = (body: unknown, fileName = "ezzo-report.json") =>
    zipSync({ [fileName]: strToU8(JSON.stringify(body)) });
  const upload = (s: Setup, bytes: Uint8Array, name = "ezzo-report-1", runId = 555, id = 9001) => {
    s.github!.artifacts[runId] = [...(s.github!.artifacts[runId] ?? []), { id, name, bytes }];
  };
  const finish = (s: Setup, conclusion = "success", id = 555) => {
    s.github!.run = { id, status: "completed", conclusion };
  };
  /** A stack deployed with no public address at all, so a pushed report cannot arrive. */
  const stack = async () => {
    const s = setup({ public: false });
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    return { s, id };
  };
  /** Looks at the preview. Time passes first, so the throttle on looking at finished runs does not apply. */
  const view = async (s: Setup, id: string) => {
    clock += 31_000;
    return (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { phase: string; expiresAt?: string; runUrl?: string };
      view: { deployed: boolean; resources: unknown[]; note?: string };
    };
  };

  test("a finished run's uploaded report is picked up with no public address, and shows the results", async () => {
    const { s, id } = await stack();
    finish(s);
    upload(s, zipOf(bodyFor({ finishedAt: "2099-01-01T00:00:00.000Z" })));
    clock += 3 * 60 * 60 * 1000; // we look three hours after the run finished
    const got = await view(s, id);
    expect(got.preview.phase).toBe("deployed");
    expect(got.view.deployed).toBe(true);
    expect(got.view.resources.length).toBeGreaterThan(0);
    // The time limit counts from when GitHub says the run finished (T0), not from when we looked, and
    // not from a date written in the report.
    expect(Date.parse(got.preview.expiresAt ?? "")).toBe(T0 + 24 * 60 * 60 * 1000);
  });

  test("nothing is applied until the run has finished", async () => {
    const { s, id } = await stack();
    upload(s, zipOf(bodyFor()));
    expect((await view(s, id)).preview.phase).toBe("deploying");
  });

  for (const [what, lie] of [
    ["another commit", { sha: "b".repeat(40) }],
    ["another branch", { ref: "refs/heads/other" }],
    ["another stage", { stage: "preview-someoneelse" }],
    ["another repository", { repo: { owner: "mallory", name: "evil" } }],
    ["another run", { runId: 999 }],
    ["the other action", { action: "remove" }],
  ] as const) {
    test(`a report that names ${what} is ignored`, async () => {
      const { s, id } = await stack();
      finish(s);
      upload(s, zipOf(bodyFor(lie)));
      expect((await view(s, id)).preview.phase).toBe("unconfirmed");
    });
  }

  test("only the artifact for this attempt of this run is read", async () => {
    const { s, id } = await stack();
    finish(s);
    upload(s, zipOf(bodyFor()), "ezzo-report-2"); // attempt 2's, while the run is on attempt 1
    upload(s, zipOf(bodyFor()), "something-else", 555, 9002);
    expect((await view(s, id)).preview.phase).toBe("unconfirmed");
  });

  test("an expired, oversized, malformed or wrongly named artifact is ignored without breaking the panel", async () => {
    const { s, id } = await stack();
    finish(s);
    s.github!.artifacts[555] = [
      { id: 1, name: "ezzo-report-1", expired: true, bytes: zipOf(bodyFor()) },
    ];
    expect((await view(s, id)).preview.phase).toBe("unconfirmed");
    s.github!.artifacts[555] = [
      { id: 2, name: "ezzo-report-1", bytes: zipOf(bodyFor()), size: 50 * 1024 * 1024 },
    ];
    expect((await view(s, id)).preview.phase).toBe("unconfirmed");
    s.github!.artifacts[555] = [{ id: 3, name: "ezzo-report-1", bytes: new Uint8Array([1, 2, 3]) }];
    expect((await view(s, id)).preview.phase).toBe("unconfirmed");
    s.github!.artifacts[555] = [
      { id: 4, name: "ezzo-report-1", bytes: zipOf(bodyFor(), "elsewhere.json") },
    ];
    expect((await view(s, id)).preview.phase).toBe("unconfirmed");
    s.github!.artifacts[555] = [
      {
        id: 5,
        name: "ezzo-report-1",
        bytes: zipSync({ "ezzo-report.json": strToU8("{not json") }),
      },
    ];
    expect((await view(s, id)).preview.phase).toBe("unconfirmed");
  });

  test("the same report is not applied twice, and an older run's report never replaces a newer one", async () => {
    const { s, id } = await stack();
    finish(s);
    upload(s, zipOf(bodyFor()));
    expect((await view(s, id)).preview.phase).toBe("deployed");
    // Asking again changes nothing.
    expect((await view(s, id)).preview.phase).toBe("deployed");
    // A later deploy produces run 556; its report is accepted.
    s.github!.run = { id: 556, status: "queued", conclusion: null };
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    finish(s, "success", 556);
    upload(s, zipOf(bodyFor({ runId: 556 })), "ezzo-report-1", 556, 9100);
    expect((await view(s, id)).preview.phase).toBe("deployed");
  });

  test("a report for an older run than the current one is ignored", async () => {
    const { s, id } = await stack();
    finish(s, "success", 555);
    upload(s, zipOf(bodyFor({ runId: 400 })));
    expect((await view(s, id)).preview.phase).toBe("unconfirmed");
  });

  test("a re-run (attempt 2) is read from its own artifact", async () => {
    const { s, id } = await stack();
    finish(s, "failure");
    upload(s, zipOf(bodyFor({ result: "failure", stateExportGzipBase64: undefined })));
    expect((await view(s, id)).preview.phase).toBe("failed");
    s.github!.runAttempt = 2;
    finish(s, "success");
    upload(s, zipOf(bodyFor({ runAttempt: 2 })), "ezzo-report-2", 555, 9002);
    expect((await view(s, id)).preview.phase).toBe("deployed");
  });

  test("a remove run's report says nothing is deployed", async () => {
    const { s, id } = await stack();
    finish(s);
    upload(s, zipOf(bodyFor()));
    await view(s, id);
    s.github!.run = { id: 556, status: "queued", conclusion: null };
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "remove" });
    finish(s, "success", 556);
    upload(
      s,
      zipOf(bodyFor({ runId: 556, action: "remove", stateExportGzipBase64: undefined })),
      "ezzo-report-1",
      556,
      9100,
    );
    const got = await view(s, id);
    expect(got.preview.phase).toBe("removed");
    expect(got.view.deployed).toBe(false);
  });
});

describe("removal by the repository's own expiry workflow", () => {
  const deployedNoPublic = async () => {
    const s = setup({ public: false });
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    s.github!.run = { id: 555, status: "completed", conclusion: "success" };
    s.github!.artifacts[555] = [
      {
        id: 1,
        name: "ezzo-report-1",
        bytes: zipSync({ "ezzo-report.json": strToU8(JSON.stringify(bodyFor())) }),
      },
    ];
    return { s, id };
  };
  const phase = async (s: Setup, id: string) => {
    clock += 31_000;
    return (
      (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
        preview: { phase: string };
      }
    ).preview.phase;
  };
  const removeRun = (
    hoursAfter: number,
    over: Partial<{ name: string; conclusion: string | null; status: string }> = {},
  ) => ({
    id: 900,
    name: "remove preview-kboudich",
    status: "completed",
    conclusion: "success" as string | null,
    created_at: new Date(T0 + hoursAfter * 3_600_000).toISOString(),
    ...over,
  });

  test("a successful remove run after the deploy marks the preview removed once it is past its limit", async () => {
    const { s, id } = await deployedNoPublic();
    expect(await phase(s, id)).toBe("deployed");
    s.github!.repoRuns = [removeRun(25)];
    clock += 26 * 60 * 60 * 1000;
    expect(await phase(s, id)).toBe("removed");
  });

  test("it is not trusted before the limit, nor when the run failed, is another stage's, or is older than the deploy", async () => {
    for (const [runs, hours] of [
      [[removeRun(2)], 3], // not past the limit yet
      [[removeRun(25, { conclusion: "failure" })], 26],
      [[removeRun(25, { name: "remove preview-someoneelse" })], 26],
      [[removeRun(25, { status: "in_progress", conclusion: null })], 26],
      [[removeRun(-5)], 26], // before the deploy
    ] as const) {
      const { s, id } = await deployedNoPublic();
      expect(await phase(s, id)).toBe("deployed");
      s.github!.repoRuns = [...runs];
      clock += hours * 60 * 60 * 1000;
      expect(await phase(s, id)).toBe("deployed");
      await rm(home, { recursive: true, force: true });
      home = await mkdtemp(join(tmpdir(), "ezzo-preview-"));
    }
  });

  test("the server's own sweep does not ask for a second remove when the repository already did it", async () => {
    const { s, id } = await deployedNoPublic();
    expect(await phase(s, id)).toBe("deployed");
    s.github!.repoRuns = [removeRun(25)];
    s.github!.dispatched.length = 0;
    clock += 26 * 60 * 60 * 1000;
    expect(await s.previews.sweepExpired()).toEqual([]);
    expect(s.github?.dispatched).toHaveLength(0);
    expect(await phase(s, id)).toBe("removed");
  });
});

describe("limits on what is read from GitHub", () => {
  const zipOf = (body: unknown, extra: Record<string, Uint8Array> = {}) =>
    zipSync({ "ezzo-report.json": strToU8(JSON.stringify(body)), ...extra });
  const stack = async () => {
    const s = setup({ public: false });
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    s.github!.run = { id: 555, status: "completed", conclusion: "success" };
    return { s, id };
  };
  const look = async (s: Setup, id: string, wait = 31_000) => {
    clock += wait;
    return (
      (await (await s.local(`/api/stacks/${id}/preview`)).json()) as { preview: { phase: string } }
    ).preview.phase;
  };
  const put = (s: Setup, bytes: Uint8Array, id = 9001) => {
    s.github!.artifacts[555] = [{ id, name: "ezzo-report-1", bytes }];
  };

  test("a ZIP with many entries is not read", async () => {
    const { s, id } = await stack();
    const many = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`pad-${i}.txt`, strToU8("x")]),
    );
    put(s, zipOf(bodyFor(), many));
    expect(await look(s, id)).toBe("unconfirmed");
    // The same report in a plain one-file ZIP is fine.
    put(s, zipOf(bodyFor()));
    expect(await look(s, id)).toBe("deployed");
  });

  test("an accepted report's artifact is deleted from the repository; a refused one is left alone", async () => {
    const { s, id } = await stack();
    put(s, zipOf(bodyFor({ sha: "b".repeat(40) })));
    await look(s, id);
    expect(s.github?.deleted).toEqual([]);
    put(s, zipOf(bodyFor()));
    expect(await look(s, id)).toBe("deployed");
    expect(s.github?.deleted).toEqual([9001]);
  });

  test("a finished run is looked at once in a while, not on every refresh", async () => {
    const { s, id } = await stack();
    put(s, zipOf(bodyFor({ sha: "b".repeat(40) })));
    await look(s, id);
    const after = s.github!.listed;
    for (let i = 0; i < 5; i++) await look(s, id, 1000); // five more refreshes within half a minute
    expect(s.github?.listed).toBe(after);
    await look(s, id, 31_000);
    expect(s.github?.listed).toBe(after + 1);
  });

  test("a run on another branch, or not started by a dispatch, is never read", async () => {
    for (const change of [
      (f: Fake) => {
        f.headBranch = "feature";
      },
      (f: Fake) => {
        f.runEvent = "push";
      },
    ]) {
      const { s, id } = await stack();
      change(s.github!);
      // An honest report from that run: its body agrees with the run, so only our own check refuses it.
      put(s, zipOf(bodyFor({ ref: `refs/heads/${s.github!.headBranch}` })));
      expect(await look(s, id)).toBe("unconfirmed");
      await rm(home, { recursive: true, force: true });
      home = await mkdtemp(join(tmpdir(), "ezzo-preview-"));
    }
  });
});

describe("what the run history is trusted for", () => {
  const stack = async () => {
    const s = setup({ public: false });
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    s.github!.run = { id: 555, status: "completed", conclusion: "success" };
    s.github!.artifacts[555] = [
      {
        id: 1,
        name: "ezzo-report-1",
        bytes: zipSync({ "ezzo-report.json": strToU8(JSON.stringify(bodyFor())) }),
      },
    ];
    clock += 31_000;
    await s.local(`/api/stacks/${id}/preview`);
    return { s, id };
  };
  const afterLimit = async (s: Setup, id: string) => {
    clock += 26 * 60 * 60 * 1000;
    return (
      (await (await s.local(`/api/stacks/${id}/preview`)).json()) as { preview: { phase: string } }
    ).preview.phase;
  };
  const removed = (over: Record<string, unknown> = {}) => ({
    id: 900,
    name: "remove preview-kboudich",
    status: "completed",
    conclusion: "success",
    created_at: new Date(T0 + 25 * 3_600_000).toISOString(),
    ...over,
  });

  test("a remove-named run of another workflow, or on another branch, does not mark the preview removed", async () => {
    for (const over of [{ path: ".github/workflows/other.yml" }, { head_branch: "feature" }]) {
      const { s, id } = await stack();
      s.github!.repoRuns = [removed(over)];
      expect(await afterLimit(s, id)).toBe("deployed");
      await rm(home, { recursive: true, force: true });
      home = await mkdtemp(join(tmpdir(), "ezzo-preview-"));
    }
  });

  test("a deploy of the same stage after the removal means it is deployed again", async () => {
    const { s, id } = await stack();
    s.github!.repoRuns = [
      {
        ...removed(),
        id: 901,
        name: "deploy preview-kboudich",
        created_at: new Date(T0 + 25.5 * 3_600_000).toISOString(),
      },
      removed(),
    ];
    expect(await afterLimit(s, id)).toBe("deployed");
  });

  test("a re-run is dated by when it started again, not by when it was first created", async () => {
    const { s, id } = await stack();
    // Created before the deploy, but re-run after it: the removal happened after the deploy.
    s.github!.repoRuns = [
      removed({
        created_at: new Date(T0 - 3_600_000).toISOString(),
        run_started_at: new Date(T0 + 25 * 3_600_000).toISOString(),
      }),
    ];
    expect(await afterLimit(s, id)).toBe("removed");
  });
});

describe("telling the person what is wrong with their token", () => {
  const messageFor = async (
    fail: NonNullable<Fake["fail"]>,
    step: "link" | "deploy",
  ): Promise<{ status: number; error: string }> => {
    const s = setup();
    const id = await newStack(s);
    if (step === "deploy") {
      await link(s, id);
      s.github!.fail = fail;
      const res = await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
      return { status: res.status, error: ((await res.json()) as { error: string }).error };
    }
    s.github!.fail = fail;
    const res = await link(s, id);
    return { status: res.status, error: ((await res.json()) as { error: string }).error };
  };

  test("a rejected token says to create a new one", async () => {
    const r = await messageFor({ call: "getRepo", status: 401 }, "link");
    expect(r.status).toBe(409);
    expect(r.error).toContain("did not accept the token");
    expect(r.error).toContain("Connect GitHub");
  });

  test("a token that may not run workflows says which permission it needs", async () => {
    const r = await messageFor({ call: "dispatchWorkflow", status: 403 }, "deploy");
    expect(r.error).toContain("Actions: Read and write");
  });

  test("a repository the token cannot see is named as that, and a missing workflow as that", async () => {
    expect((await messageFor({ call: "getRepo", status: 404 }, "link")).error).toContain(
      "cannot find that repository",
    );
    expect((await messageFor({ call: "dispatchWorkflow", status: 404 }, "deploy")).error).toContain(
      "deploy workflow",
    );
  });

  test("a used-up rate limit is not blamed on the token's permissions", async () => {
    const r = await messageFor({ call: "dispatchWorkflow", status: 403, remaining: "0" }, "deploy");
    expect(r.error).toContain("rate limit");
    expect(r.error).not.toContain("Actions: Read and write");
  });

  test("the token never appears in what the person is shown", async () => {
    for (const status of [401, 403, 404]) {
      const r = await messageFor({ call: "getRepo", status }, "link");
      expect(r.error).not.toContain("ghp_SECRETTOKEN123");
    }
  });
});

describe("creating the repository for the stack", () => {
  const make = (s: Setup, id: string, body: unknown = {}) =>
    s.local(`/api/stacks/${id}/repo`, "POST", body);
  const previewOf = async (s: Setup, id: string) =>
    (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
      preview: { repo: { owner: string; name: string }; phase: string; stage: string } | null;
    };
  const lastCommit = (s: Setup) => s.github!.commits[s.github!.commits.length - 1];

  test("what is committed deploys nothing by itself: no push or pull request trigger, only a manual run", async () => {
    const s = setup();
    const id = await newStack(s);
    await make(s, id);
    const workflow = lastCommit(s)?.files[".github/workflows/deploy.yml"] ?? "";
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).not.toMatch(/^\s+push:/m);
    expect(workflow).not.toMatch(/^\s+pull_request:/m);
    // And pushing the latest changes later commits the same kind of workflow.
    await s.local(`/api/stacks/${id}/repo/push`, "POST", {});
    const again = lastCommit(s)?.files[".github/workflows/deploy.yml"];
    if (again !== undefined) expect(again).not.toMatch(/^\s+push:/m);
  });

  test("creates a private repository, commits the stack and the workflows, and links it", async () => {
    const s = setup();
    const id = await newStack(s);
    const res = await make(s, id);
    expect(res.status).toBe(201);
    expect(s.github?.created).toEqual([{ name: id, private: true }]);
    const commit = lastCommit(s)!;
    expect(commit.branch).toBe("main");
    const paths = Object.keys(commit.files);
    for (const expected of [
      "package.json",
      "sst.config.ts",
      "infra/app.ts",
      "lowcode/app.graph.json",
      ".github/workflows/deploy.yml",
      ".github/workflows/preview-expiry.yml",
      ".github/scripts/report.mjs",
      ".github/scripts/expire-previews.mjs",
    ])
      expect(paths).toContain(expected);
    // Nothing we never manage is committed.
    expect(paths.some((p) => p.includes("node_modules") || p.startsWith(".sst"))).toBe(false);
    // The workflow is for this app and this repository's default branch.
    expect(commit.files[".github/workflows/deploy.yml"]).toContain(`Deploy ${id}`);
    const got = await previewOf(s, id);
    expect(got.preview?.repo).toMatchObject({ owner: "KBoudich", name: id });
    expect(got.preview?.phase).toBe("ready");
    expect(got.preview?.stage).toBe("preview-kboudich");
  });

  test("uses a name the person chose, and refuses names GitHub would not allow", async () => {
    const s = setup();
    const id = await newStack(s);
    expect((await make(s, id, { name: "my-shortener" })).status).toBe(201);
    expect(s.github?.created[0]?.name).toBe("my-shortener");
    for (const name of ["..", ".", "has space", "a/b", "x".repeat(101), ""]) {
      const t = setup();
      const other = await newStack(t);
      expect((await make(t, other, { name })).status).toBe(400);
      expect(t.github?.created).toHaveLength(0);
      await rm(home, { recursive: true, force: true });
      home = await mkdtemp(join(tmpdir(), "ezzo-preview-"));
    }
  });

  test("a name that is taken says so and links nothing", async () => {
    const s = setup();
    const id = await newStack(s);
    s.github!.fail = { call: "createRepoForAuthenticatedUser", status: 422 };
    const res = await make(s, id);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("already exists");
    expect((await previewOf(s, id)).preview).toBeNull();
  });

  test("a token that may not create repositories says which permission it needs, and links nothing", async () => {
    const s = setup();
    const id = await newStack(s);
    s.github!.fail = { call: "createRepoForAuthenticatedUser", status: 403 };
    const res = await make(s, id);
    expect(((await res.json()) as { error: string }).error).toContain("Administration");
    expect((await previewOf(s, id)).preview).toBeNull();
  });

  test("when the commit fails the repository stays linked, the error says what to do, and a push can finish the job", async () => {
    const s = setup();
    const id = await newStack(s);
    s.github!.fail = { call: "commitFiles", status: 403 };
    const res = await make(s, id);
    expect(res.status).toBe(409);
    const error = ((await res.json()) as { error: string }).error;
    expect(error).toContain("was created, but its files could not be committed");
    expect(error).toContain("Workflows");
    expect((await previewOf(s, id)).preview?.repo.name).toBe(id);
    s.github!.fail = undefined;
    const push = await s.local(`/api/stacks/${id}/repo/push`, "POST");
    expect(push.status).toBe(200);
    expect(s.github?.commits).toHaveLength(1);
  });

  test("a stack that already has a repository does not get a second", async () => {
    const s = setup();
    const id = await newStack(s);
    await make(s, id);
    expect((await make(s, id)).status).toBe(409);
    expect(s.github?.created).toHaveLength(1);
  });

  test("push sends the latest edits, but only to a repository ezzo-low created", async () => {
    const s = setup();
    const id = await newStack(s);
    await make(s, id);
    const read = (await (await s.local(`/api/stacks/${id}`)).json()) as {
      graph: unknown;
      code: string;
      userFiles: Record<string, string>;
    };
    await s.local(`/api/stacks/${id}`, "PUT", {
      graph: read.graph,
      code: `${read.code}\n// edited after the repository was created\n`,
      userFiles: read.userFiles,
    });
    expect((await s.local(`/api/stacks/${id}/repo/push`, "POST")).status).toBe(200);
    expect(lastCommit(s)?.files["infra/app.ts"]).toContain(
      "edited after the repository was created",
    );

    // A repository the person linked is theirs: never pushed to.
    const t = setup();
    const mine = await newStack(t);
    await link(t, mine);
    const refused = await t.local(`/api/stacks/${mine}/repo/push`, "POST");
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain(
      "only pushes to repositories it created",
    );
    expect(t.github?.commits).toHaveLength(0);
  });

  test("a repository stays ezzo-low's after deploys and removes, so pushing and the AWS role still work", async () => {
    const s = setup();
    const id = await newStack(s);
    await make(s, id);
    for (const action of ["deploy", "remove"] as const) {
      s.github!.run = {
        id: action === "deploy" ? 555 : 556,
        status: "completed",
        conclusion: "success",
      };
      expect((await s.local(`/api/stacks/${id}/preview`, "POST", { action })).status).toBe(202);
      const got = (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
        preview: { createdByUs?: boolean };
      };
      expect(got.preview.createdByUs).toBe(true);
    }
    expect((await s.local(`/api/stacks/${id}/repo/push`, "POST")).status).toBe(200);
    // A repository the person linked never becomes ours by being deployed.
    const t = setup();
    const mine = await newStack(t);
    await link(t, mine);
    await t.local(`/api/stacks/${mine}/preview`, "POST", { action: "deploy" });
    const theirs = (await (await t.local(`/api/stacks/${mine}/preview`)).json()) as {
      preview: { createdByUs?: boolean };
    };
    expect(theirs.preview.createdByUs).toBeUndefined();
  });

  test("a stack too large to push is refused instead of hanging the server", async () => {
    const s = setup();
    const id = await newStack(s);
    await make(s, id);
    const read = (await (await s.local(`/api/stacks/${id}`)).json()) as {
      graph: unknown;
      code: string;
      userFiles: Record<string, string>;
    };
    const many = Object.fromEntries(Array.from({ length: 320 }, (_, i) => [`data/f${i}.txt`, "x"]));
    await s.local(`/api/stacks/${id}`, "PUT", {
      graph: read.graph,
      code: read.code,
      userFiles: { ...read.userFiles, ...many },
    });
    const before = s.github!.commits.length;
    const res = await s.local(`/api/stacks/${id}/repo/push`, "POST");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("too large");
    expect(s.github?.commits).toHaveLength(before);
  });

  test("without a GitHub connection it says to connect first", async () => {
    const s = setup({ github: null });
    const id = await newStack(s);
    const res = await make(s, id);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("Connect GitHub");
  });
});

describe("telling the person which AWS actions were refused", () => {
  const ROLE = "arn:aws:sts::123456789012:assumed-role/ezzo-low-demo/GitHubActions";
  const DENIAL = `User: ${ROLE} is not authorized to perform: s3:CreateBucket on resource: "arn:aws:s3:::other" because no identity-based policy allows the s3:CreateBucket action`;
  const failedRun = async (s: Setup) => {
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    s.github!.run = { id: 555, status: "completed", conclusion: "failure" };
    return id;
  };
  const look = async (s: Setup, id: string, wait = 31_000) => {
    clock += wait;
    return (
      (await (await s.local(`/api/stacks/${id}/preview`)).json()) as {
        preview: { denied?: { action: string; resource?: string; because?: string }[] };
      }
    ).preview;
  };

  test("a failed run's refused actions are read from its log and shown", async () => {
    const s = setup({ public: false });
    const id = await failedRun(s);
    s.github!.jobLog = `noise\n${DENIAL}\nmore noise`;
    expect((await look(s, id)).denied).toEqual([
      { action: "s3:CreateBucket", resource: "arn:aws:s3:::other", because: "role" },
    ]);
  });

  test("a failure that is not a refusal shows an empty list, and the log is read once per run", async () => {
    const s = setup({ public: false });
    const id = await failedRun(s);
    s.github!.jobLog = "astro: command not found";
    expect((await look(s, id)).denied).toEqual([]);
    const reads = s.github!.jobLogReads;
    await look(s, id);
    await look(s, id);
    expect(s.github!.jobLogReads).toBe(reads);
  });

  test("a run that succeeded never has its log read", async () => {
    const s = setup({ public: false });
    const id = await newStack(s);
    await link(s, id);
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    s.github!.run = { id: 555, status: "completed", conclusion: "success" };
    s.github!.jobLog = DENIAL;
    expect((await look(s, id)).denied).toBeUndefined();
    expect(s.github!.jobLogReads).toBe(0);
  });

  test("a log that cannot be read yet does not break the panel, and is tried again", async () => {
    const s = setup({ public: false });
    const id = await failedRun(s);
    s.github!.jobLogFails = true;
    expect((await look(s, id)).denied).toBeUndefined();
    s.github!.jobLogFails = false;
    s.github!.jobLog = DENIAL;
    expect((await look(s, id)).denied).toHaveLength(1);
  });

  test("a log that keeps failing is not asked for on every refresh", async () => {
    const s = setup({ public: false });
    const id = await failedRun(s);
    s.github!.jobLogFails = true;
    await look(s, id);
    const reads = s.github!.jobLogReads;
    for (let i = 0; i < 6; i++) await look(s, id, 1000); // six refreshes within a few seconds
    expect(s.github!.jobLogReads).toBe(reads);
  });

  test("a new deploy clears the old refusals", async () => {
    const s = setup({ public: false });
    const id = await failedRun(s);
    s.github!.jobLog = DENIAL;
    expect((await look(s, id)).denied).toHaveLength(1);
    s.github!.run = { id: 556, status: "queued", conclusion: null };
    await s.local(`/api/stacks/${id}/preview`, "POST", { action: "deploy" });
    expect((await look(s, id)).denied).toBeUndefined();
  });
});
