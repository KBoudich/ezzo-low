import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  type DevView,
  type Identity,
  type RunKind,
  type RunSummary,
  watchRun,
} from "./api";
import { Busy } from "./Busy";
import { blockedReason } from "./run-hint";
import { Skeleton } from "./Skeleton";
import { useWorkspaceBackend } from "./workspaceBackend";

const PROFILE_KEY = "ezzo-low.awsProfile";
const MAX_RENDERED_LINES = 3000;

const KIND_LABEL: Record<RunKind, string> = {
  prepare: "Install",
  diff: "Diff",
  deploy: "Deploy",
  remove: "Remove",
  state: "Read state",
};

function rememberedProfile(): string {
  try {
    return localStorage.getItem(PROFILE_KEY) ?? "";
  } catch {
    return "";
  }
}

/**
 * Runs a stack on the developer's own AWS account, in a stage called `dev`, and shows the result.
 * Everything that matters for safety is enforced by the server too; this panel makes it visible:
 * which account, which region, which stage, and a typed confirmation before anything is changed.
 */
export function DevStage({
  stackId,
  stackName,
  region,
  ensureSaved,
  onOpenCloudPreview,
  onClose,
}: {
  stackId: string;
  stackName: string;
  region: string;
  /** Resolves once the latest edits are on disk, so a run never works from stale files. */
  ensureSaved: () => Promise<void>;
  /** Switches directly to the OIDC-backed Test in cloud panel in Cloud mode. */
  onOpenCloudPreview?: () => void;
  onClose: () => void;
}) {
  const { api, mode } = useWorkspaceBackend();
  const [profiles, setProfiles] = useState<{ cliAvailable: boolean; profiles: string[] }>();
  const [profile, setProfile] = useState(rememberedProfile);
  const [identity, setIdentity] = useState<Identity>();
  const [identityError, setIdentityError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [armRemove, setArmRemove] = useState(false);

  const [run, setRun] = useState<RunSummary>();
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [view, setView] = useState<DevView>();
  const stop = useRef<() => void>(undefined);
  const end = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);

  const confirmed = !!identity && confirm.trim() === identity.account;
  const running = run?.status === "running";
  const blocked = blockedReason({ profile, hasIdentity: !!identity, confirmed, running });

  const refreshView = useCallback(async () => {
    try {
      setView(await api.devView(stackId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api, stackId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: set up once per stack; `follow` only touches state through setters and refs
  useEffect(() => {
    mounted.current = true;
    void api
      .profiles()
      .then(setProfiles)
      .catch((err) => setError(err.message));
    void refreshView();
    // Pick up a run that was started earlier and is still going (for example before a page reload).
    void api
      .listRuns(stackId)
      .then((runs) => {
        const active = runs.find((r) => r.status === "running");
        if (active && mounted.current) follow(active.id);
      })
      .catch(() => {});
    return () => {
      mounted.current = false;
      stop.current?.();
    };
  }, [api, stackId, refreshView]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolling follows the log on purpose
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [lines]);

  /** Shows a run's log live. When a deploy or remove succeeds the server reads the state back; follow that too. */
  function follow(runId: string) {
    stop.current?.();
    setLines([]);
    stop.current = watchRun(runId, (event) => {
      if (!mounted.current) return;
      if (event.type === "backlog") {
        setRun(event.summary);
        setLines(event.lines.slice(-MAX_RENDERED_LINES));
      } else if (event.type === "line") {
        setLines((previous) => [...previous.slice(-(MAX_RENDERED_LINES - 1)), event.line]);
      } else if (event.type === "error") {
        setError(event.message);
      } else {
        setRun(event.summary);
        void afterRun(event.summary);
      }
    });
  }

  async function afterRun(summary: RunSummary) {
    if (
      summary.status === "succeeded" &&
      (summary.kind === "deploy" || summary.kind === "remove")
    ) {
      // The server reads the state back right after a deploy or remove. Look for that run, which may
      // still be going (follow it) or may already be done (just refresh the view).
      for (let attempt = 0; attempt < 12; attempt++) {
        const runs = await api.listRuns(stackId).catch(() => []);
        if (!mounted.current) return;
        const refresh = runs.find(
          (r) => r.kind === "state" && Date.parse(r.startedAt) >= Date.parse(summary.startedAt),
        );
        if (refresh?.status === "running") return follow(refresh.id);
        if (refresh) break;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    await refreshView();
  }

  async function checkAccount() {
    setChecking(true);
    setIdentity(undefined);
    setIdentityError(undefined);
    setConfirm("");
    try {
      setIdentity(await api.identity(profile));
      try {
        localStorage.setItem(PROFILE_KEY, profile);
      } catch {
        // Remembering the profile is a convenience only.
      }
    } catch (err) {
      setIdentityError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  }

  async function start(kind: RunKind) {
    setError(undefined);
    setArmRemove(false);
    try {
      await ensureSaved();
      const body =
        kind === "prepare" ? { kind } : { kind, profile, confirmAccountId: confirm.trim() };
      const started = await api.startRun(stackId, body);
      setRun(started);
      follow(started.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setError(err.message);
      else setError(err instanceof Error ? err.message : String(err));
    }
  }

  const awsButtons: { kind: RunKind; title: string }[] = [
    { kind: "diff", title: "Show what a deploy would change; changes nothing" },
    { kind: "deploy", title: "Create or update the resources in the dev stage" },
    { kind: "state", title: "Read what is deployed right now" },
  ];

  return (
    <div className="devstage">
      <div className="ds-bar">
        <button type="button" onClick={onClose}>
          ← Canvas
        </button>
        <b>Dev stage</b>
        <span className="pill">{stackName}</span>
        <span className="pill">stage: dev</span>
        <span className="pill">region: {region}</span>
      </div>

      <aside className="ds-side">
        {mode === "cloud" ? (
          <>
            <section>
              <h3>Ezzo Cloud Dev Stage</h3>
              <div className="identity" role="status">
                <b>Browser deploys use GitHub Actions / GitLab CI with OIDC</b>
                <span className="sub">
                  Ezzo Cloud never asks for raw AWS access keys in the browser. Use{" "}
                  <b>Test in cloud</b> to create/link a repo and run OIDC-authenticated SST previews
                  with automatic 24-hour teardown.
                </span>
                {onOpenCloudPreview && (
                  <button
                    type="button"
                    className="primary"
                    style={{ marginTop: 10 }}
                    onClick={onOpenCloudPreview}
                  >
                    Open Test in cloud →
                  </button>
                )}
              </div>
            </section>
            <section>
              <h3>Local laptop dev stage</h3>
              <p className="sub">
                To deploy a personal <code>dev</code> stage directly from your local AWS profile
                with pinned-account and stage-lease guardrails:
              </p>
              <pre
                className="wb-console-body"
                style={{ borderRadius: 6, border: "1px solid var(--line)" }}
              >
                npx ezzo connect --stack {stackId}
              </pre>
            </section>
          </>
        ) : (
          <>
            <section>
              <h3>1 · Which AWS account?</h3>
              {profiles && !profiles.cliAvailable && (
                <div className="error">
                  The AWS CLI was not found. Install it and sign in, then reopen this panel.
                </div>
              )}
              <label className="field">
                <span>AWS profile</span>
                <select
                  aria-label="AWS profile"
                  value={profile}
                  onChange={(e) => {
                    setProfile(e.target.value);
                    setIdentity(undefined);
                    setConfirm("");
                  }}
                >
                  <option value="">Choose a profile</option>
                  {profiles?.profiles.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={!profile || checking}
                onClick={() => void checkAccount()}
              >
                {checking ? "Asking AWS…" : "Check account"}
              </button>
              {identityError && <div className="error">{identityError}</div>}
              {identity && (
                <div className="identity">
                  <div>
                    Account <b>{identity.account}</b>
                  </div>
                  <div className="sub break">{identity.arn}</div>
                  <label className="field stacked">
                    <span>Type the account id to allow changes</span>
                    <input
                      type="text"
                      aria-label="Confirm account id"
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder={identity.account}
                      value={confirm}
                      onChange={(e) => setConfirm(e.target.value)}
                    />
                  </label>
                  {confirm && !confirmed && (
                    <div className="sub">Does not match the account above.</div>
                  )}
                  {confirmed && (
                    <div className="ok">Confirmed. Changes will go to this account only.</div>
                  )}
                </div>
              )}
            </section>

            <section>
              <h3>2 · Run</h3>
              <div className="actions">
                <button
                  type="button"
                  disabled={running}
                  onClick={() => void start("prepare")}
                  title="Install dependencies and SST's type files; needs no AWS"
                >
                  Install
                </button>
                {awsButtons.map(({ kind, title }) => (
                  <button
                    key={kind}
                    type="button"
                    className={kind === "deploy" ? "primary" : ""}
                    disabled={!confirmed || running}
                    title={title}
                    onClick={() => void start(kind)}
                  >
                    {KIND_LABEL[kind]}
                  </button>
                ))}
                {armRemove ? (
                  <span className="confirm">
                    Delete the dev resources?
                    <button
                      type="button"
                      className="danger"
                      disabled={!confirmed || running}
                      onClick={() => void start("remove")}
                    >
                      Yes, remove
                    </button>
                    <button type="button" onClick={() => setArmRemove(false)}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={!confirmed || running}
                    onClick={() => setArmRemove(true)}
                    title="Delete everything this stack created in dev"
                  >
                    Remove
                  </button>
                )}
              </div>
              {blocked && <p className="sub blocked-why">{blocked}</p>}
              <p className="sub fine">
                Deploy creates real resources in the account above, in a stage called dev, and the
                first deploy also sets up SST's own bucket there. Your cloud account is billed for
                them while they exist. Remove deletes what Deploy created.
              </p>
              {running && (
                <button
                  type="button"
                  className="danger"
                  onClick={() => run && void api.cancelRun(run.id)}
                >
                  Cancel the running {run && KIND_LABEL[run.kind].toLowerCase()}
                </button>
              )}
              {error && <div className="error">{error}</div>}
            </section>
          </>
        )}

        <section>
          <h3>{mode === "cloud" ? "What is on dev" : "3 · What is on dev"}</h3>
          {!view ? (
            <div
              style={{ display: "grid", gap: 8, padding: "4px 0" }}
              role="status"
              aria-label="Loading dev stage status"
            >
              <Skeleton width="48%" height={12} />
              <Skeleton width="82%" height={14} />
              <Skeleton width="66%" height={14} />
            </div>
          ) : !view.deployed ? (
            <div className="sub">{view.note ?? "Nothing is deployed to dev."}</div>
          ) : (
            <>
              <div className="sub">
                Read {view.fetchedAt ? new Date(view.fetchedAt).toLocaleTimeString() : ""}
              </div>
              {view.urls.length > 0 && (
                <ul className="urls">
                  {view.urls.map((u) => (
                    <li key={u.url}>
                      <span className="sub">{u.label}</span>
                      <a href={u.url} target="_blank" rel="noreferrer noopener">
                        {u.url}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              <ul className="resources">
                {view.resources.map((r) => (
                  <li key={`${r.type}:${r.name}`}>
                    <b>{r.name}</b> <span className="sub">{r.type.replace(/^sst:/, "")}</span>
                  </li>
                ))}
              </ul>
              {view.drift &&
                (view.drift.missingFromState.length > 0 ||
                  view.drift.unexpectedInState.length > 0) && (
                  <div className="drift">
                    {view.drift.missingFromState.length > 0 && (
                      <div>
                        On the canvas but not deployed:{" "}
                        {view.drift.missingFromState.map((d) => d.name).join(", ")}. Deploy to
                        create them.
                      </div>
                    )}
                    {view.drift.unexpectedInState.length > 0 && (
                      <div>
                        Deployed but not on the canvas:{" "}
                        {view.drift.unexpectedInState.map((d) => d.name).join(", ")}. Deploy to
                        remove them.
                      </div>
                    )}
                  </div>
                )}
            </>
          )}
        </section>
      </aside>

      <div className="ds-log">
        <div className="bar">
          <span>
            {run?.status === "running" ? (
              <Busy label={`${KIND_LABEL[run.kind]} running`} since={Date.parse(run.startedAt)} />
            ) : run ? (
              `${KIND_LABEL[run.kind]} · ${run.status}${run.exitCode !== undefined ? ` (exit ${run.exitCode})` : ""}`
            ) : (
              "No run yet"
            )}
          </span>
          <span>{run ? new Date(run.startedAt).toLocaleTimeString() : ""}</span>
        </div>
        <pre role="log" aria-label="Run log">
          {lines.length === 0
            ? mode === "cloud"
              ? "Use Test in cloud to run OIDC-authenticated previews via GitHub Actions / GitLab CI, or run `npx ezzo connect` locally."
              : "Choose an account, confirm it, then Diff to preview or Deploy to create the dev stage."
            : lines.join("\n")}
          <div ref={end} />
        </pre>
      </div>
    </div>
  );
}
