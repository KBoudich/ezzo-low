import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createServer, type Deps } from "../src/app";
import type { PreviewGitHub } from "../src/preview";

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
};
function fakeGithub(): Fake {
  const base = () => ({
    head_sha: SHA,
    run_number: 1,
    event: "workflow_dispatch",
    created_at: new Date(T0).toISOString(),
    updated_at: new Date(T0).toISOString(),
  });
  const fake: Fake = {
    dispatched: [],
    run: { id: 555, status: "queued", conclusion: null },
    login: "KBoudich",
    findMode: "found",
    ids: { shortener: 74, "shortener-b": 75 },
    async getRepo(input) {
      return {
        owner: input.owner,
        repo: input.repo,
        id: fake.ids[input.repo] ?? 99,
        ownerId: 65,
        defaultBranch: "main",
      };
    },
    async getAuthenticatedLogin() {
      return fake.login;
    },
    async dispatchWorkflow(input) {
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
      return { ...base(), ...fake.run } as never;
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
  return ((await res.json()) as { stack: { id: string } }).stack.id;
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
    expect(((await res.json()) as { error: string }).error).toContain("EZZO_LOW_GITHUB_TOKEN");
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
