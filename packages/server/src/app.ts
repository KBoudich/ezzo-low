import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { AwsError, identityFor, listProfiles } from "./aws";
import { type Config, DEV_STAGE } from "./config";
import { loadDevState, NOT_DEPLOYED_NOTE, saveDevState, stateFromExport, viewOf } from "./devstate";
import { guard } from "./guard";
import { bunRunner, type Runner } from "./runner";
import { createRunManager, RUN_ID, type RunKind } from "./runs";
import { createStackStore, StackError } from "./stacks";

/** Kinds that use the developer's AWS credentials. They need a profile and a confirmed account. */
const NEEDS_AWS = new Set<RunKind>(["diff", "deploy", "remove", "state"]);
const KINDS = ["prepare", "diff", "deploy", "remove", "state"] as const;

const CreateBody = z.object({ name: z.string(), template: z.enum(["empty", "sample"]).optional() });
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

export function createServer(config: Config, runner: Runner = bunRunner) {
  const store = createStackStore(config.homeDir);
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

  app.use("*", guard(config));
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 5 * 1024 * 1024,
      onError: (c) => c.json({ error: "Request too large" }, 413),
    }),
  );

  app.onError((error, c) => {
    if (error instanceof StackError) return c.json({ error: error.message }, error.status);
    if (error instanceof AwsError) return c.json({ error: error.message }, 400);
    // Anything else is our bug. Say so without leaking paths or internals.
    console.error(error);
    return c.json({ error: "Internal error" }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true, stage: DEV_STAGE, homeDir: config.homeDir }));

  // ---- stacks
  app.get("/api/stacks", async (c) => c.json({ stacks: await store.list() }));
  app.post("/api/stacks", async (c) => {
    const body = CreateBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new StackError("Send a name");
    return c.json({ stack: await store.create(body.data.name, body.data.template) }, 201);
  });
  app.get("/api/stacks/:id", async (c) => c.json(await store.read(c.req.param("id"))));
  app.put("/api/stacks/:id", async (c) => {
    const body = SaveBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new StackError("Send graph, code and userFiles");
    return c.json({ meta: await store.write(c.req.param("id"), body.data) });
  });
  app.delete("/api/stacks/:id", async (c) => {
    const id = c.req.param("id");
    if (runs.hasActiveRun(id))
      throw new StackError("A run is still in progress for this stack", 409);
    // Deleting the folder strands whatever is deployed: SST's record stays in AWS but nothing here can
    // remove it any more. Refuse unless the caller says they know (e.g. they removed it with the CLI).
    if (c.req.query("orphan") !== "1" && (await mayBeDeployed(id))) {
      return c.json(
        {
          error:
            "This stack may still be deployed to dev. Remove it from the Dev stage panel first, or delete anyway and the AWS resources stay.",
          code: "deployed",
        },
        409,
      );
    }
    await store.remove(id);
    return c.json({ ok: true });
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

  return { app, runs, store };
}
