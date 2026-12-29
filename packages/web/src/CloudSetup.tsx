import { useCallback, useEffect, useState } from "react";
import type { AwsRoleStatus, CloudAccessInfo, Identity } from "./api";
import { useWorkspaceBackend } from "./workspaceBackend";

const PROFILE_KEY = "ezzo-low.awsProfile";
const remembered = () => {
  try {
    return localStorage.getItem(PROFILE_KEY) ?? "";
  } catch {
    return "";
  }
};
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Creates a private GitHub repository for the stack and puts the project and the deploy workflows in it. */
export function CreateRepository({
  stackId,
  defaultName,
  onDone,
  provider,
}: {
  stackId: string;
  defaultName?: string;
  onDone: () => void;
  provider?: "github" | "gitlab";
}) {
  const { api, mode, authorizeGitRepo } = useWorkspaceBackend();
  const initialName =
    (defaultName ?? stackId)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || stackId;
  const [name, setName] = useState(initialName);
  const [orgs, setOrgs] = useState<Array<{ login: string; id?: number; name?: string }>>([]);
  const [selectedOrg, setSelectedOrg] = useState("");
  const [runner, setRunner] = useState("");
  const [busy, setBusy] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (mode !== "cloud" || !api.listGitOrgs) return;
    void api
      .listGitOrgs()
      .then(setOrgs)
      .catch(() => {});
  }, [api, mode]);

  const needsReconnect =
    !!error &&
    !!authorizeGitRepo &&
    /\(401\)|Bad credentials|GIT_TOKEN_REVOKED|GIT_SCOPE_REQUIRED|permissions/i.test(error);
  const gitLabel = provider === "gitlab" ? "GitLab" : "GitHub";
  const selectedOrgObj = orgs.find((o) => o.login === selectedOrg);

  return (
    <form
      className="setup-form"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(undefined);
        const cleanRunner = runner.trim();
        api
          .createRepo(stackId, name.trim(), {
            ...(selectedOrg ? { org: selectedOrg } : {}),
            ...(selectedOrgObj?.id && provider === "gitlab"
              ? { namespaceId: selectedOrgObj.id }
              : {}),
            ...(cleanRunner ? { runner: cleanRunner } : {}),
          })
          .then(onDone)
          .catch((err) => {
            setError(message(err));
            onDone(); // the repository may exist even though the commit failed
          })
          .finally(() => setBusy(false));
      }}
    >
      {mode === "cloud" && (
        <label className="field stacked">
          <span>{provider === "gitlab" ? "Namespace / Group" : "Owner / Organization"}</span>
          <select value={selectedOrg} onChange={(e) => setSelectedOrg(e.target.value)}>
            <option value="">Personal account</option>
            {orgs.map((o) => (
              <option key={o.login} value={o.login}>
                {o.login}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field stacked">
        <span>Name of the new private repository</span>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {mode === "cloud" && (
        <label className="field stacked">
          <span>
            CI runner{" "}
            <span className="sub">
              (optional — default:{" "}
              <code>{provider === "gitlab" ? "shared runner" : "ubuntu-latest"}</code>)
            </span>
          </span>
          <input
            type="text"
            value={runner}
            placeholder={
              provider === "gitlab"
                ? "Leave empty for shared runner, or enter runner tag"
                : "ubuntu-latest (or self-hosted / custom runner label)"
            }
            onChange={(e) => setRunner(e.target.value)}
          />
        </label>
      )}
      <button type="submit" className="primary" disabled={busy || name.trim().length === 0}>
        {busy ? "Creating…" : "Create the repository"}
      </button>
      <span className="sub">
        It is created under <b>{selectedOrg || `your personal ${gitLabel} account`}</b>, private,
        with this stack and the deploy workflows in it.
      </span>
      {error && (
        <div className="error" role="alert">
          <div>{error}</div>
          {needsReconnect && (
            <div className="actions" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="primary"
                disabled={reconnecting}
                onClick={() => {
                  setReconnecting(true);
                  void authorizeGitRepo?.(provider).finally(() => setReconnecting(false));
                }}
              >
                {reconnecting ? "Redirecting…" : `Reconnect ${gitLabel} OAuth →`}
              </button>
            </div>
          )}
        </div>
      )}
    </form>
  );
}

/** Sends the stack's latest files to a repository ezzo-low created. */
export function PushLatest({
  stackId,
  ensureSaved,
  disabled,
  defaultRunner,
  provider,
}: {
  stackId: string;
  ensureSaved: () => Promise<void>;
  disabled?: boolean;
  defaultRunner?: string;
  provider?: "github" | "gitlab";
}) {
  const { api, mode } = useWorkspaceBackend();
  const [runner, setRunner] = useState(defaultRunner ?? "");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string }>();

  useEffect(() => {
    setRunner(defaultRunner ?? "");
  }, [defaultRunner]);

  return (
    <div className="setup-form">
      {mode === "cloud" && (
        <label className="field stacked">
          <span>
            CI runner{" "}
            <span className="sub">
              (default: <code>{provider === "gitlab" ? "shared runner" : "ubuntu-latest"}</code>)
            </span>
          </span>
          <input
            type="text"
            value={runner}
            placeholder={
              provider === "gitlab"
                ? "Leave empty for shared runner, or enter runner tag"
                : "ubuntu-latest (or self-hosted / custom runner label)"
            }
            onChange={(e) => setRunner(e.target.value)}
          />
        </label>
      )}
      <button
        type="button"
        disabled={busy || disabled}
        onClick={() => {
          setBusy(true);
          setNote(undefined);
          ensureSaved()
            .then(() =>
              mode === "cloud"
                ? api.pushRepo(stackId, { runner: runner.trim() })
                : api.pushRepo(stackId),
            )
            .then((r) =>
              setNote({
                ok: true,
                text: `Pushed ${r.files} files${mode === "cloud" ? ` (runner: ${runner.trim() || (provider === "gitlab" ? "shared" : "ubuntu-latest")})` : ""}.`,
              }),
            )
            .catch((err) => setNote({ ok: false, text: message(err) }))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? "Pushing…" : "Push latest changes"}
      </button>
      <span className="sub">
        Updates the repository (including the CI workflow runner). Nothing deploys until you click
        Deploy preview.
      </span>
      {note && (
        <span className={note.ok ? "sub" : "error"} role={note.ok ? "status" : "alert"}>
          {note.text}
        </span>
      )}
    </div>
  );
}

/**
 * Sets up the role GitHub's workflows assume to deploy, in the person's AWS account, using their own AWS profile. It is
 * one role for the account and GitHub owner, as in SST's GitHub Actions guide, so a second stack finds it and just
 * points its repository at it. Gated like a dev-stage deploy: the account is checked, and its id must be typed.
 */
export function AwsAccess({
  stackId,
  branch,
  region,
  repo,
  onStatus,
}: {
  stackId: string;
  /** The repository's default branch: the only one whose workflows can use the role. */
  branch: string;
  /** Stack AWS region for the CloudFormation Quick-Create console link in Cloud mode. */
  region?: string;
  /** Optional GitHub repo coordinates for direct settings links & automated variable sync in Cloud mode. */
  repo?: { owner: string; name: string };
  onStatus: (status: AwsRoleStatus | undefined) => void;
}) {
  const { api, mode } = useWorkspaceBackend();
  const [cloudAccess, setCloudAccess] = useState<CloudAccessInfo>();
  const [cloudInput, setCloudInput] = useState("");
  const [cloudEditing, setCloudEditing] = useState(false);
  const [cloudSaving, setCloudSaving] = useState(false);
  const [profiles, setProfiles] = useState<{ cliAvailable: boolean; profiles: string[] }>();
  const [profile, setProfile] = useState(remembered);
  const [identity, setIdentity] = useState<Identity>();
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState<AwsRoleStatus>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const repoFullName = repo ? `${repo.owner}/${repo.name}` : "";

  const loadCloudAccess = useCallback(async () => {
    if (mode !== "cloud" || !api.cloudAccess) return;
    try {
      const info = await api.cloudAccess(stackId, {
        ...(repoFullName ? { repoFullName } : {}),
        branch,
        ...(region ? { region } : {}),
      });
      setCloudAccess(info);
      if (info.repoAwsRoleArn) {
        onStatus({
          state: "done",
          roleArn: info.repoAwsRoleArn,
          account: info.awsAccountId ?? "OIDC",
          stackName: info.roleName,
          at: new Date().toISOString(),
        });
      } else {
        onStatus({ state: "none" });
      }
    } catch (err) {
      setError(message(err));
      onStatus({ state: "none" });
    }
  }, [api, mode, stackId, repoFullName, branch, region, onStatus]);

  useEffect(() => {
    if (mode !== "cloud") return;
    void loadCloudAccess();
  }, [mode, loadCloudAccess]);

  const load = useCallback(async () => {
    if (mode === "cloud") return;
    try {
      const next = await api.awsRole(stackId);
      setStatus(next);
      onStatus(next);
    } catch (err) {
      setError(message(err));
    }
  }, [api, mode, stackId, onStatus]);

  useEffect(() => {
    if (mode === "cloud") return;
    void load();
    void api
      .profiles()
      .then(setProfiles)
      .catch((err) => setError(message(err)));
  }, [api, mode, load]);

  const running = status?.state === "running";
  useEffect(() => {
    if (mode === "cloud" || !running) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [mode, running, load]);

  if (mode === "cloud") {
    const saveAwsRole = async (rawValue: string) => {
      if (!api.saveCloudAccess || !repoFullName) return;
      const trimmed = rawValue.trim();
      const digitsOnly = trimmed.replace(/[-\s]/g, "");
      const isRoleArn = /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]+$/.test(trimmed);
      const cfnStackMatch = trimmed.match(
        /^arn:aws:cloudformation:[a-z0-9-]+:(\d{12}):stack\/([A-Za-z0-9_.-]+)(?:\/|$)/,
      );
      const isAccount = /^\d{12}$/.test(digitsOnly);
      if (!isRoleArn && !cfnStackMatch && !isAccount) {
        setError(
          "Paste the IAM Role ARN, the CloudFormation Stack ARN, or your 12-digit AWS Account ID.",
        );
        return;
      }
      const resolvedArn = isRoleArn
        ? trimmed
        : cfnStackMatch
          ? `arn:aws:iam::${cfnStackMatch[1]}:role/${cfnStackMatch[2]}`
          : undefined;
      setCloudSaving(true);
      setError(undefined);
      try {
        await api.saveCloudAccess(stackId, {
          repoFullName,
          ...(resolvedArn ? { awsRoleArn: resolvedArn } : { awsAccountId: digitsOnly }),
        });
        setCloudInput("");
        setCloudEditing(false);
        await loadCloudAccess();
      } catch (err) {
        setError(message(err));
      } finally {
        setCloudSaving(false);
      }
    };

    const gitLabel = cloudAccess?.provider === "gitlab" ? "GitLab" : "GitHub";
    if (cloudAccess?.repoAwsRoleArn && !cloudEditing) {
      return (
        <div className="identity" role="status">
          <b>AWS OIDC access is ready</b>
          <span className="sub break">
            <code>AWS_ROLE_ARN</code> is set in {gitLabel} to{" "}
            <code>{cloudAccess.repoAwsRoleArn}</code>. Saved on your workspace so future stacks
            reuse it automatically.
          </span>
          <div className="actions">
            <button type="button" onClick={() => setCloudEditing(true)}>
              Change role
            </button>
          </div>
        </div>
      );
    }

    const targetRegion = region || "eu-west-1";
    const isGitLab = cloudAccess?.provider === "gitlab";
    const savedWorkspaceRole = cloudAccess?.awsRoleArn;
    const stackName =
      cloudAccess?.roleName ??
      (repo
        ? `${isGitLab ? "ezzo-low-gitlab" : "ezzo-low-deploy"}-${repo.owner}`
        : "ezzo-low-deploy");
    const existingStacksUrl = `https://console.aws.amazon.com/cloudformation/home?region=${encodeURIComponent(targetRegion)}#/stacks?filteringStatus=active&filteringText=${encodeURIComponent(stackName)}`;
    const ownerParam = isGitLab ? "GitLabNamespace" : "GitHubOwner";
    const cliCommand =
      cloudAccess?.cfnTemplateUrl && repo
        ? `curl -fsSL "${cloudAccess.cfnTemplateUrl}" -o /tmp/ezzo-oidc.json && aws cloudformation deploy --stack-name ${stackName} --template-file /tmp/ezzo-oidc.json --parameter-overrides ${ownerParam}=${repo.owner} Branch=${branch} RoleName=${stackName} --capabilities CAPABILITY_NAMED_IAM --region ${targetRegion}`
        : undefined;

    return (
      <div className="setup-form">
        <div className="sub">
          Ezzo Cloud never stores AWS keys. Create one reusable OIDC deploy role in your AWS account
          (shared across all your {gitLabel} repositories on <b>{branch}</b>), and Ezzo sets{" "}
          <code>AWS_ROLE_ARN</code> on {gitLabel} automatically.
        </div>

        {savedWorkspaceRole && (
          <div className="identity">
            <b>Saved workspace role found</b>
            <span className="sub break">
              <code>{savedWorkspaceRole}</code>
            </span>
            <button
              type="button"
              className="primary"
              disabled={cloudSaving || !repoFullName}
              onClick={() => void saveAwsRole(savedWorkspaceRole)}
            >
              {cloudSaving ? "Setting variable…" : "Use saved role for this repository"}
            </button>
          </div>
        )}

        <ol className="steps">
          <li>
            <div>
              Create the role once in AWS (~20s, check <i>I acknowledge IAM resources</i> →{" "}
              <b>Create stack</b>):
            </div>
            {cloudAccess?.awsQuickCreateUrl && (
              <div className="actions" style={{ marginTop: 6 }}>
                <a
                  className="primary"
                  href={cloudAccess.awsQuickCreateUrl}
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
                  Launch in AWS Console →
                </a>
              </div>
            )}
            <div className="sub" style={{ marginTop: 6 }}>
              <b>See &ldquo;Stack already exists&rdquo;?</b> You already have this role — skip
              creating it and paste your <b>12-digit AWS Account ID</b> (top-right of AWS Console)
              below, or{" "}
              <a href={existingStacksUrl} target="_blank" rel="noreferrer noopener">
                open <code>{stackName}</code> in AWS
              </a>{" "}
              → <b>Outputs</b> → copy <code>RoleArn</code>. If AWS says the OIDC provider already
              exists, switch <code>CreateOidcProvider</code> to <code>false</code> in the form.
            </div>
            {cliCommand && (
              <details className="setup-alt" style={{ marginTop: 6 }}>
                <summary>Or create via AWS CLI (1 command)</summary>
                <pre className="cmd" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                  {cliCommand}
                </pre>
              </details>
            )}
          </li>
          <li>
            Paste the stack&apos;s <b>RoleArn</b> output — or simply your{" "}
            <b>12-digit AWS Account ID</b> — below. Ezzo sets <code>AWS_ROLE_ARN</code> in{" "}
            {gitLabel} automatically and saves it for future stacks:
          </li>
        </ol>

        <form
          className="setup-form"
          onSubmit={(e) => {
            e.preventDefault();
            void saveAwsRole(cloudInput);
          }}
        >
          <label className="field stacked">
            <span>AWS Role ARN or 12-digit Account ID</span>
            <input
              type="text"
              value={cloudInput}
              placeholder={`arn:aws:iam::123456789012:role/${stackName}`}
              onChange={(e) => setCloudInput(e.target.value)}
            />
          </label>
          <div className="actions">
            <button
              type="submit"
              className="primary"
              disabled={cloudSaving || !cloudInput.trim() || !repoFullName}
            >
              {cloudSaving ? `Saving to ${gitLabel}…` : `Save & set AWS_ROLE_ARN in ${gitLabel}`}
            </button>
            {cloudEditing && (
              <button type="button" onClick={() => setCloudEditing(false)}>
                Cancel
              </button>
            )}
          </div>
        </form>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
      </div>
    );
  }

  if (status?.state === "done") {
    return (
      <div className="identity">
        <b>AWS access is ready</b>
        <span className="sub break">
          Role {status.roleArn.split("/").pop()} in account {status.account}. Workflows of your
          GitHub repositories on their {branch} branch can use it.
        </span>
        <span className="sub">
          It is SST's recommended setup: one role for the account, used by every stack, with the
          permissions SST documents. Adding resources to a stack never needs a change to it.
        </span>
      </div>
    );
  }
  if (status?.state === "running") {
    return (
      <div className="identity" aria-live="polite">
        <b>Setting up…</b>
        <span className="sub">{status.step}</span>
      </div>
    );
  }

  const confirmed = !!identity && confirm.trim() === identity.account;
  return (
    <div className="setup-form">
      <div className="sub">
        This sets up the role GitHub's workflows use to deploy, in your AWS account. It is one role
        for the account, the way SST's guide does it: SST's documented permissions, shared by every
        stack. Only workflows of your GitHub repositories on their {branch} branch can use it. If
        the role already exists, it is reused and nothing changes in AWS.
      </div>
      {status?.state === "failed" && (
        <div className="error" role="alert">
          {status.error}
        </div>
      )}
      {profiles && !profiles.cliAvailable && (
        <div className="error">
          The AWS CLI was not found. Install it and sign in, then reopen this panel.
        </div>
      )}
      <label className="field stacked">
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
          {profiles?.profiles.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={!profile || busy}
        onClick={() => {
          setBusy(true);
          setError(undefined);
          try {
            localStorage.setItem(PROFILE_KEY, profile);
          } catch {
            /* a remembered profile is a convenience only */
          }
          api
            .identity(profile)
            .then(setIdentity)
            .catch((err) => setError(message(err)))
            .finally(() => setBusy(false));
        }}
      >
        Check which account this is
      </button>
      {identity && (
        <div className="identity">
          <span className="sub">This profile is account</span>
          <b>{identity.account}</b>
          <span className="sub break">{identity.arn}</span>
          <label className="field stacked">
            <span>Type the account id to confirm</span>
            <input
              type="text"
              value={confirm}
              placeholder={identity.account}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </label>
        </div>
      )}
      <button
        type="button"
        className="primary"
        disabled={!confirmed || busy}
        onClick={() => {
          if (!identity) return;
          setBusy(true);
          setError(undefined);
          api
            .createAwsRole(stackId, profile, confirm.trim())
            .then((next) => {
              setStatus(next);
              onStatus(next);
            })
            .catch((err) => setError(message(err)))
            .finally(() => setBusy(false));
        }}
      >
        Set up the role
      </button>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
