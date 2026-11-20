import { useCallback, useEffect, useState } from "react";
import { type AwsRolePlan, type AwsRoleStatus, api, type Identity } from "./api";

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
export function CreateRepository({ stackId, onDone }: { stackId: string; onDone: () => void }) {
  const [name, setName] = useState(stackId);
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
      {note && (
        <span className={note.ok ? "sub" : "error"} role={note.ok ? "status" : "alert"}>
          {note.text}
        </span>
      )}
    </div>
  );
}

/**
 * Creates the role GitHub's workflows assume to deploy, in the person's AWS account, using their own AWS profile.
 * Gated like a dev-stage deploy: the account is checked, and its id must be typed.
 */
export function AwsAccess({
  stackId,
  branch,
  onStatus,
}: {
  stackId: string;
  /** The repository's default branch: the only one whose workflows can use the role. */
  branch: string;
  onStatus: (status: AwsRoleStatus | undefined) => void;
}) {
  const [profiles, setProfiles] = useState<{ cliAvailable: boolean; profiles: string[] }>();
  const [profile, setProfile] = useState(remembered);
  const [identity, setIdentity] = useState<Identity>();
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState<AwsRoleStatus>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<AwsRolePlan>();
  const [mode, setMode] = useState<"scoped" | "full">("scoped");
  const [understood, setUnderstood] = useState(false);
  const [changing, setChanging] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api.awsRole(stackId);
      setStatus(next);
      onStatus(next);
    } catch (err) {
      setError(message(err));
    }
  }, [stackId, onStatus]);

  useEffect(() => {
    void load();
    void api
      .awsRolePlan(stackId)
      .then(setPlan)
      .catch(() => undefined);
    void api
      .profiles()
      .then(setProfiles)
      .catch((err) => setError(message(err)));
  }, [load, stackId]);

  const running = status?.state === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [running, load]);

  if (status?.state === "done" && !changing) {
    return (
      <div className="identity">
        <b>
          {status.mode === "full" ? "AWS access is ready (full access)" : "AWS access is ready"}
        </b>
        <span className="sub break">
          Role {status.roleArn.split("/").pop()} in account {status.account}. Only this repository's
          workflows on its {branch} branch can use it.
        </span>
        {status.mode === "scoped" ? (
          <span className="sub">
            Limited to {status.stage ?? "this stage"} and these services:{" "}
            {(status.services ?? []).join(", ") || "none beyond SST's own"}. Roles your app creates
            are capped by a permissions boundary.
          </span>
        ) : (
          <span className="error" role="note">
            This role can do anything in the account. Change it to a scoped role if you can.
          </span>
        )}
        <span className="sub break">
          To remove it, delete the CloudFormation stack {status.stackName} in that account.
        </span>
        <button type="button" onClick={() => setChanging(true)}>
          Change access
        </button>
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
        This creates a role in your AWS account that this repository's workflows use to deploy the
        stack. Only workflows of this repository on its {branch} branch can use it. Choose how much
        it may do:
      </div>
      <label className="choice">
        <input
          type="radio"
          name="role-mode"
          checked={mode === "scoped"}
          disabled={!!plan && (plan.unsupported.length > 0 || plan.tooLong.length > 0)}
          onChange={() => setMode("scoped")}
        />
        <span>
          <b>Only what this app needs (recommended)</b>
          <span className="sub">
            {plan && plan.unsupported.length > 0
              ? `Not available yet: ${plan.unsupported.join(", ")} has no scoped permissions defined. Remove it from the stack, or choose full access.`
              : plan && plan.tooLong.length > 0
                ? `Not available for these names: AWS would shorten them until the stage is lost, so a role limited to the stage could not deploy them. Shorten ${plan.tooLong.map((p) => `${p.component} to at most ${p.maxNameLength} characters`).join(", ")}, or choose full access.`
                : `Limited to the stage ${plan?.stage ?? "of this stack"} and to the services this stack uses${plan ? `: ${plan.services.join(", ")}` : ""}, plus what SST itself needs. Everything it creates is capped by a permissions boundary. It cannot use other services, billing, other stages or other apps.`}
          </span>
        </span>
      </label>
      <label className="choice">
        <input
          type="radio"
          name="role-mode"
          checked={mode === "full"}
          onChange={() => setMode("full")}
        />
        <span>
          <b>Full access to the whole AWS account</b>
          <span className="sub">
            AdministratorAccess. It works for anything, and it can do anything. Only for a throwaway
            AWS account.
          </span>
        </span>
      </label>
      {mode === "full" && (
        <label className="choice">
          <input
            type="checkbox"
            checked={understood}
            onChange={(e) => setUnderstood(e.target.checked)}
          />
          <span>I understand this role has full control of the AWS account.</span>
        </label>
      )}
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
        disabled={!confirmed || busy || (mode === "full" && !understood)}
        onClick={() => {
          if (!identity) return;
          setBusy(true);
          setError(undefined);
          api
            .createAwsRole(stackId, profile, confirm.trim(), mode, understood)
            .then((next) => {
              setChanging(false);
              setStatus(next);
              onStatus(next);
            })
            .catch((err) => setError(message(err)))
            .finally(() => setBusy(false));
        }}
      >
        Create the role
      </button>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
