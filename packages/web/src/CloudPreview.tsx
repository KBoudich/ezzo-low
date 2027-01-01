import { credentialsFor, PROVIDER_REGISTRY, type RegistryProvider } from "@ezzo-low/catalog";
import type { Graph } from "@ezzo-low/graph";
import { cloudflareTokenPlan } from "@ezzo-low/trust";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AwsRoleStatus, GithubStatus, PreviewPhase, PreviewState } from "./api";
import { AwsAccess, CreateRepository, PushLatest } from "./CloudSetup";
import { LogsPanel } from "./LogsPanel";
import { Skeleton } from "./Skeleton";
import { sealGitHubSecret } from "./sealSecret";
import { Button } from "./ui/Button";
import { useWorkspaceBackend } from "./workspaceBackend";

const PHASE_LABEL: Record<PreviewPhase, string> = {
  ready: "Ready to deploy",
  unconfirmed: "Unconfirmed",
  starting: "Starting",
  deploying: "Deploying",
  deployed: "Deployed",
  removing: "Removing",
  removed: "Removed",
  failed: "Failed",
};
const BUSY: PreviewPhase[] = ["starting", "deploying", "removing"];

/** Opens GitHub's token page with the name, expiry and the one permission we need already filled in. */
const TOKEN_PAGE =
  "https://github.com/settings/personal-access-tokens/new?name=ezzo-low&description=ezzo-low+Test+in+cloud&expires_in=30&actions=write&administration=write&contents=write&workflows=write&actions_variables=write";

/** Connects GitHub: one link to create the token, one box to paste it. The server keeps it on this machine. */
function ConnectGitHub({ onConnected }: { onConnected: () => void }) {
  const { api } = useWorkspaceBackend();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div className="token-help">
      <b>Connect GitHub</b>
      <ol>
        <li>
          <a href={TOKEN_PAGE} target="_blank" rel="noreferrer noopener">
            Open GitHub to create a token
          </a>
          . It is already filled in. Under <b>Repository access</b> choose <b>All repositories</b>{" "}
          (a new repository cannot be picked before it exists), check that <b>Actions</b>,{" "}
          <b>Administration</b>, <b>Contents</b>, <b>Workflows</b> and <b>Variables</b> all say{" "}
          <b>Read and write</b>, then click <b>Generate token</b>.
        </li>
        <li>Copy the token GitHub shows you and paste it here.</li>
      </ol>
      <form
        className="actions"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(undefined);
          api
            .connectGithub(token)
            .then(() => {
              setToken("");
              onConnected();
            })
            .catch((err) => setError(err instanceof Error ? err.message : String(err)))
            .finally(() => setBusy(false));
        }}
      >
        <input
          type="password"
          aria-label="GitHub token"
          autoComplete="off"
          placeholder="Paste the token (github_pat_…)"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <button type="submit" className="primary" disabled={busy || token.trim().length === 0}>
          {busy ? "Checking…" : "Connect"}
        </button>
      </form>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <span className="sub">
        This token can change your repositories, so it is kept on this computer only and sent only
        to GitHub. Once your repository exists you can narrow it on GitHub (Settings, Developer
        settings, your token, Repository access) to just that one. If GitHub did not tick Workflows
        or Variables for you, tick them.
      </span>
    </div>
  );
}

/**
 * Tests a stack for real before it goes to production: GitHub Actions in the user's own repository
 * deploys a `preview-<you>` stage to their own AWS account. This panel starts it, follows it, and shows
 * the default URLs AWS gives, so no domain is needed.
 */
/** `AWS, Cloudflare and Vercel`. */
const list = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * How to give the deploy the credentials of the providers that need secrets (Cloudflare, Vercel, ...): each one's own
 * steps from the registry, then the shared ones. Nothing for a stack with only AWS (it has its own step) or providers
 * that need no credentials.
 */
export function ProviderAccess({
  providers,
  stackId,
  stackName,
  graph,
  repo,
}: {
  providers: RegistryProvider[];
  stackId?: string;
  stackName?: string;
  graph?: Graph;
  repo?: { owner: string; name: string };
}) {
  const { api, mode } = useWorkspaceBackend();
  const [cfAccountId, setCfAccountId] = useState("");
  const [savedCfId, setSavedCfId] = useState<string | null>(null);
  const [repoCfId, setRepoCfId] = useState<string | null>(null);
  const [repoHasCfToken, setRepoHasCfToken] = useState(false);
  const [cfTokenInput, setCfTokenInput] = useState("");
  const [cfTokenEditing, setCfTokenEditing] = useState(false);
  const [cfTokenSaving, setCfTokenSaving] = useState(false);
  const [cfTokenError, setCfTokenError] = useState<string>();
  const [gitProvider, setGitProvider] = useState<"github" | "gitlab">("github");
  const [cfSaving, setCfSaving] = useState(false);
  const [cfError, setCfError] = useState<string>();
  const repoFullName = repo ? `${repo.owner}/${repo.name}` : "";
  const usesCloudflare = providers.includes("cloudflare");
  const effectiveCfAccountId = (repoCfId || savedCfId || cfAccountId).trim();
  const cfPlan = useMemo(
    () =>
      usesCloudflare && graph
        ? cloudflareTokenPlan(graph, {
            stackName,
            ...(effectiveCfAccountId ? { accountId: effectiveCfAccountId } : {}),
          })
        : undefined,
    [usesCloudflare, graph, stackName, effectiveCfAccountId],
  );

  useEffect(() => {
    if (mode !== "cloud" || !usesCloudflare || !stackId || !api.cloudAccess) return;
    void api
      .cloudAccess(stackId, { ...(repoFullName ? { repoFullName } : {}) })
      .then((info) => {
        if (info.provider) setGitProvider(info.provider);
        setSavedCfId(info.cloudflareAccountId);
        setRepoCfId(info.repoCloudflareAccountId);
        setRepoHasCfToken(!!info.repoHasCloudflareToken);
        if (info.cloudflareAccountId) setCfAccountId(info.cloudflareAccountId);
        const activeCfId = info.repoCloudflareAccountId ?? info.cloudflareAccountId;
        if (activeCfId) {
          try {
            sessionStorage.setItem("ezzo-logs.cfAccountId", activeCfId);
            localStorage.setItem("ezzo-logs.cfAccountId", activeCfId);
          } catch {}
        }
      })
      .catch(() => {});
  }, [api, mode, usesCloudflare, stackId, repoFullName]);

  const secretProviders = providers
    .map((p) => PROVIDER_REGISTRY[p])
    .filter((p) => p.auth === "secrets");
  const secrets = credentialsFor(providers);
  if (secretProviders.length === 0) return null;
  const labels = secretProviders.map((p) => p.label);
  // With AWS the deploy job is not in a GitHub environment: the AWS role the designer makes trusts the default
  // branch, not environments. So the secrets are repository secrets, and a production deploy is not held for approval.
  const environments = !providers.includes("aws");
  const gitLabel = gitProvider === "gitlab" ? "GitLab" : "GitHub";
  const secretsUrl = repo
    ? gitProvider === "gitlab"
      ? `https://gitlab.com/${repo.owner}/${repo.name}/-/settings/ci_cd`
      : `https://github.com/${repo.owner}/${repo.name}/settings/secrets/actions/new`
    : undefined;

  const saveCfAccount = async () => {
    if (!api.saveCloudAccess || !stackId || !repoFullName) return;
    const trimmed = cfAccountId.trim();
    if (!/^[a-f0-9]{32}$/i.test(trimmed)) {
      setCfError("Cloudflare Account ID must be a 32-character hex string.");
      return;
    }
    setCfSaving(true);
    setCfError(undefined);
    try {
      const updated = await api.saveCloudAccess(stackId, {
        repoFullName,
        cloudflareAccountId: trimmed,
      });
      setSavedCfId(updated.cloudflareAccountId);
      setRepoCfId(updated.repoCloudflareAccountId);
    } catch (err) {
      setCfError(err instanceof Error ? err.message : String(err));
    } finally {
      setCfSaving(false);
    }
  };

  const saveSealedCfToken = async () => {
    if (
      !api.getGitHubSecretPublicKey ||
      !api.putGitHubEncryptedSecret ||
      !stackId ||
      !repoFullName
    ) {
      return;
    }
    const raw = cfTokenInput.trim();
    if (raw.length < 16) {
      setCfTokenError("Paste the Cloudflare API token you generated above.");
      return;
    }
    setCfTokenSaving(true);
    setCfTokenError(undefined);
    try {
      const pub = await api.getGitHubSecretPublicKey(stackId, repoFullName);
      const encryptedValue = sealGitHubSecret(raw, pub.key);
      await api.putGitHubEncryptedSecret(stackId, {
        repoFullName,
        name: "CLOUDFLARE_API_TOKEN",
        encryptedValue,
        keyId: pub.keyId,
      });
      // Reuse the same token in the Logs tab for this browser session (never stored on Ezzo servers).
      try {
        sessionStorage.setItem("ezzo-logs.cfToken", raw);
        if (repoCfId) {
          sessionStorage.setItem("ezzo-logs.cfAccountId", repoCfId);
          localStorage.setItem("ezzo-logs.cfAccountId", repoCfId);
        }
      } catch {}
      setCfTokenInput("");
      setCfTokenEditing(false);
      setRepoHasCfToken(true);
    } catch (err) {
      setCfTokenError(err instanceof Error ? err.message : String(err));
    } finally {
      setCfTokenSaving(false);
    }
  };

  return (
    <section>
      <h3>
        {providers.includes("aws") ? "2b" : "2"} · Give {gitLabel} access to {list(labels)}
      </h3>
      <div className="sub">
        {secretProviders.length > 1 ? "These cannot" : `${labels[0]} cannot`} sign {gitLabel} in
        without a secret, so a deploy uses credentials that you create once. They are kept as
        secrets of the repository
        {environments && (
          <>
            , in the environments <b>preview</b> and <b>production</b>
          </>
        )}
        , and only the steps that run SST can read them. This app never sees your API token.
      </div>
      {cfPlan && (
        <div className="setup-form" style={{ marginTop: 8, marginBottom: 10 }}>
          <div className="identity">
            <b>Exact least-privilege permissions for this stack</b>
            <ul className="resources" style={{ margin: "4px 0 6px" }}>
              {cfPlan.permissions.map((perm) => (
                <li key={perm.key}>
                  <b>{perm.label}</b>{" "}
                  <span className="sub">
                    — {perm.reason} ({perm.components.join(", ")})
                  </span>
                </li>
              ))}
            </ul>
            <div className="actions">
              <a
                href={cfPlan.userTokenUrl}
                target="_blank"
                rel="noreferrer noopener"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: "5px 12px",
                  borderRadius: 6,
                  textDecoration: "none",
                  background: "var(--accent)",
                  color: "var(--bg)",
                  fontWeight: 600,
                }}
              >
                Create Scoped Token in Cloudflare →
              </a>
            </div>
            <span className="sub" style={{ marginTop: 4 }}>
              Opens Cloudflare with these exact permissions pre-selected (click{" "}
              <b>Continue to summary</b> → <b>Create Token</b>).{" "}
              <a href={cfPlan.accountTokenUrl} target="_blank" rel="noreferrer noopener">
                Prefer an Account-Owned Service Token (Superadmin)?
              </a>
            </span>
          </div>
        </div>
      )}
      {mode === "cloud" && usesCloudflare && repoFullName && (
        <div className="setup-form" style={{ marginTop: 8, marginBottom: 8 }}>
          {repoCfId ? (
            <div className="identity" role="status">
              <b>Cloudflare Account ID configured in {gitLabel}</b>
              <span className="sub break">
                <code>CLOUDFLARE_DEFAULT_ACCOUNT_ID = {repoCfId}</code> (reused across future
                stacks)
              </span>
            </div>
          ) : (
            <form
              className="setup-form"
              onSubmit={(e) => {
                e.preventDefault();
                void saveCfAccount();
              }}
            >
              <label className="field stacked">
                <span>Cloudflare Account ID (32-char hex — saved to {gitLabel} automatically)</span>
                <input
                  type="text"
                  value={cfAccountId}
                  placeholder={savedCfId ?? "32-character hex account ID from Cloudflare dashboard"}
                  onChange={(e) => setCfAccountId(e.target.value)}
                />
              </label>
              <button type="submit" className="primary" disabled={cfSaving || !cfAccountId.trim()}>
                {cfSaving
                  ? `Saving to ${gitLabel}…`
                  : `Save & set CLOUDFLARE_DEFAULT_ACCOUNT_ID in ${gitLabel}`}
              </button>
              {cfError && (
                <div className="error" role="alert">
                  {cfError}
                </div>
              )}
            </form>
          )}
          {gitProvider === "github" &&
            api.getGitHubSecretPublicKey &&
            api.putGitHubEncryptedSecret &&
            (repoHasCfToken && !cfTokenEditing ? (
              <div className="identity" role="status">
                <b>CLOUDFLARE_API_TOKEN is configured in GitHub</b>
                <span className="sub">
                  Stored as an encrypted GitHub Actions repository secret.
                </span>
                <div className="actions">
                  <button type="button" onClick={() => setCfTokenEditing(true)}>
                    Rotate token
                  </button>
                </div>
              </div>
            ) : (
              <form
                className="setup-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveSealedCfToken();
                }}
              >
                <label className="field stacked">
                  <span>
                    CLOUDFLARE_API_TOKEN (encrypted in your browser with GitHub&apos;s public key)
                  </span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={cfTokenInput}
                    placeholder="Paste scoped Cloudflare API token (cfat_… or cfut_…)"
                    onChange={(e) => setCfTokenInput(e.target.value)}
                  />
                </label>
                <div className="actions">
                  <button
                    type="submit"
                    className="primary"
                    disabled={cfTokenSaving || !cfTokenInput.trim()}
                  >
                    {cfTokenSaving
                      ? "Encrypting & saving…"
                      : "Encrypt & save CLOUDFLARE_API_TOKEN to GitHub"}
                  </button>
                  {cfTokenEditing && (
                    <button type="button" onClick={() => setCfTokenEditing(false)}>
                      Cancel
                    </button>
                  )}
                </div>
                <span className="sub">
                  Zero-knowledge: sealed in your browser using NaCl Curve25519 against your
                  repository&apos;s public key. Ezzo servers only forward ciphertext that only
                  GitHub Actions can decrypt.
                </span>
                {cfTokenError && (
                  <div className="error" role="alert">
                    {cfTokenError}
                  </div>
                )}
              </form>
            ))}
        </div>
      )}
      <ol className="steps">
        {secretProviders.flatMap((p) =>
          p.setup.map((text) => (
            <li key={`${p.name}:${text}`}>
              {secretProviders.length > 1 && <b>{p.label}: </b>}
              {text}
              {p.name === "cloudflare" && text.includes("API token") && (
                <>
                  {" "}
                  <a
                    href="https://dash.cloudflare.com/profile/api-tokens"
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    Open Cloudflare API Tokens →
                  </a>
                </>
              )}
            </li>
          )),
        )}
        {mode === "cloud" && secretsUrl ? (
          <li>
            Open{" "}
            <a href={secretsUrl} target="_blank" rel="noreferrer noopener">
              {gitProvider === "gitlab"
                ? "GitLab CI/CD Variables →"
                : "GitHub Repository Secrets →"}
            </a>{" "}
            and add <code>CLOUDFLARE_API_TOKEN</code>
            {gitProvider === "gitlab" ? " (masked)" : ""}
            {!repoCfId ? (
              <>
                {" "}
                (and <code>CLOUDFLARE_DEFAULT_ACCOUNT_ID</code> if you didn&apos;t set it above)
              </>
            ) : (
              ""
            )}
            .
          </li>
        ) : environments ? (
          <li>
            In the repository's Settings, Environments, create <b>preview</b> and <b>production</b>.
            Add the required reviewers to <b>production</b> so a production deploy waits for an
            approval.
          </li>
        ) : (
          <li>
            In the repository's Settings, Secrets and variables, Actions, add them as repository
            secrets. They are not environment secrets because the AWS role this app makes trusts the
            main branch, not environments, so a production deploy is not held for an approval.
            Making it do that means changing the role's trust, which is your decision.
          </li>
        )}
        {!(mode === "cloud" && secretsUrl) && (
          <li>
            {environments ? "In each environment add " : "Add "}
            {secrets.length > 1 ? "the secrets " : "the secret "}
            {secrets.map((name, i) => (
              <span key={name}>
                {i > 0 && (i === secrets.length - 1 ? " and " : ", ")}
                <code>{name}</code>
              </span>
            ))}
            .
          </li>
        )}
      </ol>
      <div className="sub" role="note">
        This app cannot read secrets, so it cannot tell you whether they are set. A deploy without
        them stops at its first step and says which ones are missing. Pull requests from forks never
        get them.
      </div>
    </section>
  );
}

export function CloudPreview({
  stackId,
  stackName,
  region,
  providers,
  graph,
  ensureSaved,
  onAskAssistant,
  onClose,
}: {
  stackId: string;
  stackName: string;
  region: string;
  /** The providers the stack deploys with, which decides what has to be set up first. */
  providers: RegistryProvider[];
  graph?: Graph;
  ensureSaved: () => Promise<void>;
  /** Hands a failed CI deploy log directly to the AI Assistant to diagnose and propose fixes. */
  onAskAssistant?: (prompt: string) => void;
  onClose: () => void;
}) {
  const { api, authorizeGitRepo } = useWorkspaceBackend();
  const [state, setState] = useState<PreviewState>();
  const [github, setGithub] = useState<GithubStatus>();
  const [role, setRole] = useState<AwsRoleStatus>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [needsReauthProvider, setNeedsReauthProvider] = useState<"github" | "gitlab">();
  const [owner, setOwner] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [activeAction, setActiveAction] = useState<"deploy" | "remove" | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [rightTab, setRightTab] = useState<"preview" | "logs" | "ci" | "guide">("preview");
  const [selectedUrl, setSelectedUrl] = useState("");
  const [iframeKey, setIframeKey] = useState(0);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [ciLog, setCiLog] = useState<string | null>(null);
  const [ciLogLoading, setCiLogLoading] = useState(false);
  const [ciLogError, setCiLogError] = useState<string | null>(null);

  // Surface OAuth return state (success or cancelled/denied) without disrupting the active session.
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const oauthErr = url.searchParams.get("git_oauth_error") ?? url.searchParams.get("error");
      const reconnected = url.searchParams.get("git_reconnected");
      const hasCloud = url.searchParams.has("cloud");
      if (oauthErr) {
        setError(
          oauthErr === "access_denied"
            ? "Repository authorization was cancelled or denied. Your workspace session is still active — authorize anytime when you are ready to connect, push, or deploy."
            : `Repository authorization did not complete (${oauthErr}). Your workspace session is still active.`,
        );
      } else if (reconnected) {
        setNotice(
          `${reconnected === "gitlab" ? "GitLab" : "GitHub"} reconnected with repository & workflow permissions.`,
        );
      }
      if (oauthErr || reconnected || hasCloud) {
        url.searchParams.delete("cloud");
        url.searchParams.delete("git_reconnected");
        url.searchParams.delete("git_oauth_error");
        url.searchParams.delete("error");
        url.searchParams.delete("error_description");
        window.history.replaceState({}, "", url.toString());
      }
    } catch {
      // ignore in non-browser test environments
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const [next, status] = await Promise.all([api.preview(stackId), api.github()]);
      setState(next);
      setGithub(status);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api, stackId]);

  useEffect(() => {
    void load();
  }, [load]);

  // While a run is going, ask again every few seconds.
  const phase = state?.preview?.phase;
  useEffect(() => {
    if (!phase || !BUSY.includes(phase)) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [phase, load]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    setNeedsReauthProvider(undefined);
    try {
      await work();
      await load();
    } catch (err) {
      const e = err as Error & { code?: string; provider?: "github" | "gitlab" };
      if (e?.code === "GIT_SCOPE_REQUIRED" || e?.code === "GIT_TOKEN_REVOKED") {
        setNeedsReauthProvider(e.provider ?? github?.provider ?? "github");
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const preview = state?.preview;
  const warnings = state?.warnings ?? [];
  const working = busy || (phase !== undefined && BUSY.includes(phase));
  const offline = !!state && !state.connected;
  // A repository ezzo-low created has no AWS role until step 2 is done, so a deploy could only fail.
  const usesAws = providers.includes("aws");
  // The providers that sign in with secrets get a pill; those that need an account are named before a deploy.
  const secretProviders = providers
    .map((p) => PROVIDER_REGISTRY[p])
    .filter((p) => p.auth === "secrets");
  const accounts = providers.map((p) => PROVIDER_REGISTRY[p]).filter((p) => p.auth !== "none");
  const needsRole = usesAws && !!preview?.createdByUs && role?.state !== "done";
  const canDeploy =
    !!preview && !offline && !working && !needsRole && (warnings.length === 0 || understood);

  const diagnoseFailureWithAi = async () => {
    if (!onAskAssistant || !preview) return;
    setDiagnosing(true);
    setError(undefined);
    try {
      const repoFullName = `${preview.repo.owner}/${preview.repo.name}`;
      const logData = api.getDeployRunLogs
        ? await api
            .getDeployRunLogs(stackId, {
              repoFullName,
              branch: preview.repo.defaultBranch,
            })
            .catch(() => ({ logs: "", runUrl: preview.runUrl, jobName: undefined }))
        : { logs: "", runUrl: preview.runUrl, jobName: undefined };
      const runRef = logData.runUrl || preview.runUrl || repoFullName;
      const logSection = logData.logs?.trim()
        ? `\n\nCI error output${logData.jobName ? ` (job: ${logData.jobName})` : ""}:\n\`\`\`text\n${logData.logs.trim()}\n\`\`\``
        : "\n\n(Could not fetch the raw CI log automatically — inspect the stack files, handlers, and SST config for deploy issues.)";
      const prompt = `My preview deploy for "${stackName}" failed in CI (${runRef}). Read the CI error output below, identify the exact root cause (in infra/app.ts, a handler/Worker/DurableObject file, Dockerfile, package.json, or cloud permissions), explain it clearly, and propose the exact fix.${logSection}`;
      onAskAssistant(prompt);
    } finally {
      setDiagnosing(false);
    }
  };

  return (
    <div className="devstage">
      <div className="ds-bar">
        <button type="button" onClick={onClose}>
          ← Canvas
        </button>
        <b>Test in cloud</b>
        <span className="pill">{stackName}</span>
        {preview && <span className="pill">stage: {preview.stage}</span>}
        {usesAws && <span className="pill">region: {region}</span>}
        {secretProviders.map((p) => (
          <span className="pill" key={p.name}>
            {p.label}
          </span>
        ))}
      </div>

      <aside className="ds-side">
        {notice && (
          <div
            role="status"
            style={{
              padding: "8px 10px",
              borderRadius: 6,
              border: "1px solid var(--ok)",
              background: "color-mix(in srgb, var(--ok) 12%, transparent)",
              fontSize: 12,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(undefined)}
              aria-label="Dismiss notification"
              style={{ padding: "2px 6px", fontSize: 11 }}
            >
              ×
            </button>
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            <div>{error}</div>
            {needsReauthProvider && authorizeGitRepo && (
              <div className="actions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void act(() => authorizeGitRepo(needsReauthProvider))}
                >
                  Authorize {needsReauthProvider === "gitlab" ? "GitLab" : "GitHub"} repository
                  access
                </button>
              </div>
            )}
          </div>
        )}

        <section>
          <h3>{github?.provider === "gitlab" ? "GitLab" : "GitHub"}</h3>
          {github?.connected && !github.problem ? (
            <div className="identity">
              <b>
                Connected
                {github.login
                  ? github.login.includes(" ")
                    ? ` · ${github.login}`
                    : ` as @${github.login}`
                  : ""}
              </b>
              {github.source === "saved" && !authorizeGitRepo ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(() => api.disconnectGithub())}
                >
                  Disconnect
                </button>
              ) : authorizeGitRepo ? (
                <>
                  <span className="sub">
                    Repository &amp; workflow permissions granted via OAuth.
                  </span>
                  <div className="actions" style={{ marginTop: 6 }}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void act(() => authorizeGitRepo(github?.provider))}
                    >
                      Reconnect {github?.provider === "gitlab" ? "GitLab" : "GitHub"}
                    </button>
                  </div>
                </>
              ) : (
                <span className="sub">The token comes from the EZZO_LOW_GITHUB_TOKEN setting.</span>
              )}
            </div>
          ) : authorizeGitRepo ? (
            <div className="identity">
              <b>
                {github?.login
                  ? `Signed in · ${github.login} (identity only)`
                  : "Repository access not authorized"}
              </b>
              <span className="sub">
                Your initial sign-in only requested identity permissions. To connect, create, or
                push a repository and run deployment workflows, explicitly authorize{" "}
                <code>
                  {(
                    github?.requiredScopes ??
                    (github?.provider === "gitlab" ? ["api"] : ["repo", "workflow"])
                  ).join(", ")}
                </code>{" "}
                access.
              </span>
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void act(() => authorizeGitRepo(github?.provider))}
                >
                  {busy
                    ? "Redirecting…"
                    : `Authorize ${github?.provider === "gitlab" ? "GitLab" : "GitHub"} repository access`}
                </button>
              </div>
            </div>
          ) : (
            <>
              {github?.problem && (
                <div className="error" role="alert">
                  {github.problem} Paste a new token below.
                </div>
              )}
              {github && github.source !== "env" && (
                <ConnectGitHub onConnected={() => void load()} />
              )}
            </>
          )}
        </section>

        <section>
          <h3>1 · Repository</h3>
          {preview ? (
            <>
              <div className="identity">
                <b className="break">
                  {preview.repo.owner}/{preview.repo.name}
                </b>
                <span className="sub">
                  Deploys from the {preview.repo.defaultBranch} branch with that repository's own
                  GitHub Actions{usesAws ? " and AWS role" : ""}.
                </span>
                {state && !state.connected && (
                  <span className="sub">
                    GitHub is not connected, so nothing can be deployed or removed from here.
                  </span>
                )}
              </div>
              {preview.createdByUs && (
                <PushLatest
                  stackId={stackId}
                  ensureSaved={ensureSaved}
                  disabled={offline}
                  defaultRunner={preview.runner}
                  provider={github?.provider}
                />
              )}
            </>
          ) : state && !state.connected ? (
            <div className="sub">Connect GitHub first, above.</div>
          ) : (
            <>
              <CreateRepository
                stackId={stackId}
                defaultName={stackName}
                provider={github?.provider}
                onDone={() => void load()}
              />
              <details className="setup-alt">
                <summary>I already have a repository</summary>
                <form
                  className="actions"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(() => api.linkPreview(stackId, owner.trim(), name.trim()));
                  }}
                >
                  <label className="field stacked">
                    <span>Owner</span>
                    <input
                      type="text"
                      value={owner}
                      placeholder="your GitHub login or organisation"
                      onChange={(e) => setOwner(e.target.value)}
                    />
                  </label>
                  <label className="field stacked">
                    <span>Repository</span>
                    <input
                      type="text"
                      value={name}
                      placeholder="the repository created for this stack"
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                  <button type="submit" disabled={busy || !owner.trim() || !name.trim()}>
                    Link repository
                  </button>
                </form>
                <span className="sub">
                  Its workflow files and the AWS_ROLE_ARN variable are then yours to set up (see the
                  README).
                </span>
              </details>
            </>
          )}
        </section>

        {usesAws && preview?.createdByUs && (
          <section>
            <h3>2 · Give GitHub access to AWS</h3>
            <AwsAccess
              stackId={stackId}
              branch={preview.repo.defaultBranch}
              region={region}
              repo={preview.repo}
              onStatus={setRole}
            />
          </section>
        )}

        {preview && (
          <ProviderAccess
            providers={providers}
            stackId={stackId}
            stackName={stackName}
            graph={graph}
            repo={preview.repo}
          />
        )}

        {preview && (
          <section>
            <h3>{preview.createdByUs ? "3" : "2"} · Before you deploy</h3>
            <div className="sub">
              This creates real resources in your {list(accounts.map((p) => p.label))}{" "}
              {accounts.length > 1 ? "accounts" : "account"} and keeps them for 24 hours, then
              removes them. You can remove them sooner below.
            </div>
            {state?.previewCost && state.previewCost.idleMonthlyUsd > 0 && (
              <div className="sub" role="status">
                Estimated 24h preview cost: <b>~${state.previewCost.estimated24hUsd.toFixed(2)}</b>{" "}
                (if left running 30 days: ~${state.previewCost.idleMonthlyUsd.toFixed(2)}/mo).
              </div>
            )}
            {warnings.length > 0 && (
              <div className="drift" role="note">
                <b>These can cost money while nothing uses them:</b>
                {warnings.map((w) => (
                  <div key={`${w.kind}:${w.name}`}>
                    {w.name}: {w.reason}
                  </div>
                ))}
                <label>
                  <input
                    type="checkbox"
                    checked={understood}
                    onChange={(e) => setUnderstood(e.target.checked)}
                  />{" "}
                  I understand and want to deploy anyway
                </label>
              </div>
            )}
            {needsRole && (
              <div className="sub" role="note">
                Create the AWS role in step 2 first; until then a deploy has nothing to sign in
                with.
              </div>
            )}
            <div className="actions">
              <Button
                variant="primary"
                disabled={!canDeploy}
                onClick={() => {
                  setActiveAction("deploy");
                  void act(async () => {
                    try {
                      await ensureSaved();
                      await api.runPreview(stackId, "deploy");
                    } finally {
                      setActiveAction(null);
                    }
                  });
                }}
              >
                {activeAction === "deploy" || phase === "starting" || phase === "deploying"
                  ? "Deploying…"
                  : phase === "deployed" || phase === "unconfirmed" || phase === "failed"
                    ? "Redeploy preview"
                    : "Deploy preview"}
              </Button>
              <Button
                disabled={offline || working || phase === "ready" || phase === "removed"}
                onClick={() => {
                  setActiveAction("remove");
                  void act(async () => {
                    try {
                      await api.runPreview(stackId, "remove");
                    } finally {
                      setActiveAction(null);
                    }
                  });
                }}
              >
                {activeAction === "remove" || phase === "removing" ? "Removing…" : "Remove"}
              </Button>
            </div>
            {(working || (phase && BUSY.includes(phase))) && (
              <div className="cp-inline-skeleton" aria-hidden="true">
                <Skeleton width="100%" height={8} />
                <Skeleton width="72%" height={8} />
              </div>
            )}
            <div className="sub">
              Deploys the saved version of the stack from the repository's{" "}
              {preview.repo.defaultBranch} branch. Commit your latest changes there first.
            </div>
          </section>
        )}

        {preview && phase && phase !== "ready" && (
          <section>
            <h3>{preview?.createdByUs ? "4" : "3"} · Result</h3>
            {(() => {
              const isRemove = phase === "removing" || phase === "removed";
              const step1Done = true;
              const step2Active =
                phase === "starting" || phase === "deploying" || phase === "removing";
              const step2Done =
                phase === "deployed" || phase === "removed" || phase === "unconfirmed";
              const step2Failed = phase === "failed";
              const step3Done = phase === "deployed" || phase === "removed";
              const step3Label = isRemove ? "Resources removed" : "Live endpoints";
              const step2Label = isRemove ? "Removing in CI" : "Running SST deploy";
              return (
                <ol className="deploy-stepper" aria-label="Deployment progress">
                  <li className={step1Done ? "done" : ""}>
                    <span className="step-dot" aria-hidden="true" />
                    <span>1. Triggered</span>
                  </li>
                  <li
                    className={
                      step2Failed ? "failed" : step2Done ? "done" : step2Active ? "active" : ""
                    }
                  >
                    <span className="step-dot" aria-hidden="true" />
                    <span>2. {step2Label}</span>
                  </li>
                  <li className={step3Done ? "done" : step2Failed ? "failed" : ""}>
                    <span className="step-dot" aria-hidden="true" />
                    <span>3. {step3Label}</span>
                  </li>
                </ol>
              );
            })()}
            <div className="identity" aria-live="polite">
              <b>{PHASE_LABEL[phase]}</b>
              {phase === "starting" && (
                <span className="sub">
                  Starting workflow in{" "}
                  {github?.provider === "gitlab" ? "GitLab CI" : "GitHub Actions"}… Polling every 5
                  seconds.
                </span>
              )}
              {phase === "deploying" && (
                <span className="sub">
                  Running SST deploy in{" "}
                  {github?.provider === "gitlab" ? "GitLab CI" : "GitHub Actions"}. This usually
                  takes 1–3 minutes.
                </span>
              )}
              {phase === "removing" && (
                <span className="sub">
                  Removing preview resources in{" "}
                  {github?.provider === "gitlab" ? "GitLab CI" : "GitHub Actions"}…
                </span>
              )}
              {phase !== "deployed" && phase !== "removed" && preview.expiresAt && (
                <span className="sub">
                  Removed automatically at {new Date(preview.expiresAt).toLocaleString()} if still
                  there.
                </span>
              )}
              {phase === "deployed" &&
                preview.expiresAt &&
                (Date.parse(preview.expiresAt) > Date.now() ? (
                  <span className="sub">
                    Removed automatically at {new Date(preview.expiresAt).toLocaleString()}.
                  </span>
                ) : (
                  <span className="sub">
                    This was due to be removed at {new Date(preview.expiresAt).toLocaleString()}.
                    The scheduled removal may not have run yet. Press Remove, or check the "Expire
                    previews" workflow on GitHub.
                  </span>
                ))}
              {phase === "unconfirmed" && (
                <span className="sub">
                  GitHub finished the run, or it could not be found, but its report could not be
                  read, so what exists in your account is unknown. Check the run on GitHub. Remove
                  is available, and the preview is removed automatically after 24 hours either way.
                </span>
              )}
              {phase === "failed" && (
                <span className="sub">
                  The run did not succeed. Some resources may exist. Open the run on GitHub for the
                  log; Remove clears them, and so does the 24-hour limit.
                </span>
              )}
              {phase === "failed" && preview.denied && preview.denied.length > 0 && (
                <div className="drift" role="note">
                  <b>AWS refused these actions:</b>
                  {preview.denied.map((d) => (
                    <div key={`${d.action}:${d.resource ?? ""}`} className="break">
                      <code>{d.action}</code>
                      {d.resource ? ` on ${d.resource}` : ""}
                      {d.because === "boundary" ? " (blocked by the permissions boundary)" : ""}
                      {d.because === "organisation" ? " (blocked by an organisation policy)" : ""}
                    </div>
                  ))}
                  <span className="sub">
                    The role has SST's recommended permissions, so a refusal here usually comes from
                    something outside it, such as an organisation policy. Open the run on GitHub for
                    the full log.
                  </span>
                </div>
              )}
              {preview.runUrl && (
                <a href={preview.runUrl} target="_blank" rel="noreferrer noopener">
                  Open the run on GitHub
                </a>
              )}
            </div>
            {phase === "deployed" && state?.view?.urls && state.view.urls.length > 0 && (
              <ul className="urls">
                {state.view.urls.map((u) => (
                  <li key={u.url}>
                    <span className="sub">{u.label}</span>
                    <a href={u.url} target="_blank" rel="noreferrer noopener">
                      {u.url}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {phase === "deployed" && state?.view && state.view.resources.length > 0 && (
              <div className="sub">Resources in the preview</div>
            )}
            {phase === "deployed" && state?.view && state.view.resources.length > 0 && (
              <ul className="resources">
                {state.view.resources.map((r) => (
                  <li key={`${r.type}:${r.name}`}>
                    <b>{r.name}</b> <span className="sub">{r.type.replace(/^sst:/, "")}</span>
                  </li>
                ))}
              </ul>
            )}
            {phase === "deployed" &&
              state?.view?.drift &&
              (state.view.drift.missingFromState.length > 0 ||
                state.view.drift.unexpectedInState.length > 0) && (
                <div className="drift">
                  {state.view.drift.missingFromState.length > 0 && (
                    <div>
                      On the canvas but not in the preview:{" "}
                      {state.view.drift.missingFromState.map((d) => d.name).join(", ")}.
                    </div>
                  )}
                  {state.view.drift.unexpectedInState.length > 0 && (
                    <div>
                      In the preview but not on the canvas:{" "}
                      {state.view.drift.unexpectedInState.map((d) => d.name).join(", ")}.
                    </div>
                  )}
                </div>
              )}
          </section>
        )}
      </aside>

      {/* Right-Hand Deployment Mission Control Pane */}
      <div className="cp-pane">
        {/* Top Status Header + Progress Stepper */}
        <div className="cp-header">
          {!state ? (
            <div className="cp-status-skeleton" role="status" aria-label="Loading preview status">
              <Skeleton width="35%" height={16} />
              <Skeleton width="68%" height={12} />
            </div>
          ) : (
            <div
              className={`cp-status-banner ${phase ?? "ready"}`}
              role="status"
              aria-live="polite"
            >
              <div className="cp-status-top">
                <div className="cp-status-title">
                  <span className={`cp-dot ${phase ?? "ready"}`} aria-hidden="true" />
                  <b>
                    {phase ? PHASE_LABEL[phase] : "Ready to deploy"}
                    {phase && BUSY.includes(phase) ? "…" : ""}
                  </b>
                  <span className="cp-status-sub">
                    {!phase || phase === "ready"
                      ? "Configure access on the left and click Deploy preview."
                      : phase === "starting"
                        ? `Queued in ${github?.provider === "gitlab" ? "GitLab CI" : "GitHub Actions"} — polling every 5s.`
                        : phase === "deploying"
                          ? `Running SST deploy in ${github?.provider === "gitlab" ? "GitLab CI" : "GitHub Actions"} (1–3 min).`
                          : phase === "removing"
                            ? `Removing preview resources in ${github?.provider === "gitlab" ? "GitLab CI" : "GitHub Actions"}…`
                            : phase === "deployed"
                              ? `${state.view?.urls?.length ?? 0} live endpoint${(state.view?.urls?.length ?? 0) === 1 ? "" : "s"} active.`
                              : phase === "failed"
                                ? "Latest workflow run failed — inspect CI output or diagnose with AI."
                                : "Preview resources removed."}
                  </span>
                </div>
                <div className="cp-status-actions">
                  {phase === "failed" && onAskAssistant && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={diagnosing}
                      onClick={() => void diagnoseFailureWithAi()}
                    >
                      {diagnosing ? "Reading CI logs…" : "Diagnose & fix with AI →"}
                    </Button>
                  )}
                  {preview?.runUrl && (
                    <a
                      className="btn btn-secondary btn-sm"
                      href={preview.runUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      style={{ textDecoration: "none" }}
                    >
                      Open on {github?.provider === "gitlab" ? "GitLab" : "GitHub"} ↗
                    </a>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Tab Strip */}
          <div className="cp-tabs" role="tablist" aria-label="Preview workbench">
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === "preview"}
              className={rightTab === "preview" ? "cp-tab active" : "cp-tab"}
              onClick={() => setRightTab("preview")}
            >
              Endpoints &amp; Preview
              {phase === "deployed" && state?.view?.urls?.length ? (
                <span className="cp-tab-badge">{state.view.urls.length}</span>
              ) : null}
            </button>
            {graph && (
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "logs"}
                className={rightTab === "logs" ? "cp-tab active" : "cp-tab"}
                onClick={() => setRightTab("logs")}
              >
                Live Logs
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === "ci"}
              className={rightTab === "ci" ? "cp-tab active" : "cp-tab"}
              onClick={() => {
                setRightTab("ci");
                if (!ciLog && !ciLogLoading && preview?.repo && api.getDeployRunLogs) {
                  setCiLogLoading(true);
                  setCiLogError(null);
                  void api
                    .getDeployRunLogs(stackId, {
                      repoFullName: `${preview.repo.owner}/${preview.repo.name}`,
                      branch: preview.repo.defaultBranch,
                    })
                    .then((res) => setCiLog(res.logs || "No CI log output yet."))
                    .catch((err) => setCiLogError(err instanceof Error ? err.message : String(err)))
                    .finally(() => setCiLogLoading(false));
                }
              }}
            >
              CI Output
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === "guide"}
              className={rightTab === "guide" ? "cp-tab active" : "cp-tab"}
              onClick={() => setRightTab("guide")}
            >
              Guide
            </button>
          </div>
        </div>

        {/* Tab Body */}
        <div className="cp-body">
          {rightTab === "preview" &&
            (() => {
              const urls = phase === "deployed" ? (state?.view?.urls ?? []) : [];
              const previewable =
                urls.find((u) => /web|site|app|front/i.test(u.label)) ??
                urls.find((u) => /auth/i.test(u.label)) ??
                urls[0];
              const activeIframeUrl =
                urls.some((u) => u.url === selectedUrl) && selectedUrl
                  ? selectedUrl
                  : (previewable?.url ?? "");

              if (!state || working || (phase && BUSY.includes(phase))) {
                return (
                  <div className="cp-skeleton-stage" aria-busy="true">
                    <div className="cp-endpoints-grid">
                      {[0, 1, 2, 3].map((idx) => (
                        <div key={`ep-skel-${idx}`} className="cp-endpoint-card">
                          <Skeleton width="42%" height={12} />
                          <Skeleton width="88%" height={14} />
                        </div>
                      ))}
                    </div>
                    <div className="cp-iframe-shell cp-iframe-skeleton">
                      <Skeleton width="30%" height={14} />
                      <Skeleton width="100%" height={220} />
                    </div>
                  </div>
                );
              }

              if (urls.length === 0) {
                return (
                  <div className="cp-empty-stage">
                    <b>
                      {phase === "failed"
                        ? "Deploy failed — no live endpoints"
                        : phase === "removed"
                          ? "Preview removed"
                          : "No live preview deployed yet"}
                    </b>
                    <p className="sub">
                      {phase === "failed"
                        ? "Switch to the CI Output tab or click Diagnose & fix with AI above to resolve the failure."
                        : "Click Deploy preview on the left to deploy real AWS & Cloudflare resources. Live endpoint URLs and an embedded app preview will appear here."}
                    </p>
                  </div>
                );
              }

              return (
                <div className="cp-preview-stack">
                  <div className="cp-endpoints-grid">
                    {urls.map((u) => (
                      <div
                        key={`${u.label}:${u.url}`}
                        className={
                          activeIframeUrl === u.url ? "cp-endpoint-card active" : "cp-endpoint-card"
                        }
                      >
                        <div className="cp-endpoint-head">
                          <b>{u.label}</b>
                          <div className="cp-endpoint-btns">
                            <button
                              type="button"
                              className="cp-mini-btn"
                              onClick={() => setSelectedUrl(u.url)}
                            >
                              Preview
                            </button>
                            <button
                              type="button"
                              className="cp-mini-btn"
                              onClick={() => {
                                void navigator.clipboard?.writeText(u.url).then(() => {
                                  setCopiedUrl(u.url);
                                  window.setTimeout(() => setCopiedUrl(null), 1500);
                                });
                              }}
                            >
                              {copiedUrl === u.url ? "Copied ✓" : "Copy"}
                            </button>
                            <a
                              className="cp-mini-btn"
                              href={u.url}
                              target="_blank"
                              rel="noreferrer noopener"
                            >
                              Open ↗
                            </a>
                          </div>
                        </div>
                        <a
                          className="cp-endpoint-url"
                          href={u.url}
                          target="_blank"
                          rel="noreferrer noopener"
                        >
                          {u.url}
                        </a>
                      </div>
                    ))}
                  </div>

                  {activeIframeUrl && (
                    <div className="cp-iframe-shell">
                      <div className="cp-iframe-bar">
                        <select
                          aria-label="Preview endpoint URL"
                          value={activeIframeUrl}
                          onChange={(e) => setSelectedUrl(e.target.value)}
                        >
                          {urls.map((u) => (
                            <option key={u.url} value={u.url}>
                              {u.label} — {u.url}
                            </option>
                          ))}
                        </select>
                        <Button size="sm" onClick={() => setIframeKey((k) => k + 1)}>
                          ↻ Reload
                        </Button>
                        <a
                          className="btn btn-secondary btn-sm"
                          href={activeIframeUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          style={{ textDecoration: "none" }}
                        >
                          Open ↗
                        </a>
                      </div>
                      <iframe
                        key={`${activeIframeUrl}:${iframeKey}`}
                        src={activeIframeUrl}
                        title={`${stackName} live preview`}
                        className="cp-iframe"
                        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                      />
                    </div>
                  )}
                </div>
              );
            })()}

          {rightTab === "logs" && graph && (
            <div className="cp-logs-wrap">
              <LogsPanel
                stackId={stackId}
                graph={graph}
                onAskAssistant={(prompt) => {
                  onAskAssistant?.(prompt);
                  onClose();
                }}
              />
            </div>
          )}

          {rightTab === "ci" && (
            <div className="cp-ci-wrap">
              <div className="cp-ci-bar">
                <span className="sub">
                  {preview?.repo
                    ? `${preview.repo.owner}/${preview.repo.name} · latest workflow output`
                    : "Connect a repository to inspect CI logs."}
                </span>
                {preview?.repo && api.getDeployRunLogs && (
                  <Button
                    size="sm"
                    disabled={ciLogLoading}
                    onClick={() => {
                      setCiLogLoading(true);
                      setCiLogError(null);
                      void api.getDeployRunLogs!(stackId, {
                        repoFullName: `${preview.repo.owner}/${preview.repo.name}`,
                        branch: preview.repo.defaultBranch,
                      })
                        .then((res) => setCiLog(res.logs || "No CI log output yet."))
                        .catch((err) =>
                          setCiLogError(err instanceof Error ? err.message : String(err)),
                        )
                        .finally(() => setCiLogLoading(false));
                    }}
                  >
                    {ciLogLoading ? "Loading…" : "↻ Refresh CI log"}
                  </Button>
                )}
              </div>
              {ciLogError && <div className="error">{ciLogError}</div>}
              {ciLogLoading ? (
                <div className="cp-ci-skeleton">
                  <Skeleton width="92%" height={13} />
                  <Skeleton width="78%" height={13} />
                  <Skeleton width="85%" height={13} />
                  <Skeleton width="66%" height={13} />
                </div>
              ) : (
                <pre className="cp-ci-pre">
                  {ciLog ??
                    "Click Refresh CI log to fetch the latest GitHub Actions / GitLab CI output."}
                </pre>
              )}
            </div>
          )}

          {rightTab === "guide" && (
            <div className="ds-note">
              <h3>No domain needed</h3>
              <p>
                AWS and Cloudflare give every app a working address of its own, such as an API
                Gateway URL, a CloudFront address or <code>workers.dev</code>. They appear in{" "}
                <b>Endpoints &amp; Preview</b> once deployed.
              </p>
              <h3>How results get here</h3>
              <p>
                When the run finishes, ezzo-low reads the workflow output using your Git token. The
                24-hour auto-removal runs in your repository on a schedule so forgotten previews
                never bill indefinitely.
              </p>
              <h3>What a preview proves</h3>
              <ul>
                <li>
                  <b>Tested for real:</b> the stack deploys to your account, its permissions work,
                  and you can open its URLs and inspect live logs.
                </li>
                <li>
                  <b>Not tested here:</b> anything that depends on a custom domain, production data,
                  or load.
                </li>
                <li>
                  <b>Only simulated:</b> the canvas checks and the in-browser frontend preview run
                  nothing in AWS.
                </li>
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
