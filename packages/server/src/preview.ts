import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  isPreviewExpired,
  PREVIEW_TTL_MS,
  previewStage,
  ReportPayload,
  WORKFLOW_FILE,
} from "@ezzo-low/deploy";
import type { createGitHubClient } from "@ezzo-low/github";
import {
  type GithubOidcClaims,
  type JwksSource,
  OidcVerificationError,
  parseGithubId,
  verifyGithubOidcToken,
} from "@ezzo-low/trust";
import { NOT_DEPLOYED_NOTE, PREVIEW_STATE_FILE, saveDevState, stateFromExport } from "./devstate";
import { StackError } from "./stacks";

/** The few GitHub calls a preview needs. A test supplies a fake. */
export type PreviewGitHub = Pick<
  ReturnType<typeof createGitHubClient>,
  "dispatchWorkflow" | "findDispatchedRun" | "getWorkflowRun" | "getRepo" | "getAuthenticatedLogin"
>;

/** The repository a stack deploys from. `id` and `ownerId` pin it, so a re-created or transferred repo is refused. */
export type PreviewRepo = {
  owner: string;
  name: string;
  id: number;
  ownerId: number;
  defaultBranch: string;
};

export type PreviewAction = "deploy" | "remove";

/** What we know about a stack's preview. Saved as `preview.json` in the stack's folder. */
export type PreviewRecord = {
  repo: PreviewRepo;
  stage: string;
  /** False until the first deploy or remove is requested. */
  dispatched: boolean;
  /** The last thing requested. */
  action: PreviewAction;
  dispatchedAt: string;
  runId?: number;
  runUrl?: string;
  /** GitHub's run status: queued, in_progress or completed. */
  runStatus?: string;
  /** GitHub's run conclusion once completed: success, failure, cancelled... */
  conclusion?: string | null;
  /**
   * When resources may have started to exist: set when a deploy is requested, so a deploy whose
   * report never arrives (or that failed half way) still expires. Cleared by a confirmed remove.
   */
  deployStartedAt?: string;
  /** Set (by our clock) when a verified deploy report says it succeeded. */
  deployedAt?: string;
  removedAt?: string;
  /** The highest run a report has been accepted for. An older run, or an older attempt of it, is a replay. */
  lastReportRunId?: number;
  lastReportRunAttempt?: number;
  /** How many times the sweep has asked for this preview to be removed. It gives up after a few. */
  sweepRemoves?: number;
};

export type PreviewPhase =
  | "ready"
  | "starting"
  | "deploying"
  | "deployed"
  | "removing"
  | "removed"
  | "failed"
  /** GitHub finished (or the run was never found) but no report arrived, so what exists is unknown. */
  | "unconfirmed";

export type PreviewView = PreviewRecord & { phase: PreviewPhase; expiresAt?: string };

const MAX_STATE_BYTES = 20 * 1024 * 1024;
const MAX_STATE_BASE64_CHARS = 400_000;
const DISPATCH_WAIT_MS = 15_000;
/** A run we never found, or one whose report never came, is called unconfirmed after this long. */
const UNCONFIRMED_AFTER_MS = 5 * 60 * 1000;
/** A remove that failed is retried by the sweep no sooner than this. */
const REMOVE_RETRY_MS = 30 * 60 * 1000;
/** After this many sweep-requested removes the sweep stops; a person has to look. */
const MAX_SWEEP_REMOVES = 5;
const workflowFile = WORKFLOW_FILE.split("/").pop() ?? "deploy.yml";

const pathOf = (homeDir: string, stackId: string) =>
  join(homeDir, "stacks", stackId, "preview.json");

export async function loadPreview(
  homeDir: string,
  stackId: string,
): Promise<PreviewRecord | undefined> {
  try {
    return JSON.parse(await readFile(pathOf(homeDir, stackId), "utf8")) as PreviewRecord;
  } catch {
    return undefined;
  }
}

const savePreview = (homeDir: string, stackId: string, record: PreviewRecord) =>
  writeFile(pathOf(homeDir, stackId), `${JSON.stringify(record, null, 2)}\n`);

/** When the time limit started counting, or undefined if nothing may exist. */
const clockStart = (record: PreviewRecord): string | undefined =>
  record.removedAt ? undefined : (record.deployedAt ?? record.deployStartedAt);

export function previewView(record: PreviewRecord, now: number = Date.now()): PreviewView {
  const failed = record.conclusion != null && record.conclusion !== "success";
  const finished = record.runStatus === "completed";
  const waited = now - Date.parse(record.dispatchedAt) > UNCONFIRMED_AFTER_MS;
  let phase: PreviewPhase;
  if (!record.dispatched) phase = "ready";
  else if (failed) phase = "failed";
  else if (record.action === "remove") {
    if (record.removedAt) phase = "removed";
    else phase = finished || (!record.runId && waited) ? "unconfirmed" : "removing";
  } else if (record.deployedAt) phase = "deployed";
  else if (finished || (!record.runId && waited)) phase = "unconfirmed";
  else phase = record.runId ? "deploying" : "starting";
  const start = clockStart(record);
  return {
    ...record,
    phase,
    ...(start ? { expiresAt: new Date(Date.parse(start) + PREVIEW_TTL_MS).toISOString() } : {}),
  };
}

export type ReportOutcome = { stackId: string; accepted: true };

const untrusted = () => new StackError("Report not trusted", 401);

/** Reads `repository_id` from a token without trusting it. Only used to find which record to verify against. */
function claimedRepoId(token: string): number | undefined {
  try {
    const payload = token.split(".")[1];
    if (!payload) return undefined;
    const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      repository_id?: unknown;
    };
    return parseGithubId(json.repository_id);
  } catch {
    return undefined;
  }
}

export function createPreviewService(options: {
  homeDir: string;
  /** Undefined when GitHub is not connected: every action then answers 409 with what to do. */
  github: PreviewGitHub | undefined;
  /** Origin the deploy reports are sent to; it is the audience of their OIDC token. */
  reportOrigin?: string;
  jwks?: JwksSource;
  now?: () => number;
  /** Lists every stack id, for matching a report to its stack. */
  stackIds: () => Promise<string[]>;
}) {
  const now = options.now ?? Date.now;
  const need = (): PreviewGitHub => {
    if (!options.github)
      throw new StackError(
        "GitHub is not connected. Set EZZO_LOW_GITHUB_TOKEN to a token that can run workflows in your repository.",
        409,
      );
    return options.github;
  };

  // Changes to one stack's preview happen one at a time: a click, the sweep and a report must not interleave.
  const tails = new Map<string, Promise<unknown>>();
  function withLock<T>(stackId: string, work: () => Promise<T>): Promise<T> {
    const run = (tails.get(stackId) ?? Promise.resolve()).then(work, work);
    const tail = run.catch(() => undefined);
    tails.set(stackId, tail);
    void tail.then(() => {
      if (tails.get(stackId) === tail) tails.delete(stackId);
    });
    return run;
  }

  /** Whether a run is the one we dispatched: our workflow file, on the default branch, started by our token's user. */
  const isOurRun =
    (record: PreviewRecord, login: string | undefined) =>
    (candidate: { head_branch?: string | null; path?: string; actor?: { login: string } | null }) =>
      (candidate.head_branch == null || candidate.head_branch === record.repo.defaultBranch) &&
      (candidate.path === undefined || candidate.path.split("@")[0] === WORKFLOW_FILE) &&
      (!candidate.actor || !login || candidate.actor.login.toLowerCase() === login.toLowerCase());

  /**
   * Asks GitHub how the last run is going. Run status only: what exists comes from the report, except that
   * a remove run GitHub says succeeded is taken as removed (without a report nothing else would ever say so).
   * A run we could not find at dispatch time is looked for again here.
   */
  async function refreshRecord(stackId: string, record: PreviewRecord): Promise<PreviewRecord> {
    if (!options.github) return record;
    if (!record.runId && record.dispatched) {
      try {
        const login = await options.github.getAuthenticatedLogin();
        const run = await options.github.findDispatchedRun({
          owner: record.repo.owner,
          repo: record.repo.name,
          createdAfter: record.dispatchedAt,
          timeoutMs: 0,
          match: isOurRun(record, login),
        });
        if (!run) return record;
        const bound = {
          ...record,
          runId: run.id,
          runUrl: run.html_url,
          runStatus: run.status,
          conclusion: run.conclusion,
        };
        await savePreview(options.homeDir, stackId, bound);
        return await settleRemove(stackId, bound);
      } catch {
        return record;
      }
    }
    if (!record.runId) return record;
    if (record.runStatus === "completed") return await settleRemove(stackId, record);
    try {
      const run = await options.github.getWorkflowRun({
        owner: record.repo.owner,
        repo: record.repo.name,
        runId: record.runId,
      });
      const next = { ...record, runStatus: run.status, conclusion: run.conclusion };
      await savePreview(options.homeDir, stackId, next);
      return await settleRemove(stackId, next);
    } catch {
      return record; // GitHub unreachable or the run is gone: keep what we know
    }
  }

  async function settleRemove(stackId: string, record: PreviewRecord): Promise<PreviewRecord> {
    if (
      record.action !== "remove" ||
      record.removedAt ||
      record.runStatus !== "completed" ||
      record.conclusion !== "success"
    )
      return record;
    const next: PreviewRecord = { ...record, removedAt: new Date(now()).toISOString() };
    delete next.deployedAt;
    delete next.deployStartedAt;
    await savePreview(options.homeDir, stackId, next);
    return next;
  }

  const dispatch = (stackId: string, action: PreviewAction, bySweep = false) =>
    withLock(stackId, () => dispatchLocked(stackId, action, bySweep));

  async function dispatchLocked(
    stackId: string,
    action: PreviewAction,
    bySweep: boolean,
  ): Promise<PreviewView> {
    const github = need();
    const loaded = await loadPreview(options.homeDir, stackId);
    if (!loaded) throw new StackError("Link a GitHub repository to this stack first", 409);
    const existing = await refreshRecord(stackId, loaded);
    // A deploy and a remove of the same stage must never overlap, bound or not.
    const bound = !!existing.runId && existing.runStatus !== "completed";
    const justStarted =
      existing.dispatched &&
      !existing.runId &&
      !existing.removedAt &&
      now() - Date.parse(existing.dispatchedAt) < UNCONFIRMED_AFTER_MS;
    if (bound || justStarted)
      throw new StackError("A preview run is still in progress for this stack", 409);

    const dispatchedAt = new Date(now() - 2000).toISOString(); // a little early: clocks differ
    await github.dispatchWorkflow({
      owner: existing.repo.owner,
      repo: existing.repo.name,
      workflow: workflowFile,
      ref: existing.repo.defaultBranch,
      inputs: { action, stage: existing.stage },
    });
    // Save at once, with no run bound: a stale run id from an earlier request must never carry over.
    const next: PreviewRecord = {
      repo: existing.repo,
      stage: existing.stage,
      dispatched: true,
      action,
      dispatchedAt,
      ...(existing.lastReportRunId ? { lastReportRunId: existing.lastReportRunId } : {}),
      ...(existing.lastReportRunAttempt
        ? { lastReportRunAttempt: existing.lastReportRunAttempt }
        : {}),
      ...(bySweep ? { sweepRemoves: (existing.sweepRemoves ?? 0) + 1 } : {}),
      ...(action === "deploy"
        ? { deployStartedAt: new Date(now()).toISOString() }
        : {
            ...(existing.deployStartedAt ? { deployStartedAt: existing.deployStartedAt } : {}),
            ...(existing.deployedAt ? { deployedAt: existing.deployedAt } : {}),
          }),
    };
    await savePreview(options.homeDir, stackId, next);
    try {
      const login = await github.getAuthenticatedLogin().catch(() => undefined);
      const run = await github.findDispatchedRun({
        owner: existing.repo.owner,
        repo: existing.repo.name,
        createdAfter: dispatchedAt,
        timeoutMs: DISPATCH_WAIT_MS,
        // Another workflow, another branch, or a teammate's dispatch is not our run.
        match: isOurRun(existing, login),
      });
      if (run) {
        next.runId = run.id;
        next.runUrl = run.html_url;
        next.runStatus = run.status;
        next.conclusion = run.conclusion;
        await savePreview(options.homeDir, stackId, next);
      }
    } catch {
      // The run exists but we could not look it up. It stays unbound; the report or a later look binds it.
    }
    return previewView(await settleRemove(stackId, next), now());
  }

  async function linkLocked(
    stackId: string,
    input: { owner: string; name: string; defaultBranch?: string },
  ): Promise<PreviewView> {
    const github = need();
    const identity = await github.getRepo({ owner: input.owner, repo: input.name });
    if (
      input.defaultBranch &&
      identity.defaultBranch &&
      input.defaultBranch !== identity.defaultBranch
    )
      throw new StackError(`That repository's default branch is ${identity.defaultBranch}`, 400);
    const defaultBranch = input.defaultBranch ?? identity.defaultBranch ?? "main";
    // A report is matched to its stack by repository, so two stacks must not share one.
    for (const other of await options.stackIds()) {
      if (other === stackId) continue;
      if ((await loadPreview(options.homeDir, other))?.repo.id === identity.id)
        throw new StackError("Another stack already deploys from this repository", 409);
    }
    const repo: PreviewRepo = {
      owner: identity.owner,
      name: identity.repo,
      id: identity.id,
      ownerId: identity.ownerId,
      defaultBranch,
    };
    const previous = await loadPreview(options.homeDir, stackId);
    if (previous && previous.repo.id === identity.id) {
      // The same repository, perhaps renamed or with another default branch: keep its history.
      const kept = { ...previous, repo };
      await savePreview(options.homeDir, stackId, kept);
      return previewView(kept, now());
    }
    if (previous && previewView(previous, now()).phase !== "removed" && previous.dispatched)
      throw new StackError(
        "This stack has a preview in another repository. Remove it before linking a different one.",
        409,
      );
    // One preview per person per repository, so one person's remove or expiry never touches another's.
    const record: PreviewRecord = {
      repo,
      stage: previewStage(await github.getAuthenticatedLogin()),
      dispatched: false,
      action: "deploy",
      dispatchedAt: new Date(now()).toISOString(),
    };
    await savePreview(options.homeDir, stackId, record);
    return previewView(record, now());
  }

  return {
    /** Links the stack to a repository, checking with GitHub that it exists and who owns it. */
    link: (stackId: string, input: { owner: string; name: string; defaultBranch?: string }) =>
      withLock(stackId, () => linkLocked(stackId, input)),

    async get(stackId: string): Promise<PreviewView | undefined> {
      const record = await loadPreview(options.homeDir, stackId);
      return record ? previewView(record, now()) : undefined;
    },

    deploy: (stackId: string) => dispatch(stackId, "deploy"),
    remove: (stackId: string) => dispatch(stackId, "remove"),

    refresh: (stackId: string): Promise<PreviewView | undefined> =>
      withLock(stackId, async () => {
        const record = await loadPreview(options.homeDir, stackId);
        if (!record) return undefined;
        return previewView(await refreshRecord(stackId, record), now());
      }),

    /**
     * Removes every preview whose time limit has passed, whether or not a report ever arrived and
     * whether the last attempt was a deploy, a failed deploy or a failed remove. Returns the stacks acted on.
     */
    async sweepExpired(): Promise<string[]> {
      if (!options.github) return [];
      const acted: string[] = [];
      for (const id of await options.stackIds()) {
        const record = await loadPreview(options.homeDir, id);
        if (!record?.dispatched) continue;
        const start = clockStart(record);
        if (!start || !isPreviewExpired(start, now())) continue;
        // Give up after a few tries rather than starting a workflow run every half hour for ever.
        if ((record.sweepRemoves ?? 0) >= MAX_SWEEP_REMOVES) continue;
        // A remove that just failed is not retried at once: wait, so a broken role is not hammered.
        if (record.action === "remove" && now() - Date.parse(record.dispatchedAt) < REMOVE_RETRY_MS)
          continue;
        try {
          await dispatch(id, "remove", true);
          acted.push(id);
        } catch (error) {
          // One stack's trouble (a run in progress, a revoked token) must not stop the others.
          console.error(`preview sweep: ${id}: ${(error as Error).message}`);
        }
      }
      return acted;
    },

    /**
     * Takes a deploy report from a workflow run. The body is only a claim: it is believed only when the
     * OIDC token verifies for the linked repository and its claims agree with the body. Everything before
     * that point answers the same 401, so the route cannot be used to learn which repositories are linked.
     */
    async acceptReport(token: string, rawBody: unknown): Promise<ReportOutcome> {
      if (!options.reportOrigin) throw new StackError("Reports are not enabled", 404);
      const repoId = claimedRepoId(token);
      if (repoId === undefined) throw untrusted();
      const found = await this.findStack(repoId);
      if (!found) throw untrusted();
      const { stackId, record } = found;
      let claims: GithubOidcClaims;
      try {
        claims = await verifyGithubOidcToken(token, {
          audience: options.reportOrigin,
          expected: {
            owner: record.repo.owner,
            repo: record.repo.name,
            ownerId: record.repo.ownerId,
            repoId: record.repo.id,
            refs: [`refs/heads/${record.repo.defaultBranch}`],
          },
          ...(options.jwks ? { jwks: options.jwks } : {}),
          now,
        });
      } catch (error) {
        if (error instanceof OidcVerificationError) throw untrusted();
        throw error;
      }

      // From here the caller is a workflow of the linked repository, so specific errors are fine. The record
      // is read again inside the lock: a dispatch or another report may have changed it since the lookup.
      return withLock(stackId, async () => {
        const record = (await loadPreview(options.homeDir, stackId)) ?? found.record;
        const parsed = ReportPayload.safeParse(rawBody);
        if (!parsed.success) throw new StackError("The report is not valid", 400);
        const body = parsed.data;
        // The token vouches for the run; the body must say the same thing about itself.
        const same =
          claims.repository === `${body.repo.owner}/${body.repo.name}` &&
          String(claims.run_id) === String(body.runId) &&
          (claims.run_attempt === undefined ||
            String(claims.run_attempt) === String(body.runAttempt)) &&
          claims.sha === body.sha &&
          claims.ref === body.ref;
        if (!same) throw new StackError("Report does not match its token", 400);
        if (body.stage !== record.stage)
          throw new StackError("Report is for a different stage", 409);
        // The record says what was last asked for; a report for the other action is stale or misplaced.
        if (!record.dispatched || body.action !== record.action)
          throw new StackError("Report does not match the last request", 409);
        if (record.runId && record.runId !== body.runId)
          throw new StackError("Report is for a different run", 409);
        // Run ids only grow. A report for an older run than one already accepted is a replay.
        const lastRun = record.lastReportRunId ?? 0;
        const lastAttempt = record.lastReportRunAttempt ?? 0;
        // A re-run keeps its run id and raises the attempt, so compare both.
        if (body.runId < lastRun || (body.runId === lastRun && body.runAttempt <= lastAttempt))
          throw new StackError("Report is older than one already accepted", 409);

        // Decode the state before changing anything, so a bad payload never leaves a half-applied report.
        let stateJson: string | undefined;
        if (body.stateExportGzipBase64) {
          if (body.stateExportGzipBase64.length > MAX_STATE_BASE64_CHARS)
            throw new StackError("The state in the report is too large", 400);
          try {
            stateJson = gunzipSync(
              new Uint8Array(Buffer.from(body.stateExportGzipBase64, "base64")),
              {
                maxOutputLength: MAX_STATE_BYTES,
              },
            ).toString("utf8");
          } catch {
            throw new StackError("The state in the report could not be read", 400);
          }
        }

        const at = new Date(now()).toISOString(); // our clock, never the repository's
        const next: PreviewRecord = {
          ...record,
          runId: body.runId,
          runStatus: "completed",
          conclusion: body.result,
          lastReportRunId: body.runId,
          lastReportRunAttempt: body.runAttempt,
        };
        const succeeded = body.result === "success";
        if (succeeded && body.action === "deploy") {
          next.deployedAt = at;
          delete next.removedAt;
        } else if (succeeded && body.action === "remove") {
          next.removedAt = at;
          delete next.deployedAt;
          delete next.deployStartedAt;
        }
        await savePreview(options.homeDir, stackId, next);

        // What the panel shows must match this run: never leave an older run's resources next to a newer status.
        if (stateJson !== undefined) {
          await saveDevState(
            options.homeDir,
            stackId,
            stateFromExport(stateJson),
            PREVIEW_STATE_FILE,
          );
        } else {
          const note =
            succeeded && body.action === "remove"
              ? NOT_DEPLOYED_NOTE
              : "This run did not report what it deployed";
          await saveDevState(
            options.homeDir,
            stackId,
            { fetchedAt: at, state: null, note },
            PREVIEW_STATE_FILE,
          );
        }
        return { stackId, accepted: true };
      });
    },

    async findStack(repoId: number) {
      for (const stackId of await options.stackIds()) {
        const record = await loadPreview(options.homeDir, stackId);
        if (record && record.repo.id === repoId) return { stackId, record };
      }
      return undefined;
    },
  };
}

export type PreviewService = ReturnType<typeof createPreviewService>;
