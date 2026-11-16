import type { components } from "@octokit/openapi-types";

type RepoShape = Pick<components["schemas"]["repository"], "id" | "name" | "full_name"> & {
  owner: Pick<components["schemas"]["simple-user"], "login" | "id">;
};
type RunShape = Pick<
  components["schemas"]["workflow-run"],
  "id" | "head_sha" | "run_number" | "event" | "status" | "conclusion" | "created_at" | "updated_at"
>;
type JobShape = Pick<
  components["schemas"]["job"],
  "id" | "run_id" | "name" | "status" | "conclusion" | "steps"
>;
type VariableShape = Pick<components["schemas"]["actions-variable"], "name" | "value">;

/** Starts a local GitHub-shaped server used by this package's tests; it never contacts GitHub. */
export function startFakeGitHub(options: { logUrl?: string; missingWorkflows?: boolean } = {}) {
  const repo: RepoShape = {
    id: 90,
    name: "demo",
    full_name: "alice/demo",
    owner: { login: "alice", id: 42 },
  };
  const run: RunShape = {
    id: 7,
    head_sha: "head-sha",
    run_number: 1,
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const calls: Array<{
    path: string;
    method: string;
    authorization: string | null;
    accept: string | null;
    apiVersion: string | null;
    userAgent: string | null;
    body: unknown;
  }> = [];
  let currentSha = "initial-sha";
  const files = new Map<string, string>();
  let pendingTree: Array<{ path: string; sha: string | null }> = [];
  let variableExists = false;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      let body: unknown = null;
      try {
        body = await request.json();
      } catch {
        /* GET and empty requests have no JSON body. */
      }
      calls.push({
        path: url.pathname + url.search,
        method: request.method,
        authorization: request.headers.get("Authorization"),
        accept: request.headers.get("Accept"),
        apiVersion: request.headers.get("X-GitHub-Api-Version"),
        userAgent: request.headers.get("User-Agent"),
        body,
      });
      const headers = {
        "Content-Type": "application/json",
        "x-github-request-id": "FAKE-1",
        "x-ratelimit-remaining": "4999",
        "x-ratelimit-reset": "1900000000",
        "retry-after": "60",
      };
      if (request.headers.get("Authorization") !== "Bearer test-token")
        return Response.json({ message: "Bad credentials test-token" }, { status: 401, headers });
      if (options.missingWorkflows && JSON.stringify(body).includes(".github/workflows/"))
        return Response.json(
          { message: "Resource not accessible by integration" },
          { status: 403, headers },
        );
      if (url.pathname === "/user/repos" || url.pathname === "/orgs/acme/repos")
        return Response.json(repo satisfies RepoShape, { status: 201, headers });
      if (url.pathname === "/repos/alice/demo" && request.method === "GET")
        return Response.json(repo satisfies RepoShape, { headers });
      if (url.pathname === "/repos/alice/demo" && request.method === "DELETE")
        return new Response(null, { status: 204, headers });
      if (url.pathname.endsWith("/git/ref/heads/main"))
        return Response.json({ object: { sha: currentSha } }, { headers });
      if (/\/git\/commits\/[^/]+$/.test(url.pathname) && request.method === "GET")
        return Response.json(
          {
            sha: currentSha,
            tree: { sha: "tree-sha" },
            parents: [],
          } satisfies Pick<components["schemas"]["git-commit"], "sha" | "parents"> & {
            tree: Pick<components["schemas"]["git-tree"], "sha">;
          },
          { headers },
        );
      if (
        url.pathname.endsWith("/git/trees/tree-sha?recursive=1") ||
        (url.pathname.endsWith("/git/trees/tree-sha") && url.search)
      )
        return Response.json(
          {
            tree: [...files].map(([path, content]) => ({
              path,
              sha: content,
              type: "blob",
              mode: "100644",
            })) satisfies Pick<components["schemas"]["git-tree"], "tree">["tree"],
          } satisfies Pick<components["schemas"]["git-tree"], "tree">,
          { headers },
        );
      if (url.pathname.endsWith("/git/blobs")) {
        const encoded = (body as { content: string }).content;
        const binary = atob(encoded);
        const content = new TextDecoder().decode(
          Uint8Array.from(binary, (character) => character.charCodeAt(0)),
        );
        const prefix = new TextEncoder().encode(
          `blob ${new TextEncoder().encode(content).length}\0${content}`,
        );
        const digest = await crypto.subtle.digest("SHA-1", Uint8Array.from(prefix).buffer);
        const sha = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
        return Response.json({ sha } satisfies Pick<components["schemas"]["short-blob"], "sha">, {
          status: 201,
          headers,
        });
      }
      if (
        options.missingWorkflows &&
        url.pathname.endsWith("/git/trees") &&
        JSON.stringify(body).includes(".github/workflows/")
      )
        return Response.json(
          { message: "Resource not accessible by integration" },
          { status: 403, headers },
        );
      if (url.pathname.endsWith("/git/trees") && request.method === "POST") {
        pendingTree = (body as { tree: Array<{ path: string; sha: string | null }> }).tree;
        return Response.json(
          { sha: "tree-next" } satisfies Pick<components["schemas"]["git-tree"], "sha">,
          { status: 201, headers },
        );
      }
      if (url.pathname.endsWith("/git/commits") && request.method === "POST") {
        currentSha = `commit-${calls.length}`;
        for (const entry of pendingTree)
          entry.sha === null ? files.delete(entry.path) : files.set(entry.path, entry.sha);
        return Response.json(
          { sha: currentSha } satisfies Pick<components["schemas"]["git-commit"], "sha">,
          { status: 201, headers },
        );
      }
      if (url.pathname.endsWith("/git/refs/heads/main"))
        return Response.json({ ref: "refs/heads/main" }, { headers });
      if (url.pathname.endsWith("/actions/variables") && request.method === "POST") {
        if (variableExists)
          return Response.json({ message: "Variable already exists" }, { status: 409, headers });
        variableExists = true;
        return Response.json(
          { name: "AWS_ROLE_ARN", value: "arn:example" } satisfies VariableShape,
          { status: 201, headers },
        );
      }
      if (url.pathname.endsWith("/actions/variables/AWS_ROLE_ARN") && request.method === "PATCH")
        return new Response(null, { status: 204, headers });
      if (url.pathname.includes("/dispatches")) return new Response(null, { status: 204, headers });
      if (url.pathname.includes("/actions/runs") && url.pathname.endsWith("/logs"))
        return new Response(null, {
          status: 302,
          headers: { Location: options.logUrl ?? "http://127.0.0.1:1/archive", ...headers },
        });
      if (url.pathname.includes("/actions/runs") && url.pathname.endsWith("/jobs"))
        return Response.json(
          {
            total_count: 1,
            jobs: [
              {
                id: 5,
                run_id: 7,
                name: "deploy",
                status: "completed",
                conclusion: "success",
                steps: [{ name: "Deploy", status: "completed", conclusion: "success", number: 1 }],
              },
            ] satisfies JobShape[],
          } satisfies { total_count: number; jobs: JobShape[] },
          {
            headers: new Headers({
              ...headers,
              ...(url.searchParams.get("page") === "2"
                ? {}
                : {
                    Link: `<${url.origin}/repos/alice/demo/actions/runs/7/jobs?page=2>; rel="next"`,
                  }),
            }),
          },
        );
      if (url.pathname.includes("/actions/runs") && url.pathname.endsWith("/cancel"))
        return new Response(null, { status: 202, headers });
      if (url.pathname.includes("/actions/runs") && url.pathname.endsWith("/rerun-failed-jobs"))
        return new Response(null, { status: 201, headers });
      if (url.pathname.endsWith("/actions/runs"))
        return Response.json(
          { total_count: 1, workflow_runs: [run satisfies RunShape] } satisfies {
            total_count: number;
            workflow_runs: RunShape[];
          },
          { headers },
        );
      if (/\/actions\/runs\/\d+$/.test(url.pathname))
        return Response.json(run satisfies RunShape, { headers });
      return Response.json(
        { message: `Unhandled fake endpoint ${url.pathname}` },
        { status: 404, headers },
      );
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    close: () => server.stop(),
    get files() {
      return files;
    },
  };
}
