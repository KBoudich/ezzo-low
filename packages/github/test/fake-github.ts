import type { components, paths } from "@octokit/openapi-types";

type HttpMethod = "get" | "post" | "patch" | "delete";
type MethodFor<Path extends keyof paths> = Extract<keyof paths[Path], HttpMethod>;
type FakeRoute = { method: HttpMethod; path: string };

function route<Path extends keyof paths, Method extends MethodFor<Path>>(
  method: Method,
  path: Path,
): FakeRoute {
  return { method, path };
}

// Every fake route is compiled against GitHub's OpenAPI paths and allowed methods.
const fakeRoutes = [
  route("post", "/user/repos"),
  route("post", "/orgs/{org}/repos"),
  route("get", "/repos/{owner}/{repo}"),
  route("delete", "/repos/{owner}/{repo}"),
  route("get", "/repos/{owner}/{repo}/git/ref/{ref}"),
  route("get", "/repos/{owner}/{repo}/git/commits/{commit_sha}"),
  route("post", "/repos/{owner}/{repo}/git/blobs"),
  route("get", "/repos/{owner}/{repo}/git/trees/{tree_sha}"),
  route("post", "/repos/{owner}/{repo}/git/trees"),
  route("post", "/repos/{owner}/{repo}/git/commits"),
  route("patch", "/repos/{owner}/{repo}/git/refs/{ref}"),
  route("post", "/repos/{owner}/{repo}/actions/variables"),
  route("patch", "/repos/{owner}/{repo}/actions/variables/{name}"),
  route("post", "/repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches"),
  route("get", "/repos/{owner}/{repo}/actions/runs"),
  route("get", "/repos/{owner}/{repo}/actions/runs/{run_id}"),
  route("get", "/repos/{owner}/{repo}/actions/runs/{run_id}/jobs"),
  route("get", "/repos/{owner}/{repo}/actions/jobs/{job_id}/logs"),
  route("get", "/repos/{owner}/{repo}/actions/runs/{run_id}/logs"),
  route("post", "/repos/{owner}/{repo}/actions/runs/{run_id}/cancel"),
  route("post", "/repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs"),
] as const;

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

function matches(
  method: string,
  pathname: string,
  wantedMethod: HttpMethod,
  wantedPath: string,
): boolean {
  const registered = fakeRoutes.some(
    (item) => item.method === wantedMethod && item.path === wantedPath,
  );
  if (!registered || method.toLowerCase() !== wantedMethod) return false;
  const expression = wantedPath.replace(/\{ref\}/g, "(.+)").replace(/\{[^}]+\}/g, "[^/]+");
  return new RegExp(`^${expression}$`).test(pathname);
}

function errorResponse(message: string, status: number, headers: Record<string, string>): Response {
  const body: components["schemas"]["basic-error"] = { message };
  return Response.json(body, { status, headers });
}

/** Starts a local GitHub-shaped server used by tests; it never contacts GitHub. */
export function startFakeGitHub(
  options: {
    logUrl?: string;
    missingWorkflows?: boolean;
    nextLink?: string;
    truncatedTree?: boolean;
  } = {},
) {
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
  const fileShas = new Map<string, string>();
  const blobs = new Map<string, string>();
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
        /* Empty request bodies are expected for GET and DELETE. */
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
        "x-github-api-version-selected": "2022-11-28",
      };
      if (request.headers.get("Authorization") !== "Bearer test-token")
        return errorResponse("Bad credentials test-token", 401, headers);
      // The real ref API is modeled as slash-separated ref components; encoded slashes are rejected here.
      if (url.pathname.toLowerCase().includes("%2f"))
        return errorResponse("Encoded slash in ref path", 404, headers);
      if (options.missingWorkflows && JSON.stringify(body).includes(".github/workflows/"))
        return errorResponse("Resource not accessible by integration", 403, headers);

      if (
        matches(request.method, url.pathname, "post", "/user/repos") ||
        matches(request.method, url.pathname, "post", "/orgs/{org}/repos")
      )
        return Response.json(repo satisfies RepoShape, { status: 201, headers });
      if (matches(request.method, url.pathname, "get", "/repos/{owner}/{repo}"))
        return Response.json(repo satisfies RepoShape, { headers });
      if (matches(request.method, url.pathname, "delete", "/repos/{owner}/{repo}"))
        return new Response(null, { status: 204, headers });
      if (matches(request.method, url.pathname, "get", "/repos/{owner}/{repo}/git/ref/{ref}"))
        return Response.json(
          {
            object: {
              sha: currentSha,
              type: "commit",
              url: "https://api.github.test/git/commits/initial-sha",
            },
          } satisfies Pick<components["schemas"]["git-ref"], "object">,
          { headers },
        );
      if (
        matches(
          request.method,
          url.pathname,
          "get",
          "/repos/{owner}/{repo}/git/commits/{commit_sha}",
        )
      )
        return Response.json(
          { sha: currentSha, tree: { sha: "tree-sha" } } satisfies Pick<
            components["schemas"]["git-commit"],
            "sha"
          > & { tree: Pick<components["schemas"]["git-tree"], "sha"> },
          { headers },
        );
      if (
        matches(request.method, url.pathname, "get", "/repos/{owner}/{repo}/git/trees/{tree_sha}")
      )
        return Response.json(
          {
            tree: [...fileShas].map(([path, sha]) => ({ path, sha, type: "blob", mode: "100644" })),
            truncated: options.truncatedTree ?? false,
          } satisfies Pick<components["schemas"]["git-tree"], "tree" | "truncated">,
          { headers },
        );
      if (matches(request.method, url.pathname, "post", "/repos/{owner}/{repo}/git/blobs")) {
        const content = atob((body as { content: string }).content);
        const binary = Uint8Array.from(content, (char) => char.charCodeAt(0));
        const decoded = new TextDecoder().decode(binary);
        const bytes = new TextEncoder().encode(decoded);
        const prefix = new TextEncoder().encode(`blob ${bytes.length}\0`);
        const all = new Uint8Array(prefix.length + bytes.length);
        all.set(prefix);
        all.set(bytes, prefix.length);
        const digest = await crypto.subtle.digest("SHA-1", all);
        const sha = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
        blobs.set(sha, decoded);
        return Response.json({ sha } satisfies Pick<components["schemas"]["short-blob"], "sha">, {
          status: 201,
          headers,
        });
      }
      if (matches(request.method, url.pathname, "post", "/repos/{owner}/{repo}/git/trees")) {
        pendingTree = (body as { tree: Array<{ path: string; sha: string | null }> }).tree;
        return Response.json(
          { sha: "tree-next" } satisfies Pick<components["schemas"]["git-tree"], "sha">,
          { status: 201, headers },
        );
      }
      if (matches(request.method, url.pathname, "post", "/repos/{owner}/{repo}/git/commits")) {
        currentSha = `commit-${calls.length}`;
        for (const entry of pendingTree) {
          if (entry.sha === null) fileShas.delete(entry.path);
          else if (entry.sha) fileShas.set(entry.path, entry.sha);
        }
        return Response.json(
          { sha: currentSha } satisfies Pick<components["schemas"]["git-commit"], "sha">,
          { status: 201, headers },
        );
      }
      if (matches(request.method, url.pathname, "patch", "/repos/{owner}/{repo}/git/refs/{ref}"))
        return Response.json({ ref: "refs/heads/main" }, { headers });
      if (
        matches(request.method, url.pathname, "post", "/repos/{owner}/{repo}/actions/variables")
      ) {
        if (variableExists) return errorResponse("Variable already exists", 409, headers);
        variableExists = true;
        return Response.json(
          { name: "AWS_ROLE_ARN", value: "arn:example" } satisfies VariableShape,
          { status: 201, headers },
        );
      }
      if (
        matches(
          request.method,
          url.pathname,
          "patch",
          "/repos/{owner}/{repo}/actions/variables/{name}",
        )
      )
        return new Response(null, { status: 204, headers });
      if (
        matches(
          request.method,
          url.pathname,
          "post",
          "/repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches",
        )
      )
        return new Response(null, { status: 204, headers });
      if (
        matches(
          request.method,
          url.pathname,
          "get",
          "/repos/{owner}/{repo}/actions/jobs/{job_id}/logs",
        )
      )
        return options.logUrl
          ? new Response(null, { status: 302, headers: { Location: options.logUrl, ...headers } })
          : new Response("job log text", {
              headers: { "Content-Type": "text/plain", "x-github-request-id": "FAKE-1" },
            });
      if (
        matches(
          request.method,
          url.pathname,
          "get",
          "/repos/{owner}/{repo}/actions/runs/{run_id}/logs",
        )
      )
        return new Response(Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0x00, 0x00), {
          headers: { ...headers, "Content-Type": "application/zip" },
        });
      if (
        matches(
          request.method,
          url.pathname,
          "get",
          "/repos/{owner}/{repo}/actions/runs/{run_id}/jobs",
        )
      ) {
        const secondPage = url.searchParams.get("page") === "2";
        const jobs: JobShape[] = [
          {
            id: secondPage ? 6 : 5,
            run_id: 7,
            name: secondPage ? "verify" : "deploy",
            status: "completed",
            conclusion: "success",
            steps: [
              {
                name: secondPage ? "Verify" : "Deploy",
                status: "completed",
                conclusion: "success",
                number: 1,
              },
            ],
          },
        ];
        const link = secondPage
          ? null
          : (options.nextLink ??
            `<${url.origin}/repos/alice/demo/actions/runs/7/jobs?page=2>; rel="next"`);
        return Response.json(
          { total_count: 2, jobs } satisfies { total_count: number; jobs: JobShape[] },
          {
            headers: new Headers({ ...headers, ...(link ? { Link: link } : {}) }),
          },
        );
      }
      if (
        matches(
          request.method,
          url.pathname,
          "post",
          "/repos/{owner}/{repo}/actions/runs/{run_id}/cancel",
        )
      )
        return new Response(null, { status: 202, headers });
      if (
        matches(
          request.method,
          url.pathname,
          "post",
          "/repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs",
        )
      )
        return new Response(null, { status: 201, headers });
      if (matches(request.method, url.pathname, "get", "/repos/{owner}/{repo}/actions/runs")) {
        const link = options.nextLink;
        return Response.json(
          { total_count: 1, workflow_runs: [run satisfies RunShape] } satisfies {
            total_count: number;
            workflow_runs: RunShape[];
          },
          {
            headers: new Headers({ ...headers, ...(link ? { Link: link } : {}) }),
          },
        );
      }
      if (
        matches(request.method, url.pathname, "get", "/repos/{owner}/{repo}/actions/runs/{run_id}")
      )
        return Response.json(run satisfies RunShape, { headers });
      return errorResponse(`Unhandled fake endpoint ${url.pathname}`, 404, headers);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    close: () => server.stop(),
    get files() {
      return new Map([...fileShas].map(([path, sha]) => [path, blobs.get(sha) ?? ""]));
    },
  };
}
