import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { securityFindings } from "@ezzo-low/catalog";
import type { Graph } from "@ezzo-low/graph";
import { createServer, repositoryFiles } from "../src/app";
import type { Runner, Stream } from "../src/runner";
import { acceptFindings } from "./accept-findings";

type Call = { cmd: string[]; env: Record<string, string | undefined>; cwd?: string };
type Reply = { lines?: [string, Stream][]; code?: number; holdMs?: number };

const ACCOUNT = "123456789012";
const snapshot = await readFile(
  join(import.meta.dir, "../../state/test/fixtures/state-snapshot.json"),
  "utf8",
);

/** A runner that records every command and answers from a script instead of running anything. */
function fakeRunner(
  reply: (cmd: string[]) => Reply = () => ({}),
): Runner & { calls: Call[]; killed: string[] } {
  const calls: Call[] = [];
  const killed: string[] = [];
  return {
    calls,
    killed,
    start(cmd, options, onLine) {
      calls.push({ cmd, env: options.env ?? {}, cwd: options.cwd });
      const answer = reply(cmd);
      let release: () => void = () => {};
      const exited = new Promise<number>((resolve) => {
        const finish = () => resolve(answer.code ?? 0);
        release = finish;
        for (const [line, stream] of answer.lines ?? []) onLine(line, stream);
        if (answer.holdMs) setTimeout(finish, answer.holdMs);
        else finish();
      });
      return {
        exited,
        kill(signal) {
          killed.push(signal ?? "SIGINT");
          release();
        },
      };
    },
  };
}

const awsReply = (cmd: string[]): Reply => {
  if (cmd[0] === "aws" && cmd[1] === "configure")
    return {
      lines: [
        ["default", "stdout"],
        ["work", "stdout"],
      ],
    };
  if (cmd[0] === "aws" && cmd[1] === "sts") {
    return {
      lines: [
        [
          JSON.stringify({
            Account: ACCOUNT,
            Arn: `arn:aws:iam::${ACCOUNT}:user/dev`,
            UserId: "AIDAEXAMPLE",
          }),
          "stdout",
        ],
      ],
    };
  }
  if (cmd.includes("export"))
    return { lines: snapshot.split("\n").map((l) => [l, "stdout"] as [string, Stream]) };
  return { lines: [["working…", "stdout"]] };
};

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ezzo-server-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function setup(reply: (cmd: string[]) => Reply = awsReply) {
  const runner = fakeRunner(reply);
  const { app, runs } = createServer({ homeDir: home, port: 5190, webPort: 5199 }, runner);
  const call = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    app.request(`http://127.0.0.1:5190${path}`, {
      ...init,
      headers: {
        host: "127.0.0.1:5190",
        ...(init.method && init.method !== "GET"
          ? { "x-ezzo-low": "1", "content-type": "application/json" }
          : {}),
        ...init.headers,
      },
    });
  const json = (path: string, method: string, body?: unknown) =>
    call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  return { runner, runs, call, json };
}

/**
 * Creates a stack. The sample's routes have no authorizer, so by default every finding is accepted on purpose,
 * as a person would, and the tests about running and publishing are not about security. Pass `waive: false` to keep it.
 */
async function newStack(
  s: ReturnType<typeof setup>,
  template: "empty" | "sample" = "sample",
  waive = true,
) {
  const res = await s.json("/api/stacks", "POST", { name: "Orders", template });
  const id = ((await res.json()) as { stack: { id: string } }).stack.id;
  if (waive) await acceptFindings((path, method, body) => s.json(path, method, body), id);
  return id;
}
const confirmed = { profile: "work", confirmAccountId: ACCOUNT };
async function waitFor(check: () => Promise<boolean> | boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error("timed out waiting");
}

describe("who may talk to the server", () => {
  test("refuses a request whose Host header is not ours (DNS rebinding)", async () => {
    const { call } = setup();
    expect((await call("/api/health", { headers: { host: "evil.example:5190" } })).status).toBe(
      403,
    );
    expect((await call("/api/health", { headers: { host: "127.0.0.1:9999" } })).status).toBe(403);
  });

  test("refuses a request from a web page on another origin", async () => {
    const { call } = setup();
    expect(
      (await call("/api/stacks", { headers: { origin: "https://evil.example" } })).status,
    ).toBe(403);
    expect(
      (await call("/api/stacks", { headers: { origin: "http://localhost:3000" } })).status,
    ).toBe(403);
  });

  test("accepts the designer's own origins and our own", async () => {
    const { call } = setup();
    for (const origin of [
      "http://localhost:5199",
      "http://127.0.0.1:5199",
      "http://127.0.0.1:5190",
    ]) {
      expect((await call("/api/health", { headers: { origin } })).status).toBe(200);
    }
  });

  test("refuses anything that changes state without the X-Ezzo-Low header", async () => {
    const { call } = setup();
    const res = await call("/api/stacks", {
      method: "POST",
      headers: { "x-ezzo-low": "" },
      body: JSON.stringify({ name: "x" }),
    });
    expect(res.status).toBe(403);
  });

  test("answers a preflight without granting any cross-origin access", async () => {
    const { call } = setup();
    const res = await call("/api/stacks", {
      method: "OPTIONS",
      headers: { origin: "http://localhost:5199" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("stacks over HTTP", () => {
  test("creates, lists, reads, saves and deletes a stack", async () => {
    const s = setup();
    const id = await newStack(s);
    expect(
      ((await (await s.call("/api/stacks")).json()) as { stacks: unknown[] }).stacks,
    ).toHaveLength(1);
    const read = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: unknown;
      code: string;
      userFiles: Record<string, string>;
    };
    const save = await s.json(`/api/stacks/${id}`, "PUT", {
      graph: read.graph,
      code: read.code,
      userFiles: read.userFiles,
    });
    expect(save.status).toBe(200);
    expect((await s.json(`/api/stacks/${id}`, "DELETE")).status).toBe(200);
    expect((await s.call(`/api/stacks/${id}`)).status).toBe(404);
  });

  test("answers 400 for an unsafe path and 404 for an unknown stack, without leaking internals", async () => {
    const s = setup();
    const id = await newStack(s);
    const read = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: unknown;
      code: string;
    };
    const bad = await s.json(`/api/stacks/${id}`, "PUT", {
      graph: read.graph,
      code: read.code,
      userFiles: { "../x": "y" },
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("Unsafe file path");
    expect((await s.call("/api/stacks/does-not-exist-0000")).status).toBe(404);
    expect((await s.call("/api/stacks/..%2F..%2Fetc")).status).toBeGreaterThanOrEqual(400);
  });
});

describe("AWS profiles and identity", () => {
  test("lists profile names and reports the account behind one", async () => {
    const { call } = setup();
    expect(await (await call("/api/aws/profiles")).json()).toEqual({
      cliAvailable: true,
      profiles: ["default", "work"],
    });
    expect(await (await call("/api/aws/identity?profile=work")).json()).toEqual({
      account: ACCOUNT,
      arn: `arn:aws:iam::${ACCOUNT}:user/dev`,
      userId: "AIDAEXAMPLE",
    });
  });

  test("rejects a profile name that could be read as a command-line flag", async () => {
    const { call, runner } = setup();
    for (const name of ["--endpoint-url=http://evil", "-x", "a b", "", "a;rm -rf /"]) {
      expect((await call(`/api/aws/identity?profile=${encodeURIComponent(name)}`)).status).toBe(
        400,
      );
    }
    expect(runner.calls.filter((c) => c.cmd[1] === "sts")).toHaveLength(0);
  });

  test("passes on the CLI's own reason when the profile cannot be used", async () => {
    const { call } = setup((cmd) =>
      cmd[1] === "sts" ? { code: 255, lines: [["The SSO session has expired", "stderr"]] } : {},
    );
    const res = await call("/api/aws/identity?profile=work");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("The SSO session has expired");
  });

  test("says the AWS CLI is missing when it cannot be started", async () => {
    const { call } = setup(() => ({ code: -1 }));
    expect(await (await call("/api/aws/profiles")).json()).toEqual({
      cliAvailable: false,
      profiles: [],
    });
  });
});

describe("running a stack on dev", () => {
  test("refuses to deploy without a profile or without a confirmed account, and starts nothing", async () => {
    const s = setup();
    const id = await newStack(s);
    expect((await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy" })).status).toBe(400);
    expect(
      (await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", profile: "work" })).status,
    ).toBe(400);
    expect(s.runner.calls.filter((c) => c.cmd.includes("deploy"))).toHaveLength(0);
  });

  test("refuses when the confirmed account is not the one AWS reports for the profile, and starts nothing", async () => {
    const s = setup();
    const id = await newStack(s);
    const res = await s.json(`/api/stacks/${id}/runs`, "POST", {
      kind: "deploy",
      profile: "work",
      confirmAccountId: "999999999999",
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain(ACCOUNT);
    expect(
      s.runner.calls.filter((c) => c.cmd.includes("deploy") || c.cmd.includes("install")),
    ).toHaveLength(0);
  });

  test("deploys to the dev stage only, with the chosen profile and the stack's region", async () => {
    const s = setup();
    const id = await newStack(s);
    const res = await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    expect(res.status).toBe(202);
    await waitFor(() => s.runner.calls.some((c) => c.cmd.includes("deploy")));
    const deploy = s.runner.calls.find((c) => c.cmd.includes("deploy"));
    expect(deploy?.cmd.slice(-2)).toEqual(["--stage", "dev"]);
    expect(deploy?.cmd.join(" ")).not.toContain("prod");
    expect(deploy?.env.AWS_PROFILE).toBe("work");
    expect(deploy?.env.AWS_REGION).toBe("eu-west-1");
    expect(deploy?.cwd).toContain(join("stacks", id, "project"));
  });

  test("a client cannot choose the stage: an extra stage field is ignored", async () => {
    const s = setup();
    const id = await newStack(s);
    await s.json(`/api/stacks/${id}/runs`, "POST", {
      kind: "deploy",
      ...confirmed,
      stage: "production",
    });
    await waitFor(() => s.runner.calls.some((c) => c.cmd.includes("deploy")));
    expect(s.runner.calls.some((c) => c.cmd.includes("production"))).toBe(false);
  });

  test("installs dependencies and SST first when the stack has never been prepared", async () => {
    const s = setup();
    const id = await newStack(s);
    await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    await waitFor(() => s.runner.calls.some((c) => c.cmd.includes("deploy")));
    const order = s.runner.calls.map((c) =>
      c.cmd[0] === "bun"
        ? "bun install"
        : c.cmd.includes("install")
          ? "sst install"
          : c.cmd.includes("deploy")
            ? "deploy"
            : "",
    );
    expect(order.filter(Boolean).slice(0, 3)).toEqual(["bun install", "sst install", "deploy"]);
  });

  test("preparing needs no AWS profile and never asks AWS anything", async () => {
    const s = setup();
    const id = await newStack(s);
    const res = await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "prepare" });
    expect(res.status).toBe(202);
    await waitFor(async () => (await s.runs.list(id))[0]?.status === "succeeded");
    expect(s.runner.calls.some((c) => c.cmd[0] === "aws")).toBe(false);
  });

  test("allows only one run per stack at a time", async () => {
    const s = setup((cmd) =>
      cmd.includes("deploy") ? { holdMs: 300, lines: [["deploying", "stdout"]] } : awsReply(cmd),
    );
    const id = await newStack(s);
    expect(
      (await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed })).status,
    ).toBe(202);
    await waitFor(() => s.runner.calls.some((c) => c.cmd.includes("deploy")));
    expect(
      (await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "diff", ...confirmed })).status,
    ).toBe(409);
    expect((await s.json(`/api/stacks/${id}`, "DELETE")).status).toBe(409);
  });

  test("a failing step stops the run, marks it failed and keeps the log", async () => {
    const s = setup((cmd) =>
      cmd.includes("deploy")
        ? { code: 1, lines: [["Error: bucket exists", "stderr"]] }
        : awsReply(cmd),
    );
    const id = await newStack(s);
    const { run } = (await (
      await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed })
    ).json()) as { run: { id: string } };
    await waitFor(
      async () => ((await s.runs.get(run.id))?.summary.status ?? "running") !== "running",
    );
    const got = (await (await s.call(`/api/runs/${run.id}`)).json()) as {
      summary: { status: string; exitCode: number };
      lines: string[];
    };
    expect(got.summary.status).toBe("failed");
    expect(got.summary.exitCode).toBe(1);
    expect(got.lines.join("\n")).toContain("Error: bucket exists");
    // No state refresh after a failed deploy.
    expect(s.runner.calls.some((c) => c.cmd.includes("export"))).toBe(false);
  });

  test("cancelling interrupts the process and marks the run cancelled", async () => {
    const s = setup((cmd) => (cmd.includes("deploy") ? { holdMs: 5000 } : awsReply(cmd)));
    const id = await newStack(s);
    const { run } = (await (
      await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed })
    ).json()) as { run: { id: string } };
    await waitFor(() => s.runner.calls.some((c) => c.cmd.includes("deploy")));
    expect(
      (
        (await (await s.json(`/api/runs/${run.id}/cancel`, "POST")).json()) as {
          cancelled: boolean;
        }
      ).cancelled,
    ).toBe(true);
    await waitFor(async () => (await s.runs.get(run.id))?.summary.status === "cancelled");
    expect(s.runner.killed).toContain("SIGINT");
  });

  test("looks up runs only by well-formed ids", async () => {
    const { call } = setup();
    expect((await call("/api/runs/..%2F..%2Fetc")).status).toBe(404);
    expect((await call("/api/runs/nope")).status).toBe(404);
  });
});

describe("what is deployed on dev", () => {
  test("reads the real state back after a successful deploy and shows resources and drift", async () => {
    const s = setup();
    const id = await newStack(s);
    expect(
      ((await (await s.call(`/api/stacks/${id}/dev`)).json()) as { deployed: boolean }).deployed,
    ).toBe(false);
    await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    await waitFor(
      async () =>
        ((await (await s.call(`/api/stacks/${id}/dev`)).json()) as { deployed: boolean }).deployed,
    );
    const view = (await (await s.call(`/api/stacks/${id}/dev`)).json()) as {
      resources: { type: string }[];
      drift: { missingFromState: unknown[] };
    };
    expect(view.resources.map((r) => r.type)).toContain("sst:sst:Linkable");
    // The sample graph has components the fixture state does not, so drift reports them as missing.
    expect(view.drift.missingFromState.length).toBeGreaterThan(0);
  });

  test("says nothing is deployed when the stack was removed", async () => {
    const empty = JSON.stringify({ stack: "x", latest: { manifest: {}, resources: [] } });
    const s = setup((cmd) =>
      cmd.includes("export") ? { lines: [[empty, "stdout"]] } : awsReply(cmd),
    );
    const id = await newStack(s);
    await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "remove", ...confirmed });
    await waitFor(
      async () =>
        ((await (await s.call(`/api/stacks/${id}/dev`)).json()) as { note?: string }).note ===
        "Nothing is deployed to dev",
    );
    expect(
      ((await (await s.call(`/api/stacks/${id}/dev`)).json()) as { deployed: boolean }).deployed,
    ).toBe(false);
  });
});

describe("deleting a stack that may be deployed", () => {
  const deployedThenSettled = async (s: ReturnType<typeof setup>, id: string) => {
    await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    await waitFor(
      async () =>
        ((await (await s.call(`/api/stacks/${id}/dev`)).json()) as { deployed: boolean }).deployed,
    );
    await waitFor(async () => !s.runs.hasActiveRun(id));
  };

  test("refuses while resources are deployed, and only deletes when told to orphan them", async () => {
    const s = setup();
    const id = await newStack(s);
    await deployedThenSettled(s, id);
    const refused = await s.json(`/api/stacks/${id}`, "DELETE");
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("deployed");
    expect((await s.call(`/api/stacks/${id}`)).status).toBe(200);
    expect((await s.json(`/api/stacks/${id}?orphan=1`, "DELETE")).status).toBe(200);
    expect((await s.call(`/api/stacks/${id}`)).status).toBe(404);
  });

  test("refuses after a deploy whose state could not be read back", async () => {
    const s = setup((cmd) =>
      cmd.includes("export") ? { exitCode: 1, lines: [["boom", "stderr"]] } : awsReply(cmd),
    );
    const id = await newStack(s);
    await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    await waitFor(async () => (await s.runs.list(id)).length >= 2);
    await waitFor(async () => !s.runs.hasActiveRun(id));
    expect((await s.json(`/api/stacks/${id}`, "DELETE")).status).toBe(409);
  });

  test("allows deleting after the stack was removed from dev, and one that never deployed", async () => {
    const empty = JSON.stringify({ stack: "x", latest: { manifest: {}, resources: [] } });
    const s = setup((cmd) =>
      cmd.includes("export") ? { lines: [[empty, "stdout"]] } : awsReply(cmd),
    );
    const never = await newStack(s);
    expect((await s.json(`/api/stacks/${never}`, "DELETE")).status).toBe(200);
    const id = await newStack(s);
    await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    await waitFor(async () => !s.runs.hasActiveRun(id) && (await s.runs.list(id)).length >= 2);
    await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "remove", ...confirmed });
    await waitFor(async () => !s.runs.hasActiveRun(id) && (await s.runs.list(id)).length >= 4);
    expect((await s.json(`/api/stacks/${id}`, "DELETE")).status).toBe(200);
  });
});

describe("watching a run", () => {
  test("streams the backlog, new lines and the end of the run over server-sent events", async () => {
    const s = setup((cmd) =>
      cmd.includes("deploy")
        ? {
            holdMs: 150,
            lines: [
              ["first line", "stdout"],
              ["second line", "stdout"],
            ],
          }
        : awsReply(cmd),
    );
    const id = await newStack(s);
    const { run } = (await (
      await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed })
    ).json()) as { run: { id: string } };
    await waitFor(() => s.runner.calls.some((c) => c.cmd.includes("deploy")));
    const res = await s.call(`/api/runs/${run.id}/events`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain("event: backlog");
    expect(text).toContain("first line");
    expect(text).toContain("event: done");
    expect(text.indexOf("event: backlog")).toBeLessThan(text.indexOf("event: done"));
  });

  test("replays a finished run's saved log", async () => {
    const s = setup();
    const id = await newStack(s);
    const { run } = (await (
      await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "prepare" })
    ).json()) as { run: { id: string } };
    await waitFor(async () => (await s.runs.get(run.id))?.summary.status === "succeeded");
    await Bun.sleep(50);
    const text = await (await s.call(`/api/runs/${run.id}/events`)).text();
    expect(text).toContain("event: done");
    expect(text).toContain("working");
  });
});

describe("each starter sets its own clouds and state location", () => {
  const create = async (starter: string) => {
    const s = setup();
    const res = await s.json("/api/stacks", "POST", { name: "Demo", starter });
    expect(res.status).toBe(201);
    const id = ((await res.json()) as { stack: { id: string } }).stack.id;
    const read = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: { app: { home: string; clouds?: string[] }; nodes: { kind: string }[] };
      userFiles: Record<string, string>;
    };
    const config = await readFile(join(home, "stacks", id, "project", "sst.config.ts"), "utf8");
    return { s, id, read, config };
  };

  test("orders starts with AWS on and Cloudflare off", async () => {
    const { read, config } = await create("orders");
    expect(read.graph.app.home).toBe("aws");
    expect(read.graph.app.clouds).toEqual(["aws"]);
    expect(read.graph.nodes.every((n) => n.kind.startsWith("aws."))).toBe(true);
    expect(config).toContain('home: "aws"');
    expect(config).not.toContain("cloudflare");
  });

  test("links starts with Cloudflare on and AWS off, and needs no AWS provider", async () => {
    const { read, config } = await create("links");
    expect(read.graph.app.home).toBe("cloudflare");
    expect(read.graph.app.clouds).toEqual(["cloudflare"]);
    expect(read.graph.nodes.map((n) => n.kind).sort()).toEqual([
      "cloudflare.Kv",
      "cloudflare.StaticSite",
      "cloudflare.Worker",
    ]);
    expect(config).toContain('home: "cloudflare"');
    expect(config).not.toContain("aws:");
  });

  test("hybrid starts with both clouds on, orders plus Worker and Kv, and state in AWS", async () => {
    const { read, config } = await create("hybrid");
    expect(read.graph.app.home).toBe("aws");
    expect(read.graph.app.clouds).toEqual(["aws", "cloudflare"]);
    const kinds = read.graph.nodes.map((n) => n.kind);
    expect(kinds.some((k) => k.startsWith("aws."))).toBe(true);
    expect(kinds).toContain("cloudflare.Worker");
    expect(kinds).toContain("cloudflare.Kv");
    expect(config).toContain('home: "aws"');
    expect(config).not.toContain('home: "hybrid"');
    expect(config).toContain("aws: { region");
    expect(config).toContain("cloudflare: {}");
  });

  test("empty starts with both clouds enabled, no components, and only home's provider in sst.config.ts", async () => {
    const { read, config } = await create("empty");
    expect(read.graph.app.home).toBe("aws");
    expect(read.graph.app.clouds).toEqual(["aws", "cloudflare"]);
    expect(read.graph.nodes).toEqual([]);
    expect(config).toContain('home: "aws"');
    expect(config).toContain("aws: { region");
    expect(config).not.toContain("cloudflare");
  });

  test("an unknown starter or a cloud parameter at creation is refused", async () => {
    const s = setup();
    expect((await s.json("/api/stacks", "POST", { name: "X", starter: "azure" })).status).toBe(400);
    expect((await s.json("/api/stacks", "POST", { name: "X", home: "aws" })).status).toBe(400);
  });
});

describe("conversations with the assistant", () => {
  const msg = (id: string, role: "user" | "assistant", text: string) => ({
    id,
    role,
    parts: [{ type: "text", text }],
  });
  const chatId = "a1b2c3d4e5f60718";

  test("a conversation is saved, listed and read back after a restart", async () => {
    const s = setup();
    const id = await newStack(s);
    expect(await (await s.call(`/api/stacks/${id}/chats`)).json()).toEqual({ chats: [] });
    const saved = await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", {
      title: "Orders API",
      messages: [
        msg("m1", "user", "add a queue"),
        {
          id: "m2",
          role: "assistant",
          parts: [
            { type: "text", text: "Proposed change:" },
            { type: "data-list", data: { items: ["Add queue"] } },
          ],
        },
      ],
      turns: [{ request: "add a queue", summary: ["Add queue"] }],
      revision: 0,
    });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { revision: number }).revision).toBe(1);

    // A new server on the same home directory, as after a restart.
    const again = setup();
    const list = (await (await again.call(`/api/stacks/${id}/chats`)).json()) as {
      chats: { id: string; title: string; messages: number }[];
    };
    expect(list.chats).toMatchObject([{ id: chatId, title: "Orders API", messages: 2 }]);
    const chat = (await (await again.call(`/api/stacks/${id}/chats/${chatId}`)).json()) as {
      messages: unknown[];
      turns: unknown[];
      revision: number;
    };
    expect(chat.messages).toHaveLength(2);
    expect(chat.turns).toEqual([{ request: "add a queue", summary: ["Add queue"] }]);
    expect(chat.revision).toBe(1);
  });

  test("a save based on an old revision is refused, so two windows cannot overwrite each other", async () => {
    const s = setup();
    const id = await newStack(s);
    const body = { messages: [msg("m1", "user", "hi")], revision: 0 };
    expect((await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", body)).status).toBe(200);
    expect((await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", body)).status).toBe(409);
    expect(
      (await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", { ...body, revision: 1 })).status,
    ).toBe(200);
  });

  test("an imported design's report and session are kept with the conversation, and read back", async () => {
    const s = setup();
    const id = await newStack(s);
    const design = { summary: "Queue and worker", components: [] };
    const session = {
      reading: "r",
      name: "uber.png",
      history: [{ role: "user", text: "cheaper" }],
    };
    const saved = await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", {
      messages: [
        {
          id: "m1",
          role: "assistant",
          parts: [
            { type: "text", text: "Here it is" },
            { type: "data-import", data: { design } },
          ],
        },
      ],
      session,
      revision: 0,
    });
    expect(saved.status).toBe(200);
    const chat = (await (await s.call(`/api/stacks/${id}/chats/${chatId}`)).json()) as {
      messages: { parts: { type: string; data?: { design: unknown } }[] }[];
      session: unknown;
    };
    expect(chat.session).toEqual(session);
    expect(chat.messages[0]!.parts[1]!.data!.design).toEqual(design);
  });

  test("a picture in the conversation is kept, and only a small image data URL is accepted", async () => {
    const s = setup();
    const id = await newStack(s);
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const body = (dataUrl: string, revision: number) => ({
      messages: [
        {
          id: "m1",
          role: "user",
          parts: [
            { type: "data-image", data: { name: "uber.png", dataUrl } },
            { type: "text", text: "Import uber.png" },
          ],
        },
      ],
      revision,
    });
    expect((await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", body(png, 0))).status).toBe(
      200,
    );
    const chat = (await (await s.call(`/api/stacks/${id}/chats/${chatId}`)).json()) as {
      messages: { parts: { type: string; data?: { dataUrl: string } }[] }[];
    };
    expect(chat.messages[0]!.parts[0]!.data!.dataUrl).toBe(png);
    // Not an image, and too large: refused.
    expect(
      (await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", body("javascript:alert(1)", 1)))
        .status,
    ).toBe(400);
    const huge = `data:image/png;base64,${"A".repeat(700 * 1024)}`;
    expect((await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", body(huge, 1))).status).toBe(
      400,
    );
  });

  test("a design session is redacted like the messages, and refused when it is too large", async () => {
    const s = setup();
    const id = await newStack(s);
    const key = `sk-or-v1-${"b".repeat(40)}`;
    const ok = await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", {
      messages: [msg("m1", "user", "hi")],
      session: { reading: `use ${key}` },
      revision: 0,
    });
    expect(ok.status).toBe(200);
    const raw = await readFile(join(home, "stacks", id, "chats", `${chatId}.json`), "utf8");
    expect(raw).not.toContain(key);
    const big = await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", {
      messages: [msg("m1", "user", "hi")],
      session: { reading: "x".repeat(300 * 1024) },
      revision: 1,
    });
    expect(big.status).toBe(400);
  });

  test("keys pasted into the chat are not written to disk", async () => {
    const s = setup();
    const id = await newStack(s);
    const key = `sk-or-v1-${"a".repeat(40)}`;
    await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", {
      messages: [
        msg("m1", "user", `my key is ${key} and AKIAABCDEFGHIJKLMNOP`),
        msg("m2", "user", "aws_secret_access_key = wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY12"),
        msg(
          "m3",
          "user",
          "-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----",
        ),
      ],
      revision: 0,
    });
    const raw = await readFile(join(home, "stacks", id, "chats", `${chatId}.json`), "utf8");
    expect(raw).not.toContain(key);
    expect(raw).not.toContain("AKIAABCDEFGHIJKLMNOP");
    expect(raw).not.toContain("wJalrXUtnFEMI");
    expect(raw).toContain("aws_secret_access_key = [removed secret]");
    expect(raw).not.toContain("MIIEabc");
  });

  test("refuses bad ids, unknown stacks, and messages it cannot keep", async () => {
    const s = setup();
    const id = await newStack(s);
    const ok = { messages: [msg("m1", "user", "hi")], revision: 0 };
    expect((await s.json(`/api/stacks/${id}/chats/..%2Fmeta`, "PUT", ok)).status).toBe(400);
    expect((await s.json(`/api/stacks/nope-nope/chats/${chatId}`, "PUT", ok)).status).toBe(404);
    expect((await s.call(`/api/stacks/${id}/chats/${chatId}`)).status).toBe(404);
    for (const messages of [
      [{ id: "m1", role: "system", parts: [{ type: "text", text: "x" }] }],
      [{ id: "m1", role: "user", parts: [{ type: "tool-deploy", input: {} }] }],
      [{ id: "m1", role: "user", parts: [{ type: "text", text: "x".repeat(70 * 1024) }] }],
    ])
      expect(
        (await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", { messages, revision: 0 }))
          .status,
      ).toBe(400);
  });

  test("a damaged file is left alone and not loaded; delete removes a conversation", async () => {
    const s = setup();
    const id = await newStack(s);
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(join(home, "stacks", id, "chats"), { recursive: true });
    await writeFile(join(home, "stacks", id, "chats", "0000000000000000.json"), "{not json");
    expect(await (await s.call(`/api/stacks/${id}/chats`)).json()).toEqual({ chats: [] });
    await s.json(`/api/stacks/${id}/chats/${chatId}`, "PUT", {
      messages: [msg("m1", "user", "hi")],
      revision: 0,
    });
    expect((await s.json(`/api/stacks/${id}/chats/${chatId}`, "DELETE")).status).toBe(200);
    expect((await s.call(`/api/stacks/${id}/chats/${chatId}`)).status).toBe(404);
    expect(await readFile(join(home, "stacks", id, "chats", "0000000000000000.json"), "utf8")).toBe(
      "{not json",
    );
    // Saving over it keeps the damaged file aside instead of losing it.
    await s.json(`/api/stacks/${id}/chats/0000000000000000`, "PUT", {
      messages: [msg("m1", "user", "hi")],
      revision: 0,
    });
    const { readdir } = await import("node:fs/promises");
    const aside = (await readdir(join(home, "stacks", id, "chats"))).find((f) =>
      f.startsWith("0000000000000000.json.damaged-"),
    );
    expect(aside).toBeDefined();
    expect(await readFile(join(home, "stacks", id, "chats", String(aside)), "utf8")).toBe(
      "{not json",
    );
  });
});

describe("points to go back to", () => {
  test("a snapshot is saved before a change, listed newest first and read back whole", async () => {
    const s = setup();
    const id = await newStack(s);
    const stack = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: unknown;
      code: string;
      userFiles: Record<string, string>;
    };
    const take = (label: string, messageId?: string) =>
      s.json(`/api/stacks/${id}/snapshots`, "POST", {
        label,
        ...(messageId ? { messageId } : {}),
        graph: stack.graph,
        code: stack.code,
        userFiles: { ...stack.userFiles, "web/x.txt": label },
      });
    expect((await take("first", "m1")).status).toBe(201);
    expect((await take("second")).status).toBe(201);
    // A long request as the label is shortened, not refused.
    expect((await take("x".repeat(500))).status).toBe(201);
    const list = (
      (await (await s.call(`/api/stacks/${id}/snapshots`)).json()) as {
        snapshots: { id: string; label: string; messageId?: string }[];
      }
    ).snapshots;
    expect(list.map((x) => x.label.length)).toEqual([200, 6, 5]);
    expect(list[2]?.messageId).toBe("m1");
    const one = (await (await s.call(`/api/stacks/${id}/snapshots/${list[2]!.id}`)).json()) as {
      code: string;
      userFiles: Record<string, string>;
    };
    expect(one.code).toBe(stack.code);
    expect(one.userFiles["web/x.txt"]).toBe("first");
  });

  test("refuses a bad body, a bad id and an unknown snapshot", async () => {
    const s = setup();
    const id = await newStack(s);
    expect((await s.json(`/api/stacks/${id}/snapshots`, "POST", { label: "x" })).status).toBe(400);
    expect((await s.call(`/api/stacks/${id}/snapshots/..%2Fmeta`)).status).toBe(400);
    expect((await s.call(`/api/stacks/${id}/snapshots/1700000000000-deadbeef`)).status).toBe(404);
  });
});

describe("a site's own points to go back to", () => {
  const site = "packages/web/";
  const take = (s: ReturnType<typeof setup>, id: string, body: Record<string, unknown>) =>
    s.json(`/api/stacks/${id}/snapshots`, "POST", body);
  const list = async (s: ReturnType<typeof setup>, id: string, site?: string) =>
    (
      (await (
        await s.call(`/api/stacks/${id}/snapshots${site ? `?site=${site}` : ""}`)
      ).json()) as {
        snapshots: { label: string; site?: string }[];
      }
    ).snapshots;

  test("holds only the site's files, and each list shows only its own kind", async () => {
    const s = setup();
    const id = await newStack(s);
    const stack = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: unknown;
      code: string;
      userFiles: Record<string, string>;
    };
    expect(
      (await take(s, id, { label: "page", site, userFiles: { [`${site}src/App.tsx`]: "a" } }))
        .status,
    ).toBe(201);
    expect(
      (await take(s, id, { label: "stack", graph: stack.graph, code: stack.code, userFiles: {} }))
        .status,
    ).toBe(201);
    // The stack's undo never sees a page's snapshot, and a page never sees the stack's.
    expect((await list(s, id)).map((x) => x.label)).toEqual(["stack"]);
    expect((await list(s, id, site)).map((x) => [x.label, x.site])).toEqual([["page", site]]);
    expect(await list(s, id, "packages/other/")).toEqual([]);
  });

  test("refuses files outside the site's folder, and a folder that is not a plain one", async () => {
    const s = setup();
    const id = await newStack(s);
    const bad = async (body: Record<string, unknown>) =>
      (await take(s, id, { label: "x", ...body })).status;
    expect(await bad({ site, userFiles: { "infra/app.ts": "x" } })).toBe(400);
    expect(await bad({ site, userFiles: { "packages/webx/a.ts": "x" } })).toBe(400);
    expect(await bad({ site, userFiles: { [`${site}../../etc/x`]: "x" } })).toBe(400);
    expect(await bad({ site, userFiles: { [`${site}src//a.ts`]: "x" } })).toBe(400);
    expect(await bad({ site, userFiles: { [`${site}src\\a.ts`]: "x" } })).toBe(400);
    expect(await bad({ site, userFiles: { [`${site}src/a.ts`]: "ok" } })).toBe(201);
    expect(await bad({ site: "../web/", userFiles: {} })).toBe(400);
    expect(await bad({ site: "packages/web", userFiles: {} })).toBe(400);
    expect(await bad({ site: "/abs/", userFiles: {} })).toBe(400);
    expect(await bad({ site: "a/./b/", userFiles: {} })).toBe(400);
  });
});

describe("the preview's lockfile", () => {
  test("is worked out once per package.json with npm, resolution only, and then served from the cache", async () => {
    const { writeFileSync } = await import("node:fs");
    const commands: string[][] = [];
    const runner: Runner = {
      start(cmd, options, _onLine) {
        commands.push(cmd);
        writeFileSync(join(options.cwd!, "package-lock.json"), '{"lockfileVersion":3}');
        return { exited: Promise.resolve(0), kill() {} };
      },
    };
    const { app } = createServer({ homeDir: home, port: 5190, webPort: 5199 }, runner);
    const ask = (packageJson: unknown) =>
      app.request("http://127.0.0.1:5190/api/preview/lockfile", {
        method: "POST",
        headers: { host: "127.0.0.1:5190", "x-ezzo-low": "1", "content-type": "application/json" },
        body: JSON.stringify({ packageJson }),
      });
    const pkg = '{"dependencies":{"astro":"5.18.2"}}';
    const first = await ask(pkg);
    expect(first.status).toBe(200);
    expect(((await first.json()) as { lockfile: string }).lockfile).toBe('{"lockfileVersion":3}');
    expect((await ask(pkg)).status).toBe(200);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain("--package-lock-only");
    expect(commands[0]).toContain("--ignore-scripts");
    expect((await ask("not json")).status).toBe(400);
    expect((await ask(42)).status).toBe(400);
  });
});

describe("a stack that lives on Cloudflare", () => {
  test("starts from the links starter with its state on Cloudflare, and turning AWS off on an empty stack also needs no AWS", async () => {
    const s = setup();
    const made = await s.json("/api/stacks", "POST", { name: "Links", starter: "links" });
    expect(made.status).toBe(201);
    const id = ((await made.json()) as { stack: { id: string } }).stack.id;
    const stack = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: { app: { home: string; clouds?: string[] }; nodes: { kind: string }[] };
    };
    expect(stack.graph.app.home).toBe("cloudflare");
    expect(stack.graph.app.clouds).toEqual(["cloudflare"]);
    const config = await readFile(join(home, "stacks", id, "project", "sst.config.ts"), "utf8");
    expect(config).toContain('home: "cloudflare"');
    expect(config).not.toContain("aws:");

    const empty = await s.json("/api/stacks", "POST", { name: "Bare", starter: "empty" });
    const bareId = ((await empty.json()) as { stack: { id: string } }).stack.id;
    const bare = (await (await s.call(`/api/stacks/${bareId}`)).json()) as {
      graph: {
        app: { name: string; region: string; home: string; clouds?: string[] };
        nodes: [];
        edges: [];
      };
      code: string;
      userFiles: Record<string, string>;
    };
    const saved = await s.json(`/api/stacks/${bareId}`, "PUT", {
      graph: {
        ...bare.graph,
        app: { ...bare.graph.app, home: "cloudflare", clouds: ["cloudflare"] },
      },
      code: bare.code,
      userFiles: bare.userFiles,
    });
    expect(saved.status).toBe(200);
    const bareConfig = await readFile(
      join(home, "stacks", bareId, "project", "sst.config.ts"),
      "utf8",
    );
    expect(bareConfig).toContain('home: "cloudflare"');
    expect(bareConfig).not.toContain("aws:");
  });
});

describe("the files that go into the repository", () => {
  test("a Cloudflare stack gets a workflow that needs no AWS role", async () => {
    const { sampleCloudflare } = await import("@ezzo-low/graph/sample");
    const files = repositoryFiles(structuredClone(sampleCloudflare), "// infra\n", {}, "main");
    const workflow = files[".github/workflows/deploy.yml"]!;
    expect(workflow).toContain("CLOUDFLARE_API_TOKEN");
    expect(workflow).not.toContain("AWS_ROLE_ARN");
    expect(workflow).not.toContain("configure-aws-credentials");
  });

  test("a stack with a Vercel resource gets its token in the workflow and a pinned version in sst.config", async () => {
    const { sample } = await import("@ezzo-low/graph/sample");
    const { PROVIDER_REGISTRY } = await import("@ezzo-low/catalog");
    const { emitConfig } = await import("@ezzo-low/sync");
    const graph = structuredClone(sample);
    graph.nodes.push({
      id: "v1",
      kind: "pulumi:vercel.Project",
      name: "Site",
      props: { name: "site" },
      position: { x: 0, y: 0 },
      managed: true,
    });
    const files = repositoryFiles(graph, emitConfig(graph), {}, "main");
    const workflow = files[".github/workflows/deploy.yml"]!;
    // The token reaches the SST step; AWS still signs in with its role.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the GitHub Actions expression is the text being checked
    expect(workflow).toContain("VERCEL_API_TOKEN: ${{ secrets.VERCEL_API_TOKEN }}");
    expect(workflow).toContain("AWS_ROLE_ARN");
    expect(workflow).not.toContain("CLOUDFLARE");
    expect(files["sst.config.ts"]).toContain(`vercel: "${PROVIDER_REGISTRY.vercel.version}"`);
  });

  test("a diff of what a deploy would change comes before it only for a stack that links Pulumi resources or has provider credentials", async () => {
    const { sample } = await import("@ezzo-low/graph/sample");
    const plain = repositoryFiles(structuredClone(sample), "// infra\n", {}, "main")[
      ".github/workflows/deploy.yml"
    ]!;
    expect(plain).not.toContain("Preview changes");
    const linked = structuredClone(sample);
    linked.nodes.push({
      id: "p1",
      kind: "pulumi:aws.s3.BucketV2",
      name: "Files",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    });
    linked.edges.push({ id: "e-l", kind: "link", from: "n2", to: "p1", props: {} });
    const withLink = repositoryFiles(linked, "// infra\n", {}, "main")[
      ".github/workflows/deploy.yml"
    ]!;
    expect(withLink).toContain("Preview changes");
    expect(withLink).toContain("needs: [check, diff]");
    const vercel = structuredClone(sample);
    vercel.nodes.push({
      id: "v1",
      kind: "pulumi:vercel.Project",
      name: "Site",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    });
    const withProvider = repositoryFiles(vercel, "// infra\n", {}, "main")[
      ".github/workflows/deploy.yml"
    ]!;
    expect(withProvider).toContain("Preview changes");
    // With AWS involved the deploy job is not in an environment, so the role's trust still matches.
    expect(withProvider).not.toMatch(/\n {4}environment:/);
  });

  test("an AWS stack keeps the AWS workflow and has no Cloudflare token", async () => {
    const { sample } = await import("@ezzo-low/graph/sample");
    const workflow = repositoryFiles(structuredClone(sample), "// infra\n", {}, "main")[
      ".github/workflows/deploy.yml"
    ]!;
    expect(workflow).toContain("AWS_ROLE_ARN");
    expect(workflow).not.toContain("CLOUDFLARE");
  });
});

describe("zero trust: nothing unauthenticated is published", () => {
  type Blocked = { error: string; findings: { code: string; target: string; waived: boolean }[] };

  test("a deploy of the starter is refused with what to fix, and nothing is started", async () => {
    const s = setup();
    const id = await newStack(s, "sample", false);
    const res = await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    expect(res.status).toBe(422);
    const body = (await res.json()) as Blocked;
    expect(body.error).toContain("Not deployed");
    expect(body.findings.map((f) => f.code)).toContain("route-unauthenticated");
    expect(s.runner.calls).toHaveLength(0);
  });

  test("the preview, the repository and a push are refused the same way", async () => {
    const s = setup();
    const id = await newStack(s, "sample", false);
    for (const [path, body] of [
      [`/api/stacks/${id}/preview`, { action: "deploy" }],
      [`/api/stacks/${id}/repo`, {}],
      [`/api/stacks/${id}/repo/push`, {}],
    ] as const) {
      const res = await s.json(path, "POST", body);
      expect([path, res.status]).toEqual([path, 422]);
    }
  });

  test("removing is never refused, so a stack can always be taken down", async () => {
    const s = setup();
    const id = await newStack(s, "sample", false);
    expect(
      (await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "remove", ...confirmed })).status,
    ).toBe(202);
  });

  test("a waiver for one route leaves the other findings blocking", async () => {
    const s = setup();
    const id = await newStack(s, "sample", false);
    const saved = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: Graph;
      code: string;
      userFiles: Record<string, string>;
    };
    // The starter has one open route; add a second thing that is open.
    const graph: Graph = {
      ...saved.graph,
      nodes: [
        ...saved.graph.nodes,
        {
          id: "n-open",
          kind: "aws.Function",
          name: "Open",
          props: { handler: "x.handler", url: true },
          position: { x: 0, y: 0 },
          managed: true,
        },
      ],
    };
    const [first] = securityFindings(graph);
    await s.json(`/api/stacks/${id}`, "PUT", {
      ...saved,
      graph: {
        ...graph,
        security: {
          waivers: [
            {
              target: first!.target,
              code: first!.code,
              about: first!.about,
              category: "health-check",
              reason: "probe",
            },
          ],
        },
      },
    });
    const res = await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    const body = (await res.json()) as Blocked;
    expect(res.status).toBe(422);
    expect(body.findings.some((f) => f.target === first!.target)).toBe(false);
  });

  test("a file under infra/ blocks until it is accepted, and the acceptance survives the gate's own parse", async () => {
    const s = setup();
    const id = await newStack(s, "sample", false);
    await acceptFindings((path, method, body) => s.json(path, method, body), id);
    const saved = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: Graph;
      code: string;
      userFiles: Record<string, string>;
    };
    const userFiles = {
      ...saved.userFiles,
      "infra/extra.ts": 'new sst.aws.Function("Open", { handler: "h", url: true });\n',
    };
    await s.json(`/api/stacks/${id}`, "PUT", { ...saved, userFiles });
    const blocked = await s.json(`/api/stacks/${id}/runs`, "POST", {
      kind: "deploy",
      ...confirmed,
    });
    expect(blocked.status).toBe(422);
    expect(((await blocked.json()) as Blocked).findings.map((f) => f.target)).toContain(
      "file:infra/extra.ts",
    );
    await acceptFindings((path, method, body) => s.json(path, method, body), id);
    const after = await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    expect(after.status).toBe(202);
    // The file changes after it was accepted: blocked again.
    const again = (await (await s.call(`/api/stacks/${id}`)).json()) as typeof saved;
    await s.json(`/api/stacks/${id}`, "PUT", {
      ...again,
      userFiles: {
        ...again.userFiles,
        "infra/extra.ts": `${userFiles["infra/extra.ts"]}// edited\n`,
      },
    });
    expect(
      (await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed })).status,
    ).toBe(422);
  });

  test("a waiver with no reason is not accepted when saving", async () => {
    const s = setup();
    const id = await newStack(s, "sample", false);
    const saved = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: Graph;
      code: string;
      userFiles: Record<string, string>;
    };
    const res = await s.json(`/api/stacks/${id}`, "PUT", {
      ...saved,
      graph: {
        ...saved.graph,
        security: {
          waivers: [
            {
              target: "x",
              code: "route-unauthenticated",
              about: "x",
              category: "other",
              reason: " ",
            },
          ],
        },
      },
    });
    expect(res.status).toBe(400);
  });
});

describe("zero trust: the code that deploys is checked, not only the graph file", () => {
  test("code that exposes a function is refused even when the graph says nothing is open", async () => {
    const s = setup();
    const id = await newStack(s, "sample", false);
    const saved = (await (await s.call(`/api/stacks/${id}`)).json()) as {
      graph: Graph;
      code: string;
      userFiles: Record<string, string>;
    };
    const { emptyGraph } = await import("@ezzo-low/graph");
    const graph = { ...emptyGraph(id), app: saved.graph.app };
    const code = `${saved.code}\nnew sst.aws.Function("Open", { handler: "h.handler", url: true });\n`;
    expect((await s.json(`/api/stacks/${id}`, "PUT", { graph, code, userFiles: {} })).status).toBe(
      200,
    );
    const res = await s.json(`/api/stacks/${id}/runs`, "POST", { kind: "deploy", ...confirmed });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { findings: { code: string }[] };
    expect(body.findings.map((f) => f.code)).toContain("unverifiable-exposure");
  });

  test("a stack cannot be saved while a run is using its files", async () => {
    const s = setup((cmd) =>
      cmd.includes("deploy") ? { holdMs: 300, lines: [["deploying", "stdout"]] } : awsReply(cmd),
    );
    const id = await newStack(s);
    const saved = (await (await s.call(`/api/stacks/${id}`)).json()) as Record<string, unknown>;
    const started = await s.json(`/api/stacks/${id}/runs`, "POST", {
      kind: "deploy",
      ...confirmed,
    });
    expect(started.status).toBe(202);
    await waitFor(() => s.runner.calls.some((c) => c.cmd.includes("deploy")));
    expect((await s.json(`/api/stacks/${id}`, "PUT", saved)).status).toBe(409);
  });
});
