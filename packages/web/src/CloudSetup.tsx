import { useCallback, useEffect, useState } from "react";
import type { AwsRoleStatus, Identity } from "./api";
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
}: {
  stackId: string;
  defaultName?: string;
  onDone: () => void;
}) {
  const { api } = useWorkspaceBackend();
  const initialName =
    (defaultName ?? stackId)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || stackId;
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <form
      className="setup-form"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(undefined);
        api
          .createRepo(stackId, name.trim())
          .then(onDone)
          .catch((err) => {
            setError(message(err));
            onDone(); // the repository may exist even though the commit failed
          })
          .finally(() => setBusy(false));
      }}
    >
      <label className="field stacked">
        <span>Name of the new private repository</span>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="submit" className="primary" disabled={busy || name.trim().length === 0}>
        {busy ? "Creating…" : "Create the repository"}
      </button>
      <span className="sub">
        It is created on your GitHub account, private, with this stack and the deploy workflows in
        it.
      </span>
      {error && (
        <div className="error" role="alert">
          {error}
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
}: {
  stackId: string;
  ensureSaved: () => Promise<void>;
  disabled?: boolean;
}) {
  const { api } = useWorkspaceBackend();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string }>();
  return (
    <div className="setup-form">
      <button
        type="button"
        disabled={busy || disabled}
        onClick={() => {
          setBusy(true);
          setNote(undefined);
          ensureSaved()
            .then(() => api.pushRepo(stackId))
            .then((r) => setNote({ ok: true, text: `Pushed ${r.files} files.` }))
            .catch((err) => setNote({ ok: false, text: message(err) }))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? "Pushing…" : "Push latest changes"}
      </button>
      <span className="sub">
        Updates the repository only. Nothing deploys until you click Deploy preview.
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
  repo,
  onStatus,
}: {
  stackId: string;
  /** The repository's default branch: the only one whose workflows can use the role. */
  branch: string;
  /** Optional GitHub repo coordinates for direct settings links in Cloud mode. */
  repo?: { owner: string; name: string };
  onStatus: (status: AwsRoleStatus | undefined) => void;
}) {
  const { api, mode } = useWorkspaceBackend();
  const oidcStorageKey = `ezzo-cloud.awsOidcReady.${stackId}`;
  const [cloudOidcReady, setCloudOidcReady] = useState(() => {
    if (mode !== "cloud") return false;
    try {
      return localStorage.getItem(oidcStorageKey) === "1";
    } catch {
      return false;
    }
  });
  const [profiles, setProfiles] = useState<{ cliAvailable: boolean; profiles: string[] }>();
  const [profile, setProfile] = useState(remembered);
  const [identity, setIdentity] = useState<Identity>();
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState<AwsRoleStatus>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (mode !== "cloud") return;
    if (cloudOidcReady) {
      onStatus({
        state: "done",
        roleArn: "vars.AWS_ROLE_ARN",
        account: "OIDC",
        stackName: stackId,
        at: new Date().toISOString(),
      });
    } else {
      onStatus({ state: "none" });
    }
  }, [mode, cloudOidcReady, stackId, onStatus]);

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
    const varsUrl = repo
      ? `https://github.com/${repo.owner}/${repo.name}/settings/variables/actions`
      : undefined;
    return (
      <div className="setup-form">
        <div className="sub">
          Ezzo Cloud never stores your AWS keys. Your repository&apos;s GitHub Actions workflow
          authenticates directly to your AWS account using short-lived OIDC tokens via the{" "}
          <code>AWS_ROLE_ARN</code> repository variable (restricted to the <b>{branch}</b> branch).
        </div>
        <ol className="steps">
          <li>
            Create an IAM OIDC role in your AWS account trusting GitHub Actions for{" "}
            <code>
              {repo ? `${repo.owner}/${repo.name}` : "your repository"} (ref:refs/heads/{branch})
            </code>
            .
          </li>
          <li>
            {varsUrl ? (
              <>
                Open{" "}
                <a href={varsUrl} target="_blank" rel="noreferrer noopener">
                  GitHub Actions Variables
                </a>{" "}
                and add a repository variable named <code>AWS_ROLE_ARN</code> set to your role ARN.
              </>
            ) : (
              <>
                In your repository&apos;s{" "}
                <b>Settings → Secrets and variables → Actions → Variables</b>, add{" "}
                <code>AWS_ROLE_ARN</code> set to your role ARN.
              </>
            )}
          </li>
        </ol>
        <label className="understand">
          <input
            type="checkbox"
            checked={cloudOidcReady}
            onChange={(e) => {
              const checked = e.target.checked;
              setCloudOidcReady(checked);
              try {
                if (checked) localStorage.setItem(oidcStorageKey, "1");
                else localStorage.removeItem(oidcStorageKey);
              } catch {}
            }}
          />{" "}
          I have configured <code>AWS_ROLE_ARN</code> in GitHub Actions variables
        </label>
        {cloudOidcReady && (
          <div className="sub" role="status">
            AWS OIDC role confirmed — you can now trigger <b>Deploy preview</b> below. If{" "}
            <code>AWS_ROLE_ARN</code> is missing, the workflow will fail fast before touching AWS.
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
