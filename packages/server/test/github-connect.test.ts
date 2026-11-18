import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubError } from "@ezzo-low/github";
import { createServer } from "../src/app";
import type { PreviewGitHub } from "../src/preview";

const GOOD = "github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz";
const REJECTED = "github_pat_11BBBBBBB0abcdefghijklmnopqrstuvwxyz";

/** A GitHub that accepts one token and refuses every other with 401, as the real one does. */
function githubFor(token: string): PreviewGitHub {
  return {
    async getAuthenticatedLogin() {
      if (token !== GOOD)
        throw new GitHubError("Bad credentials", {
          status: 401,
          requestId: null,
          rateLimitRemaining: null,
          rateLimitReset: null,
          retryAfter: null,
        });
      return "alice";
    },
  } as unknown as PreviewGitHub;
}

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ezzo-connect-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

function start(config: { githubToken?: string } = {}) {
  const server = createServer({ homeDir: home, port: 5190, webPort: 5199, ...config }, undefined, {
    githubFor,
  });
  const call = (
    path: string,
    method = "GET",
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    server.app.request(`http://127.0.0.1:5190${path}`, {
      method,
      headers: {
        host: "127.0.0.1:5190",
        ...(method !== "GET" ? { "x-ezzo-low": "1", "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { ...server, call };
}
const tokenFile = () => join(home, "github-token");
const status = async (s: ReturnType<typeof start>) =>
  (await (await s.call("/api/github")).json()) as {
    connected: boolean;
    source: string | null;
    login: string | null;
    problem?: string;
  };

describe("connecting GitHub from the designer", () => {
  test("starts disconnected", async () => {
    const s = start();
    expect(await status(s)).toEqual({ connected: false, source: null, login: null });
  });

  test("a good token connects, is saved privately, and is never sent back", async () => {
    const s = start();
    const put = await s.call("/api/github/token", "PUT", { token: GOOD });
    expect(put.status).toBe(200);
    const putBody = await put.text();
    expect(JSON.parse(putBody)).toEqual({ connected: true, source: "saved", login: "alice" });
    expect(await readFile(tokenFile(), "utf8")).toBe(`${GOOD}\n`);
    // Only this user can read the file.
    expect((await stat(tokenFile())).mode & 0o777).toBe(0o600);
    const getBody = await (await s.call("/api/github")).text();
    expect(JSON.parse(getBody)).toEqual({ connected: true, source: "saved", login: "alice" });
    // The preview panel sees the connection too.
    const stack = await (await s.call("/api/stacks", "POST", { name: "Demo" })).json();
    const id = (stack as { stack: { id: string } }).stack.id;
    const preview = await (await s.call(`/api/stacks/${id}/preview`)).json();
    expect((preview as { connected: boolean }).connected).toBe(true);
    // No response carries the token.
    for (const text of [putBody, getBody, JSON.stringify(preview)])
      expect(text).not.toContain(GOOD);
  });

  test("a pasted token with spaces or a newline around it still works", async () => {
    const s = start();
    expect((await s.call("/api/github/token", "PUT", { token: `  ${GOOD}\n` })).status).toBe(200);
  });

  test("something that is not a token is refused and nothing is saved", async () => {
    const s = start();
    for (const token of [
      "",
      "hello",
      "has spaces in it which is not a token at all",
      "x".repeat(400),
    ]) {
      expect((await s.call("/api/github/token", "PUT", { token })).status).toBe(400);
    }
    expect((await s.call("/api/github/token", "PUT", {})).status).toBe(400);
    await expect(stat(tokenFile())).rejects.toThrow();
    expect((await status(s)).connected).toBe(false);
  });

  test("a token GitHub rejects says so, is not saved, and leaves things disconnected", async () => {
    const s = start();
    const res = await s.call("/api/github/token", "PUT", { token: REJECTED });
    expect(res.status).toBe(409);
    const text = await res.text();
    expect(text).toContain("did not accept that token");
    expect(text).not.toContain(REJECTED);
    await expect(stat(tokenFile())).rejects.toThrow();
    expect((await status(s)).connected).toBe(false);
  });

  test("a saved token is still connected after the server restarts, and Disconnect forgets it", async () => {
    const first = start();
    await first.call("/api/github/token", "PUT", { token: GOOD });
    const second = start();
    expect(await status(second)).toEqual({ connected: true, source: "saved", login: "alice" });
    expect((await second.call("/api/github/token", "DELETE")).status).toBe(200);
    expect((await status(second)).connected).toBe(false);
    await expect(stat(tokenFile())).rejects.toThrow();
    expect((await status(start())).connected).toBe(false);
  });

  test("a saved token that GitHub no longer accepts is reported, not hidden", async () => {
    await writeFile(tokenFile(), `${REJECTED}\n`);
    const s = start();
    const got = await status(s);
    expect(got.connected).toBe(true);
    expect(got.problem).toContain("no longer accepts");
  });

  test("a looser file left by an older version is made private", async () => {
    await writeFile(tokenFile(), "old\n");
    await chmod(tokenFile(), 0o644);
    const s = start();
    await s.call("/api/github/token", "PUT", { token: GOOD });
    expect((await stat(tokenFile())).mode & 0o777).toBe(0o600);
  });

  test("a link left at the token path is replaced, never followed", async () => {
    const victim = join(home, "victim.txt");
    await writeFile(victim, "keep me\n");
    await symlink(victim, tokenFile());
    const s = start();
    expect((await s.call("/api/github/token", "PUT", { token: GOOD })).status).toBe(200);
    expect(await readFile(victim, "utf8")).toBe("keep me\n");
    expect((await stat(tokenFile())).isFile()).toBe(true);
    expect((await stat(tokenFile())).mode & 0o777).toBe(0o600);
    expect(await readFile(tokenFile(), "utf8")).toBe(`${GOOD}\n`);
  });

  test("no half-written or temporary token files are left behind", async () => {
    const s = start();
    await s.call("/api/github/token", "PUT", { token: GOOD });
    expect((await readdir(home)).filter((n) => n.includes("github-token"))).toEqual([
      "github-token",
    ]);
  });

  test("a token set when the server starts takes priority and cannot be replaced or removed from the designer", async () => {
    const s = start({ githubToken: GOOD });
    expect(await status(s)).toMatchObject({ connected: true, source: "env", login: "alice" });
    expect((await s.call("/api/github/token", "PUT", { token: GOOD })).status).toBe(409);
    expect((await s.call("/api/github/token", "DELETE")).status).toBe(409);
  });

  test("only the designer on this machine can set the token", async () => {
    const s = start();
    // No custom header: what a web page on another site could send.
    const noHeader = await s.app.request("http://127.0.0.1:5190/api/github/token", {
      method: "PUT",
      headers: { host: "127.0.0.1:5190", "content-type": "application/json" },
      body: JSON.stringify({ token: GOOD }),
    });
    expect(noHeader.status).toBe(403);
    // A request that arrives under another site's name (DNS rebinding).
    const rebound = await s.call(
      "/api/github/token",
      "PUT",
      { token: GOOD },
      { host: "evil.example" },
    );
    expect(rebound.status).toBe(403);
    // And a page on another origin.
    const crossSite = await s.call(
      "/api/github/token",
      "PUT",
      { token: GOOD },
      { origin: "https://evil.example" },
    );
    expect(crossSite.status).toBe(403);
    await expect(stat(tokenFile())).rejects.toThrow();
  });
});
