import { useEffect, useRef, useState } from "react";
import "./orgModal.css";

interface OrgSummary {
  id: string;
  name: string;
  slug: string;
}

interface PendingInvite {
  id: string;
  organizationId: string;
  organizationName?: string;
  role: string;
  status: string;
}

interface OrgMember {
  id: string;
  role: string;
  user?: {
    name?: string;
    email?: string;
  };
}

type ModalTab = "workspace" | "cloud" | "billing";

export interface OrgModalProps {
  controlPlaneUrl: string;
  userName: string;
  userEmail?: string;
  isDevMode: boolean;
  activeOrgId: string;
  onSelectOrg: (orgId: string, orgName?: string) => void;
  onPendingInvitesChange?: (count: number) => void;
  onClose: () => void;
  onSignOut: () => void;
}

/**
 * Native `<dialog>` for Organization switching, teammate invites,
 * Cloud Account Pinning, and Stripe Billing — styled with Ezzo Low's native tokens.
 */
export function OrgModal({
  controlPlaneUrl,
  userName,
  userEmail,
  isDevMode,
  activeOrgId: initialOrgId,
  onSelectOrg,
  onPendingInvitesChange,
  onClose,
  onSignOut,
}: OrgModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<ModalTab>("workspace");
  const [orgs, setOrgs] = useState<OrgSummary[]>([]);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [pendingInvites, setPendingInvites] = useState<PendingInvite[]>([]);
  const [activeOrgId, setActiveOrgId] = useState<string>(initialOrgId);
  const [newOrgName, setNewOrgName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"architect" | "builder" | "reviewer">("builder");
  const [seats, setSeats] = useState(5);
  const [checkoutPlan, setCheckoutPlan] = useState<"team" | "enterprise">("team");
  const [voucherCode, setVoucherCode] = useState("");
  const [billingSummary, setBillingSummary] = useState<{
    plan: string;
    status: string;
    seatLimit: number;
    trialEndsAt?: string | null;
    trialExpired?: boolean;
    hasStripeCustomer: boolean;
    hasSubscription: boolean;
  } | null>(null);
  const [pinStackId, setPinStackId] = useState(() => {
    const match = /#\/stack\/([^/?]+)/.exec(window.location.hash);
    return match?.[1] ?? "";
  });
  const [pinStage, setPinStage] = useState<"dev" | "staging" | "prod">("staging");
  const [awsAccountId, setAwsAccountId] = useState("");
  const [oidcRoleArn, setOidcRoleArn] = useState("");
  const [cfAccountId, setCfAccountId] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const handleClose = () => onClose();
    const handleClick = (e: MouseEvent) => {
      if ("closedBy" in HTMLDialogElement.prototype) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
        dialog.close();
      }
    };
    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("click", handleClick);
    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("click", handleClick);
    };
  }, [onClose]);

  const loadOrgsAndInvites = async () => {
    if (isDevMode) {
      setOrgs([{ id: "org_dev", name: "Local Dev Org", slug: "local-dev" }]);
      setActiveOrgId("org_dev");
      return;
    }
    try {
      const [orgsRes, invRes] = await Promise.all([
        fetch(`${controlPlaneUrl}/api/auth/organization/list`, { credentials: "include" }),
        fetch(`${controlPlaneUrl}/api/auth/organization/list-user-invitations`, {
          credentials: "include",
        }),
      ]);
      if (orgsRes.ok) {
        const data = (await orgsRes.json()) as OrgSummary[];
        setOrgs(data);
      }
      if (invRes.ok) {
        const raw = (await invRes.json()) as PendingInvite[];
        const pending = Array.isArray(raw) ? raw.filter((inv) => inv.status === "pending") : [];
        setPendingInvites(pending);
        onPendingInvitesChange?.(pending.length);
      }
    } catch {
      // Ignore if auth backend is offline
    }
  };

  const loadMembers = async (orgId: string) => {
    if (isDevMode || !orgId) {
      setMembers([]);
      return;
    }
    try {
      const res = await fetch(
        `${controlPlaneUrl}/api/auth/organization/get-full-organization?organizationId=${encodeURIComponent(orgId)}`,
        { credentials: "include" },
      );
      if (res.ok) {
        const data = (await res.json()) as { members?: OrgMember[] };
        setMembers(Array.isArray(data.members) ? data.members : []);
      } else {
        setMembers([]);
      }
    } catch {
      setMembers([]);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once when modal opens
  useEffect(() => {
    void loadOrgsAndInvites();
  }, []);

  const billingOrgKey = activeOrgId || "personal";

  const loadBilling = async (orgId: string) => {
    if (isDevMode) {
      setBillingSummary(null);
      return;
    }
    const targetOrg = orgId || "personal";
    try {
      const res = await fetch(
        `${controlPlaneUrl}/rpc/orgs/${encodeURIComponent(targetOrg)}/billing`,
        {
          credentials: "include",
        },
      );
      if (res.ok) {
        const data = (await res.json()) as {
          plan: string;
          status: string;
          seatLimit: number;
          trialEndsAt?: string | null;
          trialExpired?: boolean;
          hasStripeCustomer: boolean;
          hasSubscription: boolean;
        };
        setBillingSummary(data);
      } else {
        setBillingSummary(null);
      }
    } catch {
      setBillingSummary(null);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload members and billing when active org changes
  useEffect(() => {
    void loadMembers(activeOrgId);
    void loadBilling(activeOrgId);
  }, [activeOrgId]);

  const switchOrg = async (nextOrgId: string, knownName?: string) => {
    setActiveOrgId(nextOrgId);
    const orgName =
      knownName ?? orgs.find((o) => o.id === nextOrgId)?.name ?? (nextOrgId ? undefined : "");
    if (!isDevMode) {
      await fetch(`${controlPlaneUrl}/api/auth/organization/set-active`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId: nextOrgId || null }),
      }).catch(() => {});
    }
    onSelectOrg(nextOrgId, orgName);
  };

  const respondInvite = async (inv: PendingInvite, action: "accept" | "reject") => {
    await run(async () => {
      const endpoint =
        action === "accept"
          ? `${controlPlaneUrl}/api/auth/organization/accept-invitation`
          : `${controlPlaneUrl}/api/auth/organization/reject-invitation`;
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ invitationId: inv.id }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Failed to ${action} invitation (${res.status})`);
      }
      await loadOrgsAndInvites();
      if (action === "accept") {
        await switchOrg(inv.organizationId, inv.organizationName);
        setStatus(`Joined ${inv.organizationName ?? "organization"} as ${inv.role}.`);
      } else {
        setStatus("Invitation declined.");
      }
    });
  };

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
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        throw new Error(
          body.message ?? body.error ?? `Failed to create organization (${res.status})`,
        );
      }
      const created = (await res.json().catch(() => null)) as OrgSummary | null;
      setNewOrgName("");
      setStatus("Organization created.");
      await loadOrgsAndInvites();
      if (created?.id) {
        await switchOrg(created.id, created.name);
      }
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
          resend: true,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        throw new Error(body.message ?? body.error ?? `Failed to send invite (${res.status})`);
      }
      setStatus(`Invited ${inviteEmail.trim()} as ${inviteRole}.`);
      setInviteEmail("");
    });
  };

  const openCheckout = async () => {
    await run(async () => {
      const res = await fetch(
        `${controlPlaneUrl}/rpc/orgs/${encodeURIComponent(billingOrgKey)}/billing/checkout`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            plan: checkoutPlan,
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
    await run(async () => {
      const res = await fetch(
        `${controlPlaneUrl}/rpc/orgs/${encodeURIComponent(billingOrgKey)}/billing/portal`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ returnUrl: window.location.href }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(data.error ?? `Billing portal failed (${res.status})`);
      }
      window.location.href = data.url;
    });
  };

  const redeemVoucher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voucherCode.trim()) return;
    await run(async () => {
      const res = await fetch(
        `${controlPlaneUrl}/rpc/orgs/${encodeURIComponent(billingOrgKey)}/billing/redeem-voucher`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: voucherCode.trim() }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        label?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? `Failed to redeem voucher (${res.status})`);
      }
      setStatus(
        `Voucher ${data.code ?? voucherCode.trim()} applied: ${data.label ?? "Discount active"}.`,
      );
      setVoucherCode("");
      await loadBilling(activeOrgId);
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
    <dialog ref={dialogRef} className="ez-org-dialog" aria-labelledby="ez-org-title">
      <div className="ez-org-head">
        <div>
          <h1 id="ez-org-title">Workspace Settings</h1>
          <div className="ez-org-user">
            Signed in as <b>{userName}</b>
            {userEmail ? <span className="ez-org-email"> ({userEmail})</span> : null}
            {isDevMode ? " · Local Dev" : ""}
          </div>
        </div>
        <button
          type="button"
          className="ez-org-close"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close workspace settings"
        >
          ×
        </button>
      </div>

      <div className="ez-org-tabs" role="tablist" aria-label="Workspace settings sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "workspace"}
          className="ez-org-tab"
          onClick={() => setTab("workspace")}
        >
          Workspace
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "cloud"}
          className="ez-org-tab"
          onClick={() => setTab("cloud")}
        >
          Cloud Accounts
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "billing"}
          className="ez-org-tab"
          onClick={() => setTab("billing")}
        >
          Billing
        </button>
      </div>

      <div className="ez-org-body">
        {error && (
          <div role="alert" className="ez-org-alert err">
            {error}
          </div>
        )}
        {status && <div className="ez-org-alert ok">{status}</div>}

        {tab === "workspace" && (
          <>
            {pendingInvites.length > 0 && (
              <div className="ez-org-section">
                <h2 className="ez-org-section-title">Pending Invitations</h2>
                {pendingInvites.map((inv) => (
                  <div key={inv.id} className="ez-invite-card">
                    <div className="ez-invite-meta">
                      <strong>{inv.organizationName ?? inv.organizationId}</strong>
                      <span>Role: {inv.role}</span>
                    </div>
                    <div className="ez-invite-actions">
                      <button
                        type="button"
                        className="ez-org-btn ez-org-btn-primary"
                        disabled={busy}
                        onClick={() => void respondInvite(inv, "accept")}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className="ez-org-btn"
                        disabled={busy}
                        onClick={() => void respondInvite(inv, "reject")}
                      >
                        Decline
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="ez-org-section">
              <h2 className="ez-org-section-title">Active Organization</h2>
              <div className="ez-org-field">
                <label htmlFor="ee-active-org" className="ez-org-label">
                  Current workspace
                </label>
                <select
                  id="ee-active-org"
                  className="ez-org-select"
                  value={activeOrgId}
                  onChange={(e) => void switchOrg(e.target.value)}
                >
                  <option value="">Personal Workspace</option>
                  {orgs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({o.slug})
                    </option>
                  ))}
                </select>
              </div>
              {members.length > 0 && (
                <ul className="ez-member-list" aria-label="Organization members">
                  {members.map((m) => (
                    <li key={m.id} className="ez-member-row">
                      <span className="ez-member-name">
                        {m.user?.name ?? "Member"}
                        {m.user?.email ? (
                          <span className="ez-member-email"> · {m.user.email}</span>
                        ) : null}
                      </span>
                      <span className="ez-member-role">{m.role}</span>
                    </li>
                  ))}
                </ul>
              )}
              {!isDevMode && (
                <form onSubmit={createOrg} className="ez-org-grid-action">
                  <div className="ez-org-field">
                    <label htmlFor="ee-new-org" className="ez-org-label">
                      Create new organization
                    </label>
                    <input
                      id="ee-new-org"
                      type="text"
                      className="ez-org-input"
                      placeholder="Acme Platform"
                      value={newOrgName}
                      onChange={(e) => setNewOrgName(e.target.value)}
                      disabled={busy}
                    />
                  </div>
                  <button
                    type="submit"
                    className="ez-org-btn"
                    disabled={busy || !newOrgName.trim()}
                  >
                    Create
                  </button>
                </form>
              )}
            </div>

            <form onSubmit={sendInvite} className="ez-org-section">
              <h2 className="ez-org-section-title">Invite Teammate</h2>
              <p className="ez-org-hint">
                {activeOrgId
                  ? "Invite engineers by email with Architect, Builder, or Reviewer RBAC permissions."
                  : "Select or create an organization above to invite teammates."}
              </p>
              <div className="ez-org-grid-main">
                <div className="ez-org-field">
                  <label htmlFor="ee-invite-email" className="ez-org-label">
                    Email address
                  </label>
                  <input
                    id="ee-invite-email"
                    type="email"
                    className="ez-org-input"
                    placeholder="teammate@company.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    disabled={busy || isDevMode}
                  />
                </div>
                <div className="ez-org-field">
                  <label htmlFor="ee-invite-role" className="ez-org-label">
                    Role
                  </label>
                  <select
                    id="ee-invite-role"
                    className="ez-org-select"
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
              </div>
              <button
                type="submit"
                className="ez-org-btn ez-org-btn-primary"
                disabled={busy || isDevMode || !inviteEmail.trim() || !activeOrgId}
              >
                Send Invite
              </button>
            </form>
          </>
        )}

        {tab === "cloud" && (
          <form onSubmit={saveAccountPin} className="ez-org-section">
            <h2 className="ez-org-section-title">Cloud Account Pinning</h2>
            <p className="ez-org-hint">
              Pin each stage to verified AWS &amp; Cloudflare account IDs so deploys never target
              the wrong account. Ezzo Cloud stores zero customer cloud keys.
            </p>
            <div className="ez-org-grid-main">
              <div className="ez-org-field">
                <label htmlFor="ee-pin-stack" className="ez-org-label">
                  Stack ID
                </label>
                <input
                  id="ee-pin-stack"
                  type="text"
                  className="ez-org-input mono"
                  placeholder="Open a stack or paste stack ID"
                  value={pinStackId}
                  onChange={(e) => setPinStackId(e.target.value)}
                  disabled={busy}
                />
              </div>
              <div className="ez-org-field">
                <label htmlFor="ee-pin-stage" className="ez-org-label">
                  Stage
                </label>
                <select
                  id="ee-pin-stage"
                  className="ez-org-select"
                  value={pinStage}
                  onChange={(e) => setPinStage(e.target.value as "dev" | "staging" | "prod")}
                  disabled={busy}
                >
                  <option value="dev">dev</option>
                  <option value="staging">staging</option>
                  <option value="prod">prod</option>
                </select>
              </div>
            </div>
            <div className="ez-org-field">
              <label htmlFor="ee-aws-id" className="ez-org-label">
                AWS Account ID
              </label>
              <input
                id="ee-aws-id"
                type="text"
                className="ez-org-input mono"
                placeholder="123456789012"
                value={awsAccountId}
                onChange={(e) => setAwsAccountId(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="ez-org-field">
              <label htmlFor="ee-oidc-arn" className="ez-org-label">
                AWS OIDC Role ARN (optional)
              </label>
              <input
                id="ee-oidc-arn"
                type="text"
                className="ez-org-input mono"
                placeholder="arn:aws:iam::123456789012:role/ezzo-deploy"
                value={oidcRoleArn}
                onChange={(e) => setOidcRoleArn(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="ez-org-field">
              <label htmlFor="ee-cf-id" className="ez-org-label">
                Cloudflare Account ID (optional)
              </label>
              <input
                id="ee-cf-id"
                type="text"
                className="ez-org-input mono"
                placeholder="32-character hex account ID"
                value={cfAccountId}
                onChange={(e) => setCfAccountId(e.target.value)}
                disabled={busy}
              />
            </div>
            <button
              type="submit"
              className="ez-org-btn ez-org-btn-primary"
              disabled={busy || !pinStackId.trim()}
            >
              Save Cloud Pin
            </button>
          </form>
        )}

        {tab === "billing" && (
          <>
            <div className="ez-org-section">
              <h2 className="ez-org-section-title">Subscription &amp; Seats (Stripe)</h2>
              {billingSummary && (
                <p className="ez-org-hint" style={{ marginBottom: 8 }}>
                  Current plan:{" "}
                  <strong style={{ textTransform: "capitalize" }}>{billingSummary.plan}</strong> ·
                  Status:{" "}
                  <strong>
                    {billingSummary.trialExpired ? "trial expired" : billingSummary.status}
                  </strong>{" "}
                  · Seat limit: <strong>{billingSummary.seatLimit}</strong>
                  {billingSummary.status === "trialing" && (
                    <>
                      {" "}
                      ·{" "}
                      {billingSummary.trialEndsAt ? (
                        <>
                          {billingSummary.trialExpired ? "Trial ended " : "Trial ends "}
                          <strong>
                            {new Date(billingSummary.trialEndsAt).toLocaleDateString()}
                          </strong>
                        </>
                      ) : (
                        <span>Trial (no end date set)</span>
                      )}
                    </>
                  )}
                </p>
              )}
              <p className="ez-org-hint">
                Upgrade or manage seats, invoices, and payment methods via Stripe. Promo &amp;
                voucher codes are also accepted directly on Stripe Checkout.
              </p>
              <div className="ez-org-grid-main" style={{ marginBottom: 10 }}>
                <div className="ez-org-field">
                  <label htmlFor="ee-plan" className="ez-org-label">
                    Plan
                  </label>
                  <select
                    id="ee-plan"
                    className="ez-org-select"
                    value={checkoutPlan}
                    onChange={(e) => setCheckoutPlan(e.target.value as "team" | "enterprise")}
                    disabled={busy}
                  >
                    <option value="team">Team (€19 / seat / mo)</option>
                    <option value="enterprise">Enterprise (€69 / seat / mo)</option>
                  </select>
                </div>
                <div className="ez-org-field">
                  <label htmlFor="ee-seats" className="ez-org-label">
                    Seats
                  </label>
                  <input
                    id="ee-seats"
                    type="number"
                    className="ez-org-input"
                    min={1}
                    max={500}
                    value={seats}
                    onChange={(e) => setSeats(Math.max(1, Number(e.target.value) || 1))}
                    disabled={busy}
                  />
                </div>
              </div>
              <div className="ez-org-billing-row">
                <button
                  type="button"
                  className="ez-org-btn ez-org-btn-primary"
                  onClick={() => void openCheckout()}
                  disabled={busy || isDevMode}
                >
                  Upgrade to {checkoutPlan === "enterprise" ? "Enterprise" : "Team"}
                </button>
                <button
                  type="button"
                  className="ez-org-btn"
                  onClick={() => void openPortal()}
                  disabled={busy || isDevMode}
                >
                  Billing Portal
                </button>
              </div>
            </div>

            <form onSubmit={(e) => void redeemVoucher(e)} className="ez-org-section">
              <h2 className="ez-org-section-title">Redeem Voucher / Promo Code</h2>
              <p className="ez-org-hint">
                Already subscribed? Apply a Stripe voucher code directly to your active
                subscription. New subscribers can also enter it at Stripe Checkout.
              </p>
              <div className="ez-org-grid-action">
                <input
                  type="text"
                  className="ez-org-input mono"
                  placeholder="EZZO-XXXXXXXX"
                  value={voucherCode}
                  onChange={(e) => setVoucherCode(e.target.value)}
                  disabled={busy || isDevMode}
                />
                <button
                  type="submit"
                  className="ez-org-btn ez-org-btn-primary"
                  disabled={busy || isDevMode || !voucherCode.trim()}
                >
                  Redeem
                </button>
              </div>
            </form>
          </>
        )}
      </div>

      <div className="ez-org-foot">
        <button type="button" className="ez-org-btn ez-org-btn-danger" onClick={onSignOut}>
          Sign out
        </button>
        <button type="button" className="ez-org-btn" onClick={() => dialogRef.current?.close()}>
          Done
        </button>
      </div>
    </dialog>
  );
}
