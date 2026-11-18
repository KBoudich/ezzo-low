import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  isPreviewExpired,
  PREVIEW_TTL_MS,
  previewStage,
  REPORT_ARTIFACT_PREFIX,
  REPORT_FILE,
  ReportPayload,
  WORKFLOW_FILE,
} from "@ezzo-low/deploy";
import { type createGitHubClient, GitHubError } from "@ezzo-low/github";
import {
  type GithubOidcClaims,
  type JwksSource,
  OidcVerificationError,
  parseGithubId,
  verifyGithubOidcToken,
} from "@ezzo-low/trust";
import { strFromU8, unzipSync } from "fflate";
import { type DeniedAction, deniedActionsFrom } from "./denied";
import { NOT_DEPLOYED_NOTE, PREVIEW_STATE_FILE, saveDevState, stateFromExport } from "./devstate";
import { StackError } from "./stacks";

/** The few GitHub calls a preview needs. A test supplies a fake. */
export type PreviewGitHub = Pick<
  ReturnType<typeof createGitHubClient>,
  | "dispatchWorkflow"
  | "findDispatchedRun"
  | "getWorkflowRun"
  | "getRepo"
  | "getAuthenticatedLogin"
  | "listRunArtifacts"
  | "listWorkflowRuns"
  | "deleteArtifact"
  | "createRepoForAuthenticatedUser"
  | "commitFiles"
  | "setActionsVariable"
  | "listRunJobs"
  | "getJobLogs"
  | "downloadArtifact"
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
  /** True when ezzo-low created the repository, so it may push the stack's latest files to it. Never set for one the user linked. */
  createdByUs?: boolean;
  /** AWS actions the last failed run was refused, read from its log. Empty when none were found. */
  denied?: DeniedAction[];
  /** The run `denied` was read for, so a log is fetched once per run. */
  deniedRunId?: number;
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
const MAX_PUSH_FILES = 300;
const MAX_PUSH_BYTES = 8 * 1024 * 1024;
/** The report artifact is a small ZIP of one JSON file; anything bigger is not one of ours. */
const MAX_REPORT_ARTIFACT_BYTES = 1024 * 1024;
const MAX_REPORT_JSON_BYTES = 2 * 1024 * 1024;
/** Our report ZIP holds one file. A ZIP with many entries is not ours, and each entry costs work to open. */
const MAX_ZIP_ENTRIES = 4;
/** How often one stack may ask GitHub whether a finished run has a report or was removed. */
const LOOK_INTERVAL_MS = 30 * 1000;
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
    const record = JSON.parse(await readFile(pathOf(homeDir, stackId), "utf8")) as PreviewRecord;
    // An earlier version dropped `createdByUs` when a run started. The role setup only runs for a repository
    // ezzo-low created and records that repository's id, so a role made for this very repository proves it.
    if (!record.createdByUs && (await roleWasMadeFor(homeDir, stackId)) === record.repo.id)
      record.createdByUs = true;
    return record;
  } catch {
    return undefined;
  }
}

async function roleWasMadeFor(homeDir: string, stackId: string): Promise<number | undefined> {
  try {
    const saved = JSON.parse(
      await readFile(join(homeDir, "stacks", stackId, "aws-role.json"), "utf8"),
    ) as { repoId?: unknown };
    return typeof saved.repoId === "number" ? saved.repoId : undefined;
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

/**
 * What vouches for a report. For a pushed report it is the verified OIDC token's claims; for a report we
 * fetched ourselves it is what GitHub's API says about the run. Either way the body must agree with it.
 */
type Evidence = {
  repository: string;
  runId: string | number;
  runAttempt?: string | number;
  sha: string;
  ref: string;
  /** When the run finished, by a clock the repository does not control. Defaults to ours. */
  at?: string;
};

const untrusted = () => new StackError("Report not trusted", 401);

/**
 * Turns GitHub's refusal into what the person should do about their token. Anything else is passed on
 * untouched. GitHubError messages never contain the token.
 */
const NEEDS: Record<string, string> = {
  "run workflows": '"Actions: Read and write"',
  "create repositories": '"Administration: Read and write" with access to all repositories',
  "commit files": '"Contents: Read and write" and "Workflows: Read and write"',
  "set a repository variable": '"Variables: Read and write"',
};

function explainGitHub(error: unknown, what: string): never {
  if (error instanceof GitHubError) {
    const fix = 'Make a new token with "Connect GitHub" in the Test in cloud panel.';
    if (error.status === 401)
      throw new StackError(
        `GitHub did not accept the token. It may be wrong, expired or revoked. ${fix}`,
        409,
      );
    if (error.status === 403 && error.rateLimitRemaining === "0")
      throw new StackError(
        "GitHub's rate limit is used up for this token. Try again in a while.",
        409,
      );
    if (error.status === 403 || (error.status === 404 && what in NEEDS && what !== "run workflows"))
      throw new StackError(
        `The token is not allowed to ${what}. It needs ${NEEDS[what] ?? "more permissions"}. ${fix}`,
        409,
      );
    if (error.status === 404 && what === "run workflows")
      throw new StackError(
        "GitHub cannot find the deploy workflow on this repository's default branch, or the token cannot see it. The workflow files are committed to the repository during setup.",
        409,
      );
    if (error.status === 404)
      throw new StackError(
        "GitHub cannot find that repository with this token. Check the name, and that the token's repository access includes it.",
        409,
      );
  }
  throw error;
}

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
  /** Returns undefined when GitHub is not connected: every action then answers 409 with what to do. Asked each time, so a token connected later is used. */
  github: () => PreviewGitHub | undefined;
  /** Origin the deploy reports are sent to; it is the audience of their OIDC token. */
  reportOrigin?: string;
  jwks?: JwksSource;
  now?: () => number;
  /** Lists every stack id, for matching a report to its stack. */
  stackIds: () => Promise<string[]>;
  /** Every file the repository should hold for a stack: its project and the deploy workflows. */
  filesFor?: (stackId: string, defaultBranch: string) => Promise<Record<string, string>>;
}) {
  const now = options.now ?? Date.now;
  const need = (): PreviewGitHub => {
    const github = options.github();
    if (!github)
      throw new StackError(
        'GitHub is not connected. Open "Test in cloud" and choose "Connect GitHub".',
        409,
      );
    return github;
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

  // A finished run is looked at again only now and then: the panel refreshes often, and every look costs
  // GitHub API calls against the user's own rate limit.
  const looked = new Map<string, number>();
  const lookDue = (key: string): boolean => {
    const t = now();
    if (t - (looked.get(key) ?? Number.NEGATIVE_INFINITY) < LOOK_INTERVAL_MS) return false;
    looked.set(key, t);
    return true;
  };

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
    const github = options.github();
    if (!github) return record;
    if (!record.runId && record.dispatched) {
      try {
        const login = await github.getAuthenticatedLogin();
        const run = await github.findDispatchedRun({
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
    let current = record;
    if (current.runStatus !== "completed") {
      try {
        const run = await github.getWorkflowRun({
          owner: record.repo.owner,
          repo: record.repo.name,
          runId: record.runId,
        });
        current = { ...record, runStatus: run.status, conclusion: run.conclusion };
        await savePreview(options.homeDir, stackId, current);
        if (run.status === "completed") {
          looked.delete(`pull:${stackId}`); // it has just finished: look for the report straight away
          looked.delete(`reconcile:${stackId}`);
        }
      } catch {
        return record; // GitHub unreachable or the run is gone: keep what we know
      }
    }
    return await reconcileRemoved(
      stackId,
      await diagnoseFailure(
        stackId,
        await pullReport(stackId, await settleRemove(stackId, current)),
      ),
    );
  }

  /**
   * When a run fails, reads its log for the AWS actions it was refused. A role limited to this app may be
   * missing one the stack needs, and "AccessDenied: s3:CreateBucket" is far more useful than "failed".
   */
  async function diagnoseFailure(stackId: string, record: PreviewRecord): Promise<PreviewRecord> {
    const github = options.github();
    if (
      !github ||
      !record.runId ||
      record.runStatus !== "completed" ||
      record.conclusion == null ||
      record.conclusion === "success" ||
      record.deniedRunId === record.runId ||
      !lookDue(`logs:${stackId}`)
    )
      return record;
    try {
      const target = { owner: record.repo.owner, repo: record.repo.name };
      const jobs = await github.listRunJobs({ ...target, runId: record.runId, maxPages: 1 });
      const failing = jobs.find((job) => job.conclusion === "failure") ?? jobs[0];
      if (!failing) return record;
      const log = await github.getJobLogs({ ...target, jobId: failing.id });
      const next: PreviewRecord = {
        ...record,
        denied: deniedActionsFrom(log),
        deniedRunId: record.runId,
      };
      await savePreview(options.homeDir, stackId, next);
      return next;
    } catch {
      return record; // the log is not available yet, or GitHub is unreachable: look again later
    }
  }

  /**
   * The repository's own expiry workflow removes previews on a schedule, without telling us. When a deployed
   * preview is past its limit, look for a successful remove run of its stage after the deploy, and if there is
   * one, record the preview as removed.
   */
  async function reconcileRemoved(stackId: string, record: PreviewRecord): Promise<PreviewRecord> {
    const github = options.github();
    if (!github || record.action !== "deploy" || record.removedAt) return record;
    const start = clockStart(record);
    if (!start || !isPreviewExpired(start, now())) return record;
    if (!lookDue(`reconcile:${stackId}`)) return record;
    try {
      const runs = await github.listWorkflowRuns({
        owner: record.repo.owner,
        repo: record.repo.name,
        event: "workflow_dispatch",
        createdAfter: start,
        perPage: 50,
        maxPages: 2,
      });
      // Runs of our workflow on the default branch only: anyone who can dispatch can pick a run's name.
      const ours = runs.filter(
        (run) =>
          (run.path === undefined || run.path.split("@")[0] === WORKFLOW_FILE) &&
          (run.head_branch == null || run.head_branch === record.repo.defaultBranch),
      );
      // A re-run keeps created_at and restarts run_started_at; the later of the two is when it happened.
      const startedAt = (run: { created_at: string; run_started_at?: string }) =>
        Date.parse(run.run_started_at ?? run.created_at);
      const done = ours.find(
        (run) =>
          run.name === `remove ${record.stage}` &&
          run.status === "completed" &&
          run.conclusion === "success" &&
          startedAt(run) >= Date.parse(start) &&
          // And nothing deployed the stage again afterwards.
          !ours.some(
            (later) => later.name === `deploy ${record.stage}` && startedAt(later) > startedAt(run),
          ),
      );
      if (!done) return record;
      const at = new Date(now()).toISOString();
      const next: PreviewRecord = {
        ...record,
        action: "remove",
        runId: done.id,
        runUrl: done.html_url,
        runStatus: "completed",
        conclusion: "success",
        removedAt: at,
      };
      delete next.deployedAt;
      delete next.deployStartedAt;
      await savePreview(options.homeDir, stackId, next);
      await saveDevState(
        options.homeDir,
        stackId,
        { fetchedAt: at, state: null, note: NOT_DEPLOYED_NOTE },
        PREVIEW_STATE_FILE,
      );
      return next;
    } catch {
      return record;
    }
  }

  /**
   * When a run has finished and no report has been accepted for it, fetches the report the workflow
   * uploaded as an artifact, with our own GitHub token, and applies it through the same checks as a
   * pushed one. This is what makes results work without any public address.
   */
  async function pullReport(stackId: string, record: PreviewRecord): Promise<PreviewRecord> {
    const github = options.github();
    if (!github || !record.runId || record.runStatus !== "completed") return record;
    if (!lookDue(`pull:${stackId}`)) return record;
    try {
      const run = await github.getWorkflowRun({
        owner: record.repo.owner,
        repo: record.repo.name,
        runId: record.runId,
      });
      const attempt = run.run_attempt ?? 1;
      const lastRun = record.lastReportRunId ?? 0;
      if (
        record.runId < lastRun ||
        (record.runId === lastRun && attempt <= (record.lastReportRunAttempt ?? 0))
      )
        return record; // already have this one
      // Only a run of our workflow, started by a dispatch, on the linked default branch, is read.
      if (
        run.head_branch !== record.repo.defaultBranch ||
        run.event !== "workflow_dispatch" ||
        (run.path !== undefined && run.path.split("@")[0] !== WORKFLOW_FILE)
      )
        return record;
      const artifacts = await github.listRunArtifacts({
        owner: record.repo.owner,
        repo: record.repo.name,
        runId: record.runId,
      });
      const wanted = `${REPORT_ARTIFACT_PREFIX}${attempt}`;
      const artifact = artifacts.find((a) => a.name === wanted && !a.expired);
      if (!artifact || artifact.sizeInBytes > MAX_REPORT_ARTIFACT_BYTES) return record;
      const zip = await github.downloadArtifact({
        owner: record.repo.owner,
        repo: record.repo.name,
        artifactId: artifact.id,
        maxBytes: MAX_REPORT_ARTIFACT_BYTES,
      });
      let entries = 0;
      let taken = false;
      const entry = unzipSync(zip, {
        filter: (file) => {
          // Every entry costs work to open, and a ZIP may repeat a name: take the first match, cap the rest.
          if (++entries > MAX_ZIP_ENTRIES) throw new Error("too many entries");
          if (taken || file.name !== REPORT_FILE || file.originalSize > MAX_REPORT_JSON_BYTES)
            return false;
          taken = true;
          return true;
        },
      })[REPORT_FILE];
      if (!entry) return record;
      const parsed = ReportPayload.safeParse(JSON.parse(strFromU8(entry)));
      if (!parsed.success) return record;
      const finished = Date.parse(run.updated_at);
      const applied = await applyReport(stackId, record, parsed.data, {
        repository: `${record.repo.owner}/${record.repo.name}`,
        runId: record.runId,
        runAttempt: attempt,
        sha: run.head_sha,
        ref: `refs/heads/${run.head_branch}`,
        ...(Number.isNaN(finished)
          ? {}
          : { at: new Date(Math.min(finished, now())).toISOString() }),
      });
      // Read and accepted: the state it holds should not sit in the repository for a day.
      await github
        .deleteArtifact({
          owner: record.repo.owner,
          repo: record.repo.name,
          artifactId: artifact.id,
        })
        .catch(() => undefined);
      return applied;
    } catch {
      return record; // not there yet, unreadable, or refused: stay as we are, and look again next time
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

  /**
   * Applies a report that has been vouched for. Runs inside the stack's lock, on the record as it is now.
   * Used for both a pushed report (evidence from its OIDC token) and a pulled one (evidence from GitHub's API).
   */
  async function applyReport(
    stackId: string,
    record: PreviewRecord,
    body: ReportPayload,
    evidence: Evidence,
  ): Promise<PreviewRecord> {
    // The evidence vouches for the run; the body must say the same thing about itself.
    const same =
      evidence.repository === `${body.repo.owner}/${body.repo.name}` &&
      String(evidence.runId) === String(body.runId) &&
      (evidence.runAttempt === undefined ||
        String(evidence.runAttempt) === String(body.runAttempt)) &&
      evidence.sha === body.sha &&
      evidence.ref === body.ref;
    if (!same) throw new StackError("Report does not match what GitHub says about the run", 400);
    if (body.stage !== record.stage) throw new StackError("Report is for a different stage", 409);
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
        stateJson = gunzipSync(new Uint8Array(Buffer.from(body.stateExportGzipBase64, "base64")), {
          maxOutputLength: MAX_STATE_BYTES,
        }).toString("utf8");
      } catch {
        throw new StackError("The state in the report could not be read", 400);
      }
    }

    const at = evidence.at ?? new Date(now()).toISOString(); // never the repository's own date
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
      await saveDevState(options.homeDir, stackId, stateFromExport(stateJson), PREVIEW_STATE_FILE);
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
    return next;
  }

  type Dispatched = {
    view: PreviewView /** False when there was nothing to ask for. */;
    asked: boolean;
  };
  const dispatch = (stackId: string, action: PreviewAction, bySweep = false) =>
    withLock(stackId, () => dispatchLocked(stackId, action, bySweep));

  async function dispatchLocked(
    stackId: string,
    action: PreviewAction,
    bySweep: boolean,
  ): Promise<Dispatched> {
    const github = need();
    const loaded = await loadPreview(options.homeDir, stackId);
    if (!loaded) throw new StackError("Link a GitHub repository to this stack first", 409);
    const existing = await refreshRecord(stackId, loaded);
    // Removed already (for instance by the repository's own expiry workflow): nothing to ask for.
    if (action === "remove" && existing.removedAt)
      return { view: previewView(existing, now()), asked: false };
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
    await github
      .dispatchWorkflow({
        owner: existing.repo.owner,
        repo: existing.repo.name,
        workflow: workflowFile,
        ref: existing.repo.defaultBranch,
        inputs: { action, stage: existing.stage },
      })
      .catch((error) => explainGitHub(error, "run workflows"));
    // Save at once, with no run bound: a stale run id from an earlier request must never carry over.
    const next: PreviewRecord = {
      repo: existing.repo,
      stage: existing.stage,
      dispatched: true,
      action,
      dispatchedAt,
      // Starting a run must not forget who made the repository: pushing and the AWS role depend on it.
      ...(existing.createdByUs ? { createdByUs: true } : {}),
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
    return { view: previewView(await settleRemove(stackId, next), now()), asked: true };
  }

  async function commitStack(
    stackId: string,
    record: PreviewRecord,
  ): Promise<{ files: number; commit: string }> {
    const github = need();
    if (!options.filesFor) throw new StackError("This server cannot commit files", 409);
    const files = await options.filesFor(stackId, record.repo.defaultBranch);
    // Every file is sent as its own request while this stack is locked. Refuse what would take for ever
    // or run into GitHub's limits.
    const bytes = Object.values(files).reduce((sum, text) => sum + text.length, 0);
    if (Object.keys(files).length > MAX_PUSH_FILES || bytes > MAX_PUSH_BYTES)
      throw new StackError(
        "This stack is too large to push from here. Commit it to the repository yourself.",
        409,
      );
    const commit = await github
      .commitFiles({
        owner: record.repo.owner,
        repo: record.repo.name,
        branch: record.repo.defaultBranch,
        message: "Update the stack from ezzo-low",
        files,
      })
      .catch((error) => explainGitHub(error, "commit files"));
    return { files: Object.keys(files).length, commit };
  }

  async function createRepositoryLocked(stackId: string, name: string) {
    const github = need();
    const existing = await loadPreview(options.homeDir, stackId);
    if (existing)
      throw new StackError(
        `This stack already has a repository (${existing.repo.owner}/${existing.repo.name}).`,
        409,
      );
    const identity = await github.createRepoForAuthenticatedUser(name, true).catch((error) => {
      if (error instanceof GitHubError && error.status === 422)
        throw new StackError(
          `A repository named "${name}" already exists on your account. Choose another name.`,
          409,
        );
      return explainGitHub(error, "create repositories");
    });
    const login = await github
      .getAuthenticatedLogin()
      .catch((error) => explainGitHub(error, "say whose token this is"));
    const record: PreviewRecord = {
      repo: {
        owner: identity.owner,
        name: identity.repo,
        id: identity.id,
        ownerId: identity.ownerId,
        defaultBranch: identity.defaultBranch ?? "main",
      },
      stage: previewStage(login),
      dispatched: false,
      action: "deploy",
      dispatchedAt: new Date(now()).toISOString(),
      createdByUs: true,
    };
    await savePreview(options.homeDir, stackId, record);
    try {
      const committed = await commitStack(stackId, record);
      return { preview: previewView(record, now()), ...committed };
    } catch (error) {
      if (error instanceof StackError)
        throw new StackError(
          `The repository ${record.repo.owner}/${record.repo.name} was created, but its files could not be committed. ${error.message} Then press "Push latest changes".`,
          error.status,
        );
      throw error;
    }
  }

  async function pushLocked(stackId: string) {
    const record = await loadPreview(options.homeDir, stackId);
    if (!record) throw new StackError("This stack has no repository yet", 409);
    if (!record.createdByUs)
      throw new StackError(
        "ezzo-low only pushes to repositories it created, so it never overwrites yours. Commit your changes there yourself.",
        409,
      );
    return { preview: previewView(record, now()), ...(await commitStack(stackId, record)) };
  }

  async function linkLocked(
    stackId: string,
    input: { owner: string; name: string; defaultBranch?: string },
  ): Promise<PreviewView> {
    const github = need();
    const identity = await github
      .getRepo({ owner: input.owner, repo: input.name })
      .catch((error) => explainGitHub(error, "read this repository"));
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
      stage: previewStage(
        await github
          .getAuthenticatedLogin()
          .catch((error) => explainGitHub(error, "say whose token this is")),
      ),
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

    /**
     * Creates a private repository for the stack, links it, and commits the project and the deploy workflows.
     * The repository is linked before the commit, so a failed commit leaves something to retry with "push".
     */
    createRepository: (stackId: string, input: { name: string }) =>
      withLock(stackId, () => createRepositoryLocked(stackId, input.name)),

    /** Commits the stack's latest files to a repository ezzo-low created. Never to one the user linked. */
    pushRepository: (stackId: string) => withLock(stackId, () => pushLocked(stackId)),

    async get(stackId: string): Promise<PreviewView | undefined> {
      const record = await loadPreview(options.homeDir, stackId);
      return record ? previewView(record, now()) : undefined;
    },

    deploy: async (stackId: string) => (await dispatch(stackId, "deploy")).view,
    remove: async (stackId: string) => (await dispatch(stackId, "remove")).view,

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
      if (!options.github()) return [];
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
          // Nothing is asked for when it is already removed (say, by the repository's own workflow).
          if ((await dispatch(id, "remove", true)).asked) acted.push(id);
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
        await applyReport(stackId, record, parsed.data, {
          repository: claims.repository ?? "",
          runId: String(claims.run_id),
          ...(claims.run_attempt !== undefined ? { runAttempt: claims.run_attempt } : {}),
          sha: claims.sha ?? "",
          ref: claims.ref ?? "",
        });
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
