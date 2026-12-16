import { useEffect, useState } from "react";

interface OrgSummary {
  id: string;
  name: string;
  slug: string;
}

export interface OrgModalProps {
  controlPlaneUrl: string;
  userName: string;
  isDevMode: boolean;
  onClose: () => void;
  onSignOut: () => void;
}

/**
 * Self-hosted `better-auth` Organization Switcher, Teammate Invite, and Stripe Billing Modal.
 */
export function OrgModal({
  controlPlaneUrl,
  userName,
  isDevMode,
  onClose,
  onSignOut,
}: OrgModalProps) {
  const [orgs, setOrgs] = useState<OrgSummary[]>([]);
  const [activeOrgId, setActiveOrgId] = useState<string>("");
  const [newOrgName, setNewOrgName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"architect" | "builder" | "reviewer">("builder");
  const [seats, setSeats] = useState(5);
  const [pinStackId, setPinStackId] = useState(() => {
    const hash = window.location.hash;
    const match = /#\/stack\/([^/?]+)/.exec(hash);
    return match?.[1] ?? "";
  });
  const [pinStage, setPinStage] = useState<"dev" | "staging" | "prod">("staging");
  const [awsAccountId, setAwsAccountId] = useState("");
  const [oidcRoleArn, setOidcRoleArn] = useState("");
  const [cfAccountId, setCfAccountId] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadOrgs = async () => {
    if (isDevMode) {
      setOrgs([{ id: "org_dev", name: "Local Dev Org", slug: "local-dev" }]);
      setActiveOrgId("org_dev");
      return;
    }
    try {
      const res = await fetch(`${controlPlaneUrl}/api/auth/organization/list`, {
        credentials: "include",
      });
      if (!res.ok) return;
      const data = (await res.json()) as OrgSummary[];
      setOrgs(data);
      if (data[0] && !activeOrgId) setActiveOrgId(data[0].id);
    } catch {
      // Ignore if auth backend is offline
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once when modal opens
  useEffect(() => {
    void loadOrgs();
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const createOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newOrgName.trim()) return;
    await run(async () => {
      const slug = newOrgName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const res = await fetch(`${controlPlaneUrl}/api/auth/organization/create`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: newOrgName.trim(), slug: slug || `org-${Date.now()}` }),
      });
      if (!res.ok) throw new Error(`Failed to create organization (${res.status})`);
      setNewOrgName("");
      setStatus("Organization created.");
      await loadOrgs();
    });
  };

  const sendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim() || !activeOrgId) return;
    await run(async () => {
      const res = await fetch(`${controlPlaneUrl}/api/auth/organization/invite-member`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId: activeOrgId,
          email: inviteEmail.trim(),
          role: inviteRole,
        }),
      });
      if (!res.ok) throw new Error(`Failed to send invite (${res.status})`);
      setStatus(`Invited ${inviteEmail.trim()} as ${inviteRole}.`);
      setInviteEmail("");
    });
  };

  const openCheckout = async () => {
    if (!activeOrgId) return;
    await run(async () => {
      const res = await fetch(
        `${controlPlaneUrl}/rpc/orgs/${encodeURIComponent(activeOrgId)}/billing/checkout`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            plan: "team",
            seats,
            successUrl: `${window.location.origin}/?billing=success`,
            cancelUrl: `${window.location.origin}/?billing=cancel`,
          }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? `Checkout failed (${res.status})`);
      window.location.href = data.url;
    });
  };

  const openPortal = async () => {
    if (!activeOrgId) return;
    await run(async () => {
      const res = await fetch(
        `${controlPlaneUrl}/rpc/orgs/${encodeURIComponent(activeOrgId)}/billing/portal`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ returnUrl: window.location.href }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url)
        throw new Error(data.error ?? `Billing portal failed (${res.status})`);
      window.location.href = data.url;
    });
  };

  const saveAccountPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinStackId.trim()) {
      setError("Open a stack or enter a stack ID to pin cloud accounts.");
      return;
    }
    await run(async () => {
      const res = await fetch(
        `${controlPlaneUrl}/rpc/stacks/${encodeURIComponent(pinStackId.trim())}/environments/${encodeURIComponent(pinStage)}`,
        {
          method: "PUT",
          credentials: "include",
          headers: {
            "content-type": "application/json",
            ...(isDevMode ? { "x-test-user": "dev_admin" } : {}),
          },
          body: JSON.stringify({
            ...(awsAccountId.trim() ? { awsAccountId: awsAccountId.trim() } : {}),
            ...(oidcRoleArn.trim() ? { oidcRoleArn: oidcRoleArn.trim() } : {}),
            ...(cfAccountId.trim() ? { cloudflareAccountId: cfAccountId.trim() } : {}),
          }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Failed to pin accounts (${res.status})`);
      setStatus(`Pinned cloud accounts for stage "${pinStage}".`);
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Organization and billing settings"
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1000,
      }}
    >
      <div
        style={{
          width: "440px",
          maxWidth: "92vw",
          background: "var(--panel, #18181b)",
          color: "var(--ink, #f4f4f5)",
          border: "1px solid var(--border, #3f3f46)",
          borderRadius: "10px",
          padding: "20px",
          display: "flex",
          flexDirection: "column",
          gap: "14px",
          fontSize: "13px",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ margin: 0 }}>Organization & Billing</h3>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>

        <div style={{ fontSize: "12px", opacity: 0.75 }}>
          Signed in as <b>{userName}</b>
          {isDevMode ? " (Local Dev Mode)" : ""}
        </div>

        {error && (
          <div role="alert" style={{ color: "#f87171", fontSize: "12px" }}>
            {error}
          </div>
        )}
        {status && <div style={{ color: "#4ade80", fontSize: "12px" }}>{status}</div>}

        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          <label htmlFor="ee-active-org" style={{ fontWeight: 600 }}>
            Active Organization
          </label>
          <select
            id="ee-active-org"
            value={activeOrgId}
            onChange={(e) => setActiveOrgId(e.target.value)}
          >
            {orgs.length === 0 ? (
              <option value="">No organizations yet</option>
            ) : (
              orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.slug})
                </option>
              ))
            )}
          </select>
        </div>

        {!isDevMode && (
          <form onSubmit={createOrg} style={{ display: "flex", gap: "6px" }}>
            <input
              type="text"
              placeholder="New organization name…"
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
              style={{ flex: 1 }}
              disabled={busy}
            />
            <button type="submit" disabled={busy || !newOrgName.trim()}>
              Create Org
            </button>
          </form>
        )}

        <form
          onSubmit={sendInvite}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            borderTop: "1px solid var(--border, #3f3f46)",
            paddingTop: "12px",
          }}
        >
          <b>Invite Teammate</b>
          <div style={{ display: "flex", gap: "6px" }}>
            <input
              type="email"
              placeholder="teammate@company.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              style={{ flex: 1 }}
              disabled={busy || isDevMode}
            />
            <select
              value={inviteRole}
              onChange={(e) =>
                setInviteRole(e.target.value as "architect" | "builder" | "reviewer")
              }
              disabled={busy || isDevMode}
            >
              <option value="architect">Architect</option>
              <option value="builder">Builder</option>
              <option value="reviewer">Reviewer</option>
            </select>
          </div>
          <button type="submit" disabled={busy || isDevMode || !inviteEmail.trim()}>
            Send Invite
          </button>
        </form>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            borderTop: "1px solid var(--border, #3f3f46)",
            paddingTop: "12px",
          }}
        >
          <b>Team Subscription (Stripe)</b>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <label htmlFor="ee-seats">Seats:</label>
            <input
              id="ee-seats"
              type="number"
              min={1}
              max={500}
              value={seats}
              onChange={(e) => setSeats(Math.max(1, Number(e.target.value) || 1))}
              style={{ width: "70px" }}
              disabled={busy}
            />
            <button
              type="button"
              className="primary"
              onClick={() => void openCheckout()}
              disabled={busy || !activeOrgId}
            >
              Upgrade to Team
            </button>
            <button type="button" onClick={() => void openPortal()} disabled={busy || !activeOrgId}>
              Billing Portal
            </button>
          </div>
        </div>

        <form
          onSubmit={saveAccountPin}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            borderTop: "1px solid var(--border, #3f3f46)",
            paddingTop: "12px",
          }}
        >
          <b>Cloud Account Pinning (Admin/Owner)</b>
          <div style={{ display: "flex", gap: "6px" }}>
            <input
              type="text"
              placeholder="Stack ID"
              value={pinStackId}
              onChange={(e) => setPinStackId(e.target.value)}
              style={{ flex: 1 }}
              disabled={busy}
            />
            <select
              value={pinStage}
              onChange={(e) => setPinStage(e.target.value as "dev" | "staging" | "prod")}
              disabled={busy}
            >
              <option value="dev">dev</option>
              <option value="staging">staging</option>
              <option value="prod">prod</option>
            </select>
          </div>
          <input
            type="text"
            placeholder="AWS Account ID (12 digits, e.g. 123456789012)"
            value={awsAccountId}
            onChange={(e) => setAwsAccountId(e.target.value)}
            disabled={busy}
          />
          <input
            type="text"
            placeholder="AWS OIDC Role ARN (optional)"
            value={oidcRoleArn}
            onChange={(e) => setOidcRoleArn(e.target.value)}
            disabled={busy}
          />
          <input
            type="text"
            placeholder="Cloudflare Account ID (32 hex chars, optional)"
            value={cfAccountId}
            onChange={(e) => setCfAccountId(e.target.value)}
            disabled={busy}
          />
          <button type="submit" disabled={busy || !pinStackId.trim()}>
            Pin Cloud Accounts
          </button>
        </form>

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            borderTop: "1px solid var(--border, #3f3f46)",
            paddingTop: "10px",
          }}
        >
          <button type="button" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}
