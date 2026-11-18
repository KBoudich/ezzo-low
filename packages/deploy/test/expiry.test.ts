import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deployFiles, EXPIRY_SCRIPT_FILE } from "../src";

const NOW = Date.parse("2026-11-18T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

type Run = {
  name: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  run_started_at?: string;
};
const run = (
  name: string,
  hoursAgo: number,
  status = "completed",
  conclusion: string | null = "success",
): Run => ({
  name,
  status,
  conclusion,
  created_at: ago(hoursAgo),
});

/** Runs the generated expiry script against a fake GitHub API and returns what it asked GitHub to do. */
async function expire(runs: Run[], options: { failDispatch?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ezzo-expiry-"));
  const files = deployFiles({
    appName: "orders-app",
    defaultBranch: "trunk",
    packageManager: "bun",
    awsRegion: "eu-west-1",
  });
  const script = join(dir, "expire.mjs");
  writeFileSync(script, files[EXPIRY_SCRIPT_FILE] ?? "");
  const dispatches: {
    path: string;
    auth: string | null;
    body: { ref: string; inputs: Record<string, string> };
  }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (
        req.method === "GET" &&
        url.pathname === "/repos/acme/orders-app/actions/workflows/deploy.yml/runs"
      ) {
        expect(url.searchParams.get("event")).toBe("workflow_dispatch");
        return Response.json({ workflow_runs: url.searchParams.get("page") === "1" ? runs : [] });
      }
      if (req.method === "POST" && url.pathname.endsWith("/dispatches")) {
        const body = (await req.json()) as { ref: string; inputs: Record<string, string> };
        dispatches.push({ path: url.pathname, auth: req.headers.get("authorization"), body });
        if (options.failDispatch && body.inputs.stage === options.failDispatch)
          return new Response("no", { status: 403 });
        return new Response(null, { status: 204 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  try {
    const result = await new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn("node", [script], {
        cwd: dir,
        env: {
          PATH: process.env.PATH ?? "",
          GITHUB_API_URL: `http://127.0.0.1:${server.port}`,
          GITHUB_REPOSITORY: "acme/orders-app",
          GH_TOKEN: "tok_secret",
          DEFAULT_BRANCH: "trunk",
          DEPLOY_WORKFLOW: "deploy.yml",
          EXPIRY_NOW_MS: String(NOW),
        },
      });
      let out = "";
      child.stdout.on("data", (c) => (out += String(c)));
      child.stderr.on("data", (c) => (out += String(c)));
      child.on("close", (code) => resolve({ code, out }));
    });
    return { ...result, dispatches };
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}

const removes = (r: Awaited<ReturnType<typeof expire>>) =>
  r.dispatches.map((d) => d.body.inputs.stage);

describe("expire-previews.mjs", () => {
  test("asks for a remove of a preview deployed more than 24 hours ago, with the repository's own token", async () => {
    const r = await expire([run("deploy preview-karim", 25)]);
    expect(r.code).toBe(0);
    expect(r.dispatches).toEqual([
      {
        path: "/repos/acme/orders-app/actions/workflows/deploy.yml/dispatches",
        auth: "Bearer tok_secret",
        body: { ref: "trunk", inputs: { action: "remove", stage: "preview-karim" } },
      },
    ]);
    expect(r.out).not.toContain("tok_secret");
  });

  test("leaves a preview alone until it is 24 hours old", async () => {
    expect(removes(await expire([run("deploy preview-karim", 23)]))).toEqual([]);
  });

  test("does nothing for a preview whose latest run is a successful remove, however old the deploy", async () => {
    const r = await expire([run("remove preview-karim", 2), run("deploy preview-karim", 40)]);
    expect(removes(r)).toEqual([]);
  });

  test("does not touch a stage that is running right now", async () => {
    const r = await expire([run("deploy preview-karim", 30, "in_progress", null)]);
    expect(removes(r)).toEqual([]);
  });

  test("a failed deploy still expires, because it can leave resources behind", async () => {
    expect(
      removes(await expire([run("deploy preview-karim", 30, "completed", "failure")])),
    ).toEqual(["preview-karim"]);
  });

  test("retries a failed remove after a pause, not at once, and gives up after five in a row", async () => {
    const deploy = run("deploy preview-karim", 40);
    expect(
      removes(await expire([run("remove preview-karim", 0.75, "completed", "failure"), deploy])),
    ).toEqual(["preview-karim"]);
    expect(
      removes(await expire([run("remove preview-karim", 0.2, "completed", "failure"), deploy])),
    ).toEqual([]);
    const five = [1, 2, 3, 4, 5].map((h) => run("remove preview-karim", h, "completed", "failure"));
    expect(removes(await expire([...five, deploy]))).toEqual([]);
    const four = five.slice(0, 4);
    expect(removes(await expire([...four, deploy]))).toEqual(["preview-karim"]);
  });

  test("a failed remove of a recent deploy is not retried until the deploy is 24 hours old", async () => {
    // Someone asked for a remove by hand three hours after deploying, and it failed. The limit has not passed.
    const r = await expire([
      run("remove preview-karim", 0.75, "completed", "failure"),
      run("deploy preview-karim", 3),
    ]);
    expect(removes(r)).toEqual([]);
  });

  test("a re-run restarts the clock: a deploy created long ago but started again recently is not removed", async () => {
    // GitHub keeps created_at on a re-run and changes run_started_at.
    const reRun = { ...run("deploy preview-karim", 30), run_started_at: ago(2) };
    expect(removes(await expire([reRun]))).toEqual([]);
    const oldRun = { ...run("deploy preview-karim", 30), run_started_at: ago(26) };
    expect(removes(await expire([oldRun]))).toEqual(["preview-karim"]);
  });

  test("never touches production, dev, pull-request or malformed stages", async () => {
    const r = await expire([
      run("deploy production", 100),
      run("deploy dev", 100),
      run("pull_request main", 100),
      run("deploy pr-12", 100),
      run("deploy preview-", 100),
      run("deploy preview-Bad", 100),
      run("deploy preview-x; rm -rf /", 100),
      run(`deploy preview-${"a".repeat(30)}`, 100),
      run("something else", 100),
    ]);
    expect(removes(r)).toEqual([]);
  });

  test("handles several previews independently, and one failed request does not stop the others", async () => {
    const r = await expire(
      [
        run("deploy preview-alice", 30),
        run("deploy preview-bob", 30),
        run("deploy preview-carol", 3),
      ],
      { failDispatch: "preview-alice" },
    );
    expect(removes(r).sort()).toEqual(["preview-alice", "preview-bob"]);
    expect(r.code).toBe(1); // the failure is visible in the run, not swallowed
  });
});
