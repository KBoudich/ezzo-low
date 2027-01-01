import { PROVIDERS, type ProviderId } from "@ezzo-low/ai";
import { handleAiByokRequest } from "@ezzo-low/ai/byok";
import {
  blockingFindings,
  credentialsFor,
  idleCostWarnings,
  securityFindings,
} from "@ezzo-low/catalog";
import { deployFiles } from "@ezzo-low/deploy";
import { estimatePreview24h } from "@ezzo-low/finops";
import { createGitHubClient, GitHubError } from "@ezzo-low/github";
import type { Graph } from "@ezzo-low/graph";
import {
  createLocalLogReader,
  type LogLevel,
  readCloudflareWorkerLogs,
  readCloudWatchLogs,
  readLocalLogs,
} from "@ezzo-low/logs";
import { INFRA_FILE, isLinked, parse, projectFiles, providersOf } from "@ezzo-low/sync";
import type { JwksSource } from "@ezzo-low/trust";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { AwsError, identityFor, listProfiles, PROFILE } from "./aws";
import { createAwsRoleService } from "./aws-role";
import { ChatBody, createChatStore } from "./chats";
import { type Config, DEV_STAGE } from "./config";
import {
  loadDevState,
  NOT_DEPLOYED_NOTE,
  PREVIEW_STATE_FILE,
  saveDevState,
  stateFromExport,
  viewOf,
} from "./devstate";
import { deleteToken, loadSavedToken, saveToken, TOKEN_SHAPE } from "./github-token";
import { guard } from "./guard";
import { createLockService } from "./locks";
import { createPreviewService, loadPreview, type PreviewGitHub, previewView } from "./preview";
import { AWS_REGION, createPricingService } from "./pricing";
import { bunRunner, exec, type Runner } from "./runner";
import { createRunManager, RUN_ID, type RunKind } from "./runs";
import { SECURITY_LOCK_FILE, securityLock, securityScript } from "./security-ci";
import { createSnapshotStore, SnapshotBody } from "./snapshots";
import { createStackStore, SecurityBlockedError, STARTERS, StackError } from "./stacks";

/** Kinds that use the developer's AWS credentials. They need a profile and a confirmed account. */
const NEEDS_AWS = new Set<RunKind>(["diff", "deploy", "remove", "state"]);
const KINDS = ["prepare", "diff", "deploy", "remove", "state"] as const;

/**
 * Everything that goes into the person's repository: the stack's project plus the deploy workflows. The workflows
 * depend on which clouds the stack uses, so an app that is only on Cloudflare asks for no AWS role.
 */
export function repositoryFiles(
  graph: Graph,
  code: string,
  userFiles: Record<string, string>,
  defaultBranch: string,
): Record<string, string> {
  const project = projectFiles(graph, { ...userFiles, [INFRA_FILE]: code });
  return {
    ...project,
    // What the designer checked, by hash: CI refuses to deploy files that changed since (see security-ci.ts).
    [SECURITY_LOCK_FILE]: securityLock(project),
    ...deployFiles({
      securityScript: securityScript(),
      appName: graph.app.name,
      defaultBranch,
      packageManager: "bun",
      providers: providersOf(graph),
      // Each provider's secrets, from the registry; AWS signs in with a role instead.
      credentials: credentialsFor(providersOf(graph)),
      // What a deploy would change is shown before it starts when the stack links Pulumi resources (their permissions
      // are written by hand) or deploys to a provider with credentials: the places a mistake costs the most.
      diffGate:
        graph.nodes.some((n) => isLinked(graph, n)) ||
        credentialsFor(providersOf(graph)).length > 0,
      awsRegion: graph.app.region,
    }),
  };
}

const CreateBody = z
  .object({
    name: z.string(),
    starter: z.enum(STARTERS).optional(),
    template: z.enum(["empty", "sample"]).optional(),
  })
  .strict();
// `graph` is validated for real by the store.
const SaveBody = z.object({
  graph: z.custom<unknown>((value) => value !== undefined),
  code: z.string(),
  userFiles: z.record(z.string(), z.string()),
});
const RunBody = z.object({
  kind: z.enum(KINDS),
  profile: z.string().optional(),
  /** The 12-digit account the person confirmed. It must match what AWS says the profile is. */
  confirmAccountId: z.string().optional(),
});

const RepoBody = z.object({
  owner: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  name: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  defaultBranch: z
    .string()
    .regex(/^[A-Za-z0-9._/-]{1,100}$/)
    .optional(),
});
const AwsRoleBody = z.object({ profile: z.string(), confirmAccountId: z.string() });
const PreviewBody = z.object({ action: z.enum(["deploy", "remove"]) });
const CreateRepoBody = z.object({
  name: z
    .string()
    .regex(/^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/)
    .optional(),
});

/** Things a test can replace: the GitHub client, GitHub's signing keys and the clock. */
export type Deps = {
  github?: PreviewGitHub;
  /** Builds a GitHub client from a token. A test replaces it so no real request is made. */
  githubFor?: (token: string) => PreviewGitHub;
  jwks?: JwksSource;
  now?: () => number;
  pricingFetch?: typeof fetch;
};
const TokenBody = z.object({ token: z.string().trim() });

export function createServer(config: Config, runner: Runner = bunRunner, deps: Deps = {}) {
  const store = createStackStore(config.homeDir);
  const chats = createChatStore(config.homeDir);
  const snapshots = createSnapshotStore(config.homeDir);
  const locks = createLockService({ homeDir: config.homeDir, runner });
  const pricing = createPricingService({
    homeDir: config.homeDir,
    ...(deps.pricingFetch ? { fetch: deps.pricingFetch } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
  const app = new Hono();

  const runs = createRunManager({
    runner,
    store,
    homeDir: config.homeDir,
    // After a deploy or remove, read the real state back so the panel shows what is actually there.
    onFinished: async ({ summary, stdout }) => {
      if (summary.kind === "state" && summary.status === "succeeded") {
        await saveDevState(config.homeDir, summary.stackId, stateFromExport(stdout));
      } else if (
        (summary.kind === "deploy" || summary.kind === "remove") &&
        summary.status === "succeeded"
      ) {
        const { graph } = await store.read(summary.stackId);
        await runs.start({
          stackId: summary.stackId,
          kind: "state",
          profile: summary.profile,
          region: graph.app.region,
        });
      }
    },
  });

  /** Whether dev resources may exist: judged from the saved state and the run history, newest first. */
  async function mayBeDeployed(id: string): Promise<boolean> {
    await store.read(id); // 404 for an unknown stack
    for (const run of await runs.list(id, 50)) {
      if (run.kind === "deploy") return true; // even a failed deploy can leave resources behind
      if (run.kind === "remove" && run.status === "succeeded") return false;
      if (run.kind === "state" && run.status === "succeeded") {
        const saved = await loadDevState(config.homeDir, id);
        // Only a state that was read and is empty, or confirmed removed, proves nothing is there.
        if (saved?.state) return saved.state.resources.length > 0;
        return saved?.note !== NOT_DEPLOYED_NOTE;
      }
    }
    return false;
  }

  // The GitHub connection. It can change while the server runs: the token is pasted into the designer.
  const githubFor =
    deps.githubFor ??
    ((token: string): PreviewGitHub => createGitHubClient({ token, userAgent: "ezzo-low" }));
  const savedToken = loadSavedToken(config.homeDir);
  const connection: {
    client: PreviewGitHub | undefined;
    source: "env" | "saved" | "test" | undefined;
    login: string | undefined;
  } = deps.github
    ? { client: deps.github, source: "test", login: undefined }
    : config.githubToken
      ? { client: githubFor(config.githubToken), source: "env", login: undefined }
      : savedToken
        ? { client: githubFor(savedToken), source: "saved", login: undefined }
        : { client: undefined, source: undefined, login: undefined };
  const github = () => connection.client;
  const previews = createPreviewService({
    homeDir: config.homeDir,
    github,
    ...(config.publicUrl ? { reportOrigin: new URL(config.publicUrl).origin } : {}),
    ...(deps.jwks ? { jwks: deps.jwks } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    stackIds: async () => (await store.list()).map((stack) => stack.id),
    // The stack's project plus the deploy workflows, exactly as they should sit in the repository.
    filesFor: async (stackId, defaultBranch) => {
      const { graph, code, userFiles } = await store.read(stackId);
      return repositoryFiles(graph, code, userFiles, defaultBranch);
    },
  });

  const awsRole = createAwsRoleService({
    homeDir: config.homeDir,
    runner,
    github,
    previews,
    stack: async (stackId) => ({ region: (await store.read(stackId)).graph.app.region }),
  });

  // The deploy report comes from GitHub's runners, not from the designer, so it sits outside the
  // loopback guard below. Its protection is the OIDC token it must carry. It exists only when the
  // server has a public address.
  if (config.publicUrl) {
    app.post(
      "/api/preview/report",
      bodyLimit({
        maxSize: 1024 * 1024,
        onError: (c) => c.json({ error: "Request too large" }, 413),
      }),
      async (c) => {
        const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
        if (!token) return c.json({ error: "Missing token" }, 401);
        const outcome = await previews.acceptReport(token, await c.req.json().catch(() => null));
        return c.json({ ok: outcome.accepted });
      },
    );
  }

  /**
   * Zero trust: nothing that publishes the stack (a deploy, a repository, a push) goes ahead while something in it
   * answers the internet without proof of who is asking. Removing a stack is never refused. This reads the saved
   * graph, so a client cannot skip it; only a person's waiver in that graph lets a finding through.
   */
  const requireSecure = async (id: string) => {
    const { graph, code, userFiles } = await store.read(id);
    // `sst deploy` runs infra/app.ts, not the graph file. The two agree when the designer wrote them, but a file edited
    // on disk or a save that sent both can disagree, so what the code says is checked too.
    const fromCode = parse(code, graph).graph;
    const seen = new Set<string>();
    const blocking = blockingFindings([
      ...securityFindings(graph, userFiles),
      ...securityFindings(fromCode, userFiles),
    ]).filter(
      (f) => !seen.has(`${f.target}\u0000${f.code}`) && seen.add(`${f.target}\u0000${f.code}`),
    );
    if (blocking.length > 0) throw new SecurityBlockedError(blocking);
  };

  app.use("*", guard(config));
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 5 * 1024 * 1024,
      onError: (c) => c.json({ error: "Request too large" }, 413),
    }),
  );

  app.onError((error, c) => {
    if (error instanceof SecurityBlockedError)
      return c.json({ error: error.message, findings: error.findings }, 422);
    if (error instanceof StackError) return c.json({ error: error.message }, error.status);
    if (error instanceof AwsError) return c.json({ error: error.message }, 400);
    // Anything else is our bug. Say so without leaking paths or internals.
    console.error(error);
    return c.json({ error: "Internal error" }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true, stage: DEV_STAGE, homeDir: config.homeDir }));

  // ---- FinOps pricing (live AWS Price List Bulk API cache + Cloudflare manifest)
  app.get("/api/pricing/:region", async (c) => {
    const region = c.req.param("region");
    if (!AWS_REGION.test(region)) {
      return c.json({ error: `Invalid AWS region "${region}"` }, 400);
    }
    const refresh = c.req.query("refresh") === "1";
    const bundle = await pricing.forRegion(region, { refresh });
    return c.json(bundle);
  });

  // ---- stacks
  app.get("/api/stacks", async (c) => c.json({ stacks: await store.list() }));
  app.post("/api/stacks", async (c) => {
    const body = CreateBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new StackError("Send a name");
    const starter = body.data.starter ?? (body.data.template === "sample" ? "orders" : "empty");
    return c.json({ stack: await store.create(body.data.name, starter) }, 201);
  });
  app.get("/api/stacks/:id", async (c) => c.json(await store.read(c.req.param("id"))));
  app.put("/api/stacks/:id", async (c) => {
    const body = SaveBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new StackError("Send graph, code and userFiles");
    // A run reads the project files after the check, so they must not change under it.
    if (runs.hasActiveRun(c.req.param("id")))
      throw new StackError("A run is still in progress for this stack", 409);
    return c.json({ meta: await store.write(c.req.param("id"), body.data) });
  });
  app.delete("/api/stacks/:id", async (c) => {
    const id = c.req.param("id");
    if (runs.hasActiveRun(id))
      throw new StackError("A run is still in progress for this stack", 409);
    // Deleting the folder strands whatever is deployed: SST's record stays in AWS but nothing here can
    // remove it any more. Refuse unless the caller says they know (e.g. they removed it with the CLI).
    await store.read(id); // validates the id and answers 404 before anything else touches the disk
    const preview = await loadPreview(config.homeDir, id);
    const previewLeft = preview
      ? previewView(preview).phase !== "removed" && preview.dispatched
      : false;
    // The deploy role is shared by every stack of the account, so deleting one stack leaves it alone.
    const deployedLeft = previewLeft || (await mayBeDeployed(id));
    if (c.req.query("orphan") !== "1" && deployedLeft) {
      return c.json(
        {
          error:
            "This stack may still be deployed (dev stage or cloud preview). Remove it first, or delete anyway and the AWS resources stay.",
          code: "deployed",
        },
        409,
      );
    }
    await store.remove(id);
    return c.json({ ok: true });
  });

  // ---- GitHub connection
  app.get("/api/github", async (c) => {
    let problem: string | undefined;
    if (connection.client && !connection.login) {
      try {
        connection.login = await connection.client.getAuthenticatedLogin();
      } catch (error) {
        problem =
          error instanceof GitHubError && error.status === 401
            ? "GitHub no longer accepts this token. It may have expired or been revoked."
            : "Could not check the token with GitHub just now.";
      }
    }
    return c.json({
      connected: connection.client !== undefined,
      source: connection.source ?? null,
      login: connection.login ?? null,
      ...(problem ? { problem } : {}),
    });
  });
  app.put("/api/github/token", async (c) => {
    if (connection.source === "env" || connection.source === "test")
      throw new StackError(
        "A token is already set when the server starts (EZZO_LOW_GITHUB_TOKEN), and it takes priority. Remove that setting to connect from here.",
        409,
      );
    const body = TokenBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success || !TOKEN_SHAPE.test(body.data.token))
      throw new StackError(
        "That does not look like a GitHub token. Copy all of it, including the part that starts with github_pat_.",
      );
    const client = githubFor(body.data.token);
    let login: string;
    try {
      login = await client.getAuthenticatedLogin();
    } catch (error) {
      if (error instanceof GitHubError && error.status === 401)
        throw new StackError(
          "GitHub did not accept that token. Check that you copied all of it, and that it has not expired.",
          409,
        );
      throw new StackError("Could not reach GitHub to check the token. Try again.", 409);
    }
    await saveToken(config.homeDir, body.data.token);
    connection.client = client;
    connection.source = "saved";
    connection.login = login;
    return c.json({ connected: true, source: "saved", login });
  });
  app.delete("/api/github/token", async (c) => {
    if (connection.source === "env" || connection.source === "test")
      throw new StackError(
        "This token comes from EZZO_LOW_GITHUB_TOKEN. Remove that setting and restart the server to disconnect.",
        409,
      );
    await deleteToken(config.homeDir);
    connection.client = undefined;
    connection.source = undefined;
    connection.login = undefined;
    return c.json({ connected: false });
  });

  // ---- cloud preview
  app.get("/api/stacks/:id/preview", async (c) => {
    const id = c.req.param("id");
    const { graph } = await store.read(id);
    const preview = await previews.refresh(id).catch(() => previews.get(id));
    const previewCost = estimatePreview24h(graph);
    return c.json({
      connected: github() !== undefined,
      preview: preview ?? null,
      view: preview
        ? viewOf(await loadDevState(config.homeDir, id, PREVIEW_STATE_FILE), graph)
        : null,
      warnings: idleCostWarnings(graph.nodes),
      previewCost,
    });
  });
  // ---- conversations with the assistant
  app.get("/api/stacks/:id/chats", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    return c.json({ chats: await chats.list(id) });
  });
  app.get("/api/stacks/:id/chats/:chatId", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    return c.json(await chats.read(id, c.req.param("chatId")));
  });
  app.put("/api/stacks/:id/chats/:chatId", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    const body = ChatBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new StackError("That is not a conversation this app can keep");
    return c.json(await chats.write(id, c.req.param("chatId"), body.data));
  });
  app.delete("/api/stacks/:id/chats/:chatId", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    await chats.remove(id, c.req.param("chatId"));
    return c.json({ ok: true });
  });

  // ---- the in-browser preview's lockfile (see locks.ts)
  app.post("/api/preview/lockfile", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { packageJson?: unknown } | null;
    if (typeof body?.packageJson !== "string") throw new StackError("Send packageJson");
    return c.json({ lockfile: await locks.lockFor(body.packageJson) });
  });

  // ---- points to go back to: the stack just before each accepted assistant change
  app.get("/api/stacks/:id/snapshots", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    // `?site=packages/web/` lists that site's own history; without it, the stack's.
    return c.json({ snapshots: await snapshots.list(id, c.req.query("site") || undefined) });
  });
  app.post("/api/stacks/:id/snapshots", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    const body = SnapshotBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success)
      throw new StackError(
        "Send a label and either the graph, code and userFiles, or a site and its files",
      );
    return c.json({ snapshot: await snapshots.save(id, body.data) }, 201);
  });
  app.get("/api/stacks/:id/snapshots/:snapshotId", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    return c.json(await snapshots.read(id, c.req.param("snapshotId")));
  });

  app.post("/api/stacks/:id/repo", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    const body = CreateRepoBody.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) throw new StackError("That is not a valid repository name");
    await requireSecure(id);
    return c.json(await previews.createRepository(id, { name: body.data.name ?? id }), 201);
  });
  app.post("/api/stacks/:id/repo/push", async (c) => {
    const id = c.req.param("id");
    await requireSecure(id);
    return c.json(await previews.pushRepository(id));
  });
  app.get("/api/stacks/:id/aws-role", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    return c.json(await awsRole.status(id));
  });
  app.post("/api/stacks/:id/aws-role", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    const body = AwsRoleBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new StackError("Choose an AWS profile and confirm the account id");
    return c.json(await awsRole.start(id, body.data), 202);
  });
  app.put("/api/stacks/:id/preview/repo", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    const body = RepoBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new StackError("Send the repository owner and name");
    return c.json({ preview: await previews.link(id, body.data) });
  });
  app.post("/api/stacks/:id/preview", async (c) => {
    const id = c.req.param("id");
    await store.read(id);
    const body = PreviewBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new StackError("Send an action: deploy or remove");
    if (body.data.action === "deploy") await requireSecure(id);
    const preview =
      body.data.action === "deploy" ? await previews.deploy(id) : await previews.remove(id);
    return c.json({ preview }, 202);
  });

  // ---- AWS
  app.get("/api/aws/profiles", async (c) => c.json(await listProfiles(runner)));
  app.get("/api/aws/identity", async (c) =>
    c.json(await identityFor(runner, c.req.query("profile") ?? "")),
  );

  // ---- runs
  app.post("/api/stacks/:id/runs", async (c) => {
    const id = c.req.param("id");
    const body = RunBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new StackError("Send a kind");
    const { graph } = await store.read(id);
    if (body.data.kind === "deploy") await requireSecure(id);
    let profile: string | undefined;
    if (NEEDS_AWS.has(body.data.kind)) {
      if (!body.data.profile) throw new StackError("Choose an AWS profile");
      if (!body.data.confirmAccountId) throw new StackError("Confirm the AWS account id");
      // Ask AWS who this profile is NOW and compare with what the person confirmed. The UI is not trusted.
      const identity = await identityFor(runner, body.data.profile);
      if (identity.account !== body.data.confirmAccountId) {
        throw new StackError(
          `The profile belongs to account ${identity.account}, not the one you confirmed`,
          409,
        );
      }
      profile = body.data.profile;
    }
    const run = await runs.start({
      stackId: id,
      kind: body.data.kind,
      profile,
      region: graph.app.region,
    });
    return c.json({ run }, 202);
  });
  app.get("/api/stacks/:id/runs", async (c) => {
    await store.read(c.req.param("id"));
    return c.json({ runs: await runs.list(c.req.param("id")) });
  });
  app.get("/api/runs/:runId", async (c) => {
    const run = await runs.get(c.req.param("runId"));
    if (!run) throw new StackError("Run not found", 404);
    return c.json(run);
  });
  app.post("/api/runs/:runId/cancel", (c) =>
    c.json({ cancelled: runs.cancel(c.req.param("runId")) }),
  );

  app.get("/api/runs/:runId/events", async (c) => {
    const runId = c.req.param("runId");
    if (!RUN_ID.test(runId)) throw new StackError("Run not found", 404);
    return streamSSE(c, async (stream) => {
      // Subscribe and take the backlog in the same tick so no line falls between them.
      const queue: { line?: string; summary?: unknown }[] = [];
      let wake: (() => void) | undefined;
      const unsubscribe = runs.subscribe(runId, (event) => {
        queue.push(event);
        wake?.();
      });
      const peek = runs.peek(runId);
      const finished = peek ? undefined : await runs.get(runId);
      const snapshot = peek ?? finished;
      if (!snapshot) {
        await stream.writeSSE({ event: "error", data: JSON.stringify({ error: "Run not found" }) });
        return;
      }
      await stream.writeSSE({ event: "backlog", data: JSON.stringify(snapshot) });
      if (!unsubscribe || snapshot.summary.status !== "running") {
        await stream.writeSSE({ event: "done", data: JSON.stringify(snapshot.summary) });
        return;
      }
      let open = true;
      stream.onAbort(() => {
        open = false;
        unsubscribe();
        wake?.();
      });
      while (open) {
        const event = queue.shift();
        if (!event) {
          // Nothing new: wait for a line, or send a comment now and then so idle proxies keep the stream.
          await Promise.race([
            new Promise<void>((resolve) => (wake = resolve)),
            stream.sleep(10_000),
          ]);
          wake = undefined;
          if (open && queue.length === 0) await stream.write(": keep-alive\n\n");
          continue;
        }
        if (event.summary) {
          await stream.writeSSE({ event: "done", data: JSON.stringify(event.summary) });
          break;
        }
        await stream.writeSSE({ event: "line", data: JSON.stringify(event.line) });
      }
      unsubscribe();
    });
  });

  // ---- what is deployed to dev
  app.get("/api/stacks/:id/dev", async (c) => {
    const id = c.req.param("id");
    const { graph } = await store.read(id);
    return c.json(viewOf(await loadDevState(config.homeDir, id), graph));
  });

  // ---- stack observability: local .sst/log/lambda & AWS CloudWatch logs (REST + live SSE)
  const VALID_LEVELS = new Set<LogLevel>(["ERROR", "WARN", "INFO", "DEBUG", "LOG"]);
  const parseLogQuery = (c: { req: { query: (k: string) => string | undefined } }) => {
    const source = c.req.query("source") ?? "auto";
    const stage = c.req.query("stage")?.trim() || DEV_STAGE;
    const since = c.req.query("since")?.trim() || "15m";
    const component = c.req.query("component")?.trim() || undefined;
    const rawLevel = c.req.query("level")?.trim().toUpperCase();
    const level =
      rawLevel && VALID_LEVELS.has(rawLevel as LogLevel) ? (rawLevel as LogLevel) : undefined;
    const pattern = c.req.query("q")?.trim() || undefined;
    const rawProfile = c.req.query("profile")?.trim();
    const profile = rawProfile && PROFILE.test(rawProfile) ? rawProfile : undefined;
    const limit = Number(c.req.query("limit") ?? 300) || 300;
    return { source, stage, since, component, level, pattern, profile, limit };
  };

  app.get("/api/stacks/:id/logs", async (c) => {
    const id = c.req.param("id");
    const { graph } = await store.read(id);
    const q = parseLogQuery(c);
    const projectDir = store.projectDir(id);

    if (q.source === "cloudflare") {
      const accountId =
        c.req.query("cfAccountId")?.trim() || process.env.CLOUDFLARE_DEFAULT_ACCOUNT_ID?.trim();
      const apiToken =
        c.req.header("x-cloudflare-token")?.trim() || process.env.CLOUDFLARE_API_TOKEN?.trim();
      if (!accountId || !apiToken) {
        return c.json({
          source: "cloudflare",
          stage: q.stage,
          events: [],
          components: [],
          note: "Set CLOUDFLARE_DEFAULT_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (with Workers Observability: Read) to stream Cloudflare Worker logs locally.",
        });
      }
      return c.json(
        await readCloudflareWorkerLogs({
          accountId,
          apiToken,
          app: graph.app.name,
          stage: q.stage,
          region: graph.app.region,
          since: q.since,
          component: q.component,
          level: q.level,
          pattern: q.pattern,
          limit: q.limit,
        }),
      );
    }

    if (q.source === "local" || q.source === "auto") {
      const local = readLocalLogs({
        projectDir,
        app: graph.app.name,
        stage: q.stage,
        region: graph.app.region,
        since: q.since,
        component: q.component,
        level: q.level,
        pattern: q.pattern,
        limit: q.limit,
      });
      if (local.source === "local" || q.source === "local") {
        return c.json(local);
      }
    }

    const cw = await readCloudWatchLogs({
      app: graph.app.name,
      stage: q.stage,
      region: graph.app.region,
      profile: q.profile,
      since: q.since,
      component: q.component,
      level: q.level,
      pattern: q.pattern,
      limit: q.limit,
      exec: (argv, opts) => exec(runner, argv, opts),
    });
    return c.json(cw);
  });

  app.get("/api/stacks/:id/logs/stream", async (c) => {
    const id = c.req.param("id");
    const { graph } = await store.read(id);
    const q = parseLogQuery(c);
    const projectDir = store.projectDir(id);

    return streamSSE(c, async (stream) => {
      let closed = false;
      stream.onAbort(() => {
        closed = true;
      });
      const seen = new Set<string>();
      const sendEvent = async (ev: unknown, key: string) => {
        if (closed || seen.has(key)) return;
        seen.add(key);
        if (seen.size > 5000) {
          const first = seen.values().next().value;
          if (first) seen.delete(first);
        }
        await stream.writeSSE({ event: "log", data: JSON.stringify(ev) });
      };

      const localReader =
        q.source === "local" || q.source === "auto"
          ? createLocalLogReader(
              {
                projectDir,
                app: graph.app.name,
                stage: q.stage,
                region: graph.app.region,
                since: q.since,
                component: q.component,
                level: q.level,
                pattern: q.pattern,
              },
              (ev) => {
                void sendEvent(ev, ev.dedupeKey);
              },
            )
          : null;

      if (localReader?.available) {
        await stream.writeSSE({
          event: "status",
          data: JSON.stringify({ source: "local", stage: localReader.stage }),
        });
        while (!closed) {
          localReader.scan();
          await stream.sleep(1000);
        }
        return;
      }

      if (q.source === "local") {
        await stream.writeSSE({
          event: "status",
          data: JSON.stringify({ source: "none", stage: q.stage, note: localReader?.reason }),
        });
        return;
      }

      await stream.writeSSE({
        event: "status",
        data: JSON.stringify({ source: "cloudwatch", stage: q.stage }),
      });
      while (!closed) {
        const res = await readCloudWatchLogs({
          app: graph.app.name,
          stage: q.stage,
          region: graph.app.region,
          profile: q.profile,
          since: q.since,
          component: q.component,
          level: q.level,
          pattern: q.pattern,
          limit: q.limit,
          exec: (argv, opts) => exec(runner, argv, opts),
        });
        for (const ev of res.events) {
          await sendEvent(ev, ev.dedupeKey);
        }
        if (res.note && res.events.length === 0) {
          await stream.writeSSE({
            event: "status",
            data: JSON.stringify({ source: "cloudwatch", stage: q.stage, note: res.note }),
          });
        }
        await stream.sleep(3000);
      }
    });
  });

  // ---- BYOK AI key (AES-256-GCM HttpOnly cookie), 1-click OpenRouter OAuth PKCE & multi-provider proxy
  const localAiSecret =
    process.env.EZZO_LOW_AI_SECRET?.trim() || `${config.homeDir}:ezzo-local-byok-v1`;
  const envFallbackKeys: Partial<Record<ProviderId, string>> = {};
  for (const spec of PROVIDERS) {
    if (spec.envVar && process.env[spec.envVar]?.trim()) {
      envFallbackKeys[spec.id] = process.env[spec.envVar]!.trim();
    }
  }
  app.all("/api/ai/*", async (c) => {
    const res = await handleAiByokRequest(c.req.raw, {
      prefix: "/api/ai",
      secret: localAiSecret,
      allowLocalhost: true,
      secureCookie: false,
      sameSite: "Lax",
      envFallbackKeys,
      defaultReturnUrl: "/",
    });
    return res ?? c.json({ error: "Not found" }, 404);
  });

  return { app, runs, store, previews, awsRole };
}
