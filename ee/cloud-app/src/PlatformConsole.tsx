import { useCallback, useEffect, useState } from "react";
import "./platformConsole.css";

interface PlatformOrgSummary {
  id: string;
  slug: string;
  name: string;
  kind?: "personal" | "team";
  ownerName?: string | null;
  ownerEmail?: string | null;
  plan: "free" | "team" | "enterprise";
  status: "active" | "trialing" | "past_due" | "canceled";
  seatLimit: number;
  graceUntil?: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  memberCount: number;
  stackCount: number;
  suspendedAt: string | null;
  suspensionReason: string | null;
  createdAt: string;
}

interface PlatformOrgDetail {
  org: PlatformOrgSummary;
  entitlement: {
    orgId: string;
    plan: "free" | "team" | "enterprise";
    status: "active" | "trialing" | "past_due" | "canceled";
    seatLimit: number;
    graceUntil?: string | null;
    stripeCustomerId?: string;
    stripeSubscriptionId?: string;
  };
  members: Array<{
    userId: string;
    role: string;
    name?: string | null;
    email?: string | null;
  }>;
  stacks: Array<{ id: string; name: string; slug: string }>;
  audit: PlatformAuditEntry[];
}

interface VoucherItem {
  id: string;
  code: string;
  active: boolean;
  label: string;
  customerId: string | null;
  timesRedeemed: number;
  maxRedemptions: number | null;
  expiresAt: string | null;
  createdAt: string | null;
  appliedToSubscription: boolean;
}

interface PlatformAuditEntry {
  id: string;
  actorUserId: string;
  actorEmail: string;
  action: string;
  orgId?: string | null;
  details?: Record<string, unknown> | null;
  createdAt: string;
}

export interface PlatformConsoleProps {
  controlPlaneUrl: string;
  adminEmail?: string;
  billingConfigured: boolean;
  onClose: () => void;
}

const fmtDate = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : "—";

const toDateInput = (iso?: string | null) => (iso ? iso.slice(0, 10) : "");

const isTrialExpired = (status: string, graceUntil?: string | null) =>
  status === "trialing" && Boolean(graceUntil) && Date.parse(graceUntil!) <= Date.now();

function VoucherCreator({
  controlPlaneUrl,
  orgId,
  billingConfigured,
  onCreated,
}: {
  controlPlaneUrl: string;
  orgId?: string;
  billingConfigured: boolean;
  onCreated: (code: string, label: string) => void;
}) {
  const [kind, setKind] = useState<"percent" | "amount">("percent");
  const [value, setValue] = useState("100");
  const [duration, setDuration] = useState<"once" | "repeating" | "forever">("once");
  const [months, setMonths] = useState("3");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [maxRedemptions, setMaxRedemptions] = useState(orgId ? "1" : "25");
  const [expiresAt, setExpiresAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [lastCreated, setLastCreated] = useState<{ code: string; label: string } | null>(null);

  const num = Number(value.replace(",", "."));
  const invalid =
    !billingConfigured ||
    !Number.isFinite(num) ||
    num <= 0 ||
    (kind === "percent" && num > 100) ||
    (duration === "repeating" && !(Number(months) >= 1));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    setBusy(true);
    setErr(null);
    setLastCreated(null);
    try {
      const res = await fetch(`${controlPlaneUrl}/rpc/platform/vouchers`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(orgId ? { orgId } : {}),
          kind,
          value: kind === "amount" ? Math.round(num * 100) : num,
          duration,
          ...(duration === "repeating" ? { durationMonths: Number(months) } : {}),
          ...(code.trim() ? { code: code.trim() } : {}),
          ...(name.trim() ? { name: name.trim() } : {}),
          maxRedemptions: Math.max(1, Number(maxRedemptions) || 1),
          ...(expiresAt ? { expiresAt: new Date(`${expiresAt}T23:59:59Z`).toISOString() } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        label?: string;
        error?: string;
      };
      if (!res.ok || !data.code) {
        throw new Error(data.error ?? `Failed to create voucher (${res.status})`);
      }
      setLastCreated({ code: data.code, label: data.label ?? "" });
      setCode("");
      onCreated(data.code, data.label ?? "");
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="ez-pc-card" onSubmit={(e) => void submit(e)}>
      <h3>{orgId ? "Issue Org-Reserved Stripe Voucher" : "Create Global Stripe Voucher"}</h3>
      <p className="ez-pc-muted" style={{ marginTop: 0 }}>
        {orgId
          ? "Locked to this organization's Stripe customer — cannot be shared with other orgs."
          : "Usable by any organization on Stripe Checkout or inside Workspace Settings → Billing."}
      </p>
      {!billingConfigured && (
        <div className="ez-pc-alert err">
          Stripe billing is not configured on this control plane (`STRIPE_SECRET_KEY` missing).
        </div>
      )}
      {err && <div className="ez-pc-alert err">{err}</div>}
      <div className="ez-pc-grid">
        <label className="ez-pc-field">
          <span>Discount Type</span>
          <select
            className="ez-pc-select"
            value={kind}
            onChange={(e) => setKind(e.target.value as "percent" | "amount")}
          >
            <option value="percent">Percent (%)</option>
            <option value="amount">Fixed amount (€ EUR)</option>
          </select>
        </label>
        <label className="ez-pc-field">
          <span>{kind === "percent" ? "Percent off (1–100)" : "Amount off (€)"}</span>
          <input
            className="ez-pc-input"
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={kind === "percent" ? "100" : "19"}
          />
        </label>
        <label className="ez-pc-field">
          <span>Duration</span>
          <select
            className="ez-pc-select"
            value={duration}
            onChange={(e) => setDuration(e.target.value as "once" | "repeating" | "forever")}
          >
            <option value="once">Once (next invoice)</option>
            <option value="repeating">Repeating (months)</option>
            <option value="forever">Forever</option>
          </select>
        </label>
        {duration === "repeating" && (
          <label className="ez-pc-field">
            <span>Months</span>
            <input
              className="ez-pc-input"
              inputMode="numeric"
              value={months}
              onChange={(e) => setMonths(e.target.value)}
            />
          </label>
        )}
        <label className="ez-pc-field">
          <span>Code (blank = auto EZZO-XXXXXXXX)</span>
          <input
            className="ez-pc-input ez-pc-mono"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="EZZO-LAUNCH100"
          />
        </label>
        <label className="ez-pc-field">
          <span>Max Redemptions</span>
          <input
            className="ez-pc-input"
            inputMode="numeric"
            value={maxRedemptions}
            onChange={(e) => setMaxRedemptions(e.target.value)}
          />
        </label>
        <label className="ez-pc-field">
          <span>Expires (optional)</span>
          <input
            type="date"
            className="ez-pc-input"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
          />
        </label>
        <label className="ez-pc-field">
          <span>Internal Label (optional)</span>
          <input
            className="ez-pc-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Prod QA / Early Adopter"
          />
        </label>
      </div>
      <div className="ez-pc-row" style={{ marginTop: 12 }}>
        <button type="submit" className="ez-pc-btn primary" disabled={busy || invalid}>
          {busy ? "Creating in Stripe…" : "Create Voucher"}
        </button>
        {lastCreated && (
          <div style={{ fontSize: 13 }}>
            Created: <strong className="ez-pc-mono">{lastCreated.code}</strong>{" "}
            <span className="ez-pc-muted">({lastCreated.label})</span>{" "}
            <button
              type="button"
              className="ez-pc-btn"
              onClick={() => void navigator.clipboard?.writeText(lastCreated.code)}
            >
              Copy
            </button>
          </div>
        )}
      </div>
    </form>
  );
}

export function PlatformConsole({
  controlPlaneUrl,
  adminEmail,
  billingConfigured,
  onClose,
}: PlatformConsoleProps) {
  const [tab, setTab] = useState<"orgs" | "vouchers" | "audit">("orgs");
  const [orgs, setOrgs] = useState<PlatformOrgSummary[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "suspended">("all");
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [orgDetail, setOrgDetail] = useState<PlatformOrgDetail | null>(null);
  const [orgVouchers, setOrgVouchers] = useState<VoucherItem[]>([]);
  const [globalVouchers, setGlobalVouchers] = useState<VoucherItem[]>([]);
  const [auditEntries, setAuditEntries] = useState<PlatformAuditEntry[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  // Entitlement override form state
  const [editPlan, setEditPlan] = useState<"free" | "team" | "enterprise">("free");
  const [editStatus, setEditStatus] = useState<"active" | "trialing" | "past_due" | "canceled">(
    "active",
  );
  const [editSeats, setEditSeats] = useState("1");
  const [editTrialEnds, setEditTrialEnds] = useState("");
  const [suspendReason, setSuspendReason] = useState("");

  const loadOrgs = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set("search", search.trim());
      if (statusFilter !== "all") qs.set("status", statusFilter);
      const res = await fetch(`${controlPlaneUrl}/rpc/platform/orgs?${qs.toString()}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Failed to load organizations (${res.status})`);
      const data = (await res.json()) as { orgs: PlatformOrgSummary[] };
      setOrgs(data.orgs ?? []);
    } catch (e) {
      setNotice({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, [controlPlaneUrl, search, statusFilter]);

  const loadGlobalVouchers = useCallback(async () => {
    if (!billingConfigured) return;
    setLoading(true);
    try {
      const res = await fetch(`${controlPlaneUrl}/rpc/platform/vouchers`, {
        credentials: "include",
      });
      const data = (await res.json().catch(() => ({}))) as {
        vouchers?: VoucherItem[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? `Failed to load vouchers (${res.status})`);
      setGlobalVouchers(data.vouchers ?? []);
    } catch (e) {
      setNotice({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, [billingConfigured, controlPlaneUrl]);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${controlPlaneUrl}/rpc/platform/audit?limit=100`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Failed to load audit log (${res.status})`);
      const data = (await res.json()) as { entries: PlatformAuditEntry[] };
      setAuditEntries(data.entries ?? []);
    } catch (e) {
      setNotice({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, [controlPlaneUrl]);

  const loadOrgDetail = useCallback(
    async (orgId: string) => {
      try {
        const [detailRes, vouchersRes] = await Promise.all([
          fetch(`${controlPlaneUrl}/rpc/platform/orgs/${encodeURIComponent(orgId)}`, {
            credentials: "include",
          }),
          billingConfigured
            ? fetch(`${controlPlaneUrl}/rpc/platform/vouchers?orgId=${encodeURIComponent(orgId)}`, {
                credentials: "include",
              })
            : Promise.resolve(null),
        ]);
        if (!detailRes.ok) throw new Error(`Failed to load org details (${detailRes.status})`);
        const detail = (await detailRes.json()) as PlatformOrgDetail;
        setOrgDetail(detail);
        setEditPlan(detail.entitlement.plan);
        setEditStatus(detail.entitlement.status);
        setEditSeats(String(detail.entitlement.seatLimit));
        setEditTrialEnds(toDateInput(detail.entitlement.graceUntil));
        if (vouchersRes?.ok) {
          const vData = (await vouchersRes.json()) as { vouchers: VoucherItem[] };
          setOrgVouchers(vData.vouchers ?? []);
        } else {
          setOrgVouchers([]);
        }
      } catch (e) {
        setNotice({ kind: "err", text: e instanceof Error ? e.message : String(e) });
      }
    },
    [billingConfigured, controlPlaneUrl],
  );

  useEffect(() => {
    if (tab === "orgs") void loadOrgs();
    else if (tab === "vouchers") void loadGlobalVouchers();
    else void loadAudit();
  }, [tab, loadOrgs, loadGlobalVouchers, loadAudit]);

  useEffect(() => {
    if (selectedOrgId) void loadOrgDetail(selectedOrgId);
    else setOrgDetail(null);
  }, [selectedOrgId, loadOrgDetail]);

  const saveEntitlement = async () => {
    if (!selectedOrgId) return;
    const seatLimit = Math.max(1, Number(editSeats) || 1);
    const res = await fetch(
      `${controlPlaneUrl}/rpc/platform/orgs/${encodeURIComponent(selectedOrgId)}/entitlement`,
      {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          plan: editPlan,
          status: editStatus,
          seatLimit,
          graceUntil: editTrialEnds ? new Date(`${editTrialEnds}T23:59:59Z`).toISOString() : null,
        }),
      },
    );
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setNotice({ kind: "err", text: data.error ?? "Failed to update entitlement" });
      return;
    }
    setNotice({
      kind: "ok",
      text: `Updated plan to ${editPlan} (${editStatus}, ${seatLimit} seats).`,
    });
    await Promise.all([loadOrgDetail(selectedOrgId), loadOrgs()]);
  };

  const toggleSuspend = async (suspend: boolean) => {
    if (!selectedOrgId) return;
    const path = suspend ? "suspend" : "reactivate";
    const res = await fetch(
      `${controlPlaneUrl}/rpc/platform/orgs/${encodeURIComponent(selectedOrgId)}/${path}`,
      {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        ...(suspend ? { body: JSON.stringify({ reason: suspendReason.trim() }) } : {}),
      },
    );
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setNotice({ kind: "err", text: data.error ?? `Failed to ${path} organization` });
      return;
    }
    setSuspendReason("");
    setNotice({
      kind: "ok",
      text: suspend ? "Organization suspended." : "Organization reactivated.",
    });
    await Promise.all([loadOrgDetail(selectedOrgId), loadOrgs()]);
  };

  const revokeVoucher = async (
    promotionCodeId: string,
    opts: { orgId?: string; removeFromSubscription: boolean },
  ) => {
    const res = await fetch(
      `${controlPlaneUrl}/rpc/platform/vouchers/${encodeURIComponent(promotionCodeId)}/revoke`,
      {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(opts),
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      code?: string;
      removedFromSubscription?: boolean;
      error?: string;
    };
    if (!res.ok) {
      setNotice({ kind: "err", text: data.error ?? "Failed to revoke voucher" });
      return;
    }
    setNotice({
      kind: "ok",
      text: data.removedFromSubscription
        ? `Revoked ${data.code} and removed discount from active subscription.`
        : `Revoked voucher ${data.code}.`,
    });
    if (opts.orgId) await loadOrgDetail(opts.orgId);
    if (tab === "vouchers") await loadGlobalVouchers();
  };

  return (
    <div className="ez-pc-overlay" role="dialog" aria-label="Platform Management Console">
      <header className="ez-pc-header">
        <div className="ez-pc-brand">
          <span className="ez-pc-badge">Platform Admin</span>
          <h1 className="ez-pc-title">Ezzo Cloud Operator Console</h1>
          {adminEmail && <span className="ez-pc-muted">· {adminEmail}</span>}
        </div>
        <button type="button" className="ez-pc-btn" onClick={onClose}>
          Back to Workspace
        </button>
      </header>

      <nav className="ez-pc-tabs">
        <button
          type="button"
          className={`ez-pc-tab ${tab === "orgs" ? "active" : ""}`}
          onClick={() => setTab("orgs")}
        >
          Organizations
        </button>
        <button
          type="button"
          className={`ez-pc-tab ${tab === "vouchers" ? "active" : ""}`}
          onClick={() => setTab("vouchers")}
        >
          Stripe Vouchers
        </button>
        <button
          type="button"
          className={`ez-pc-tab ${tab === "audit" ? "active" : ""}`}
          onClick={() => setTab("audit")}
        >
          Audit Log
        </button>
      </nav>

      <main className="ez-pc-body">
        {notice && (
          <div className={`ez-pc-alert ${notice.kind}`}>
            <span>{notice.text}</span>
            <button type="button" className="ez-pc-btn" onClick={() => setNotice(null)}>
              ×
            </button>
          </div>
        )}

        {tab === "orgs" && (
          <>
            <div className="ez-pc-toolbar">
              <input
                className="ez-pc-input"
                style={{ minWidth: 260 }}
                placeholder="Search org, slug, or owner email…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                className="ez-pc-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "suspended")}
              >
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
              <button type="button" className="ez-pc-btn" onClick={() => void loadOrgs()}>
                {loading ? "Loading…" : "Refresh"}
              </button>
            </div>

            <div className="ez-pc-table-wrap">
              <table className="ez-pc-table">
                <thead>
                  <tr>
                    <th>Organization</th>
                    <th>Owner</th>
                    <th>Plan</th>
                    <th>Status</th>
                    <th>Seats</th>
                    <th>Members</th>
                    <th>Stacks</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {orgs.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="ez-pc-muted">
                        {loading ? "Loading organizations…" : "No organizations found."}
                      </td>
                    </tr>
                  ) : (
                    orgs.map((org) => (
                      <tr
                        key={org.id}
                        className="clickable"
                        onClick={() => setSelectedOrgId(org.id)}
                      >
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <strong>{org.name}</strong>
                            <span className="ez-pc-pill">
                              {org.kind === "team" ? "Team" : "Personal"}
                            </span>
                          </div>
                          <div className="ez-pc-muted ez-pc-mono" style={{ fontSize: 11 }}>
                            {org.slug}
                          </div>
                        </td>
                        <td>
                          <div>{org.ownerName || "—"}</div>
                          {org.ownerEmail && (
                            <div className="ez-pc-muted" style={{ fontSize: 11.5 }}>
                              {org.ownerEmail}
                            </div>
                          )}
                        </td>
                        <td>
                          <span className={`ez-pc-pill ${org.plan}`}>{org.plan}</span>
                        </td>
                        <td>
                          {org.suspendedAt ? (
                            <span className="ez-pc-pill suspended">suspended</span>
                          ) : isTrialExpired(org.status, org.graceUntil) ? (
                            <span className="ez-pc-pill canceled">trial expired</span>
                          ) : (
                            <span className={`ez-pc-pill ${org.status}`}>
                              {org.status}
                              {org.status === "trialing" && org.graceUntil
                                ? ` · ends ${toDateInput(org.graceUntil)}`
                                : ""}
                            </span>
                          )}
                        </td>
                        <td>{org.seatLimit}</td>
                        <td>{org.memberCount}</td>
                        <td>{org.stackCount}</td>
                        <td className="ez-pc-muted">{fmtDate(org.createdAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "vouchers" && (
          <>
            <VoucherCreator
              controlPlaneUrl={controlPlaneUrl}
              billingConfigured={billingConfigured}
              onCreated={(code, label) => {
                setNotice({
                  kind: "ok",
                  text: `Created global Stripe voucher ${code} (${label}).`,
                });
                void loadGlobalVouchers();
              }}
            />

            <div className="ez-pc-card">
              <div className="ez-pc-row" style={{ marginBottom: 10 }}>
                <h3 style={{ margin: 0 }}>All Stripe Promotion Codes</h3>
                <button
                  type="button"
                  className="ez-pc-btn"
                  onClick={() => void loadGlobalVouchers()}
                  disabled={!billingConfigured}
                >
                  Refresh
                </button>
              </div>
              {globalVouchers.length === 0 ? (
                <p className="ez-pc-muted">No promotion codes found in Stripe.</p>
              ) : (
                globalVouchers.map((v) => (
                  <div key={v.id} className="ez-pc-voucher-item">
                    <div>
                      <strong className="ez-pc-mono">{v.code}</strong>{" "}
                      <span className="ez-pc-muted">
                        · {v.label} · used {v.timesRedeemed}
                        {v.maxRedemptions ? `/${v.maxRedemptions}` : ""}
                        {v.customerId ? ` · reserved (${v.customerId})` : " · global"}
                        {v.expiresAt ? ` · expires ${fmtDate(v.expiresAt)}` : ""}
                      </span>{" "}
                      {v.active ? (
                        <span className="ez-pc-pill active">active</span>
                      ) : (
                        <span className="ez-pc-pill revoked">revoked</span>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="ez-pc-btn"
                        onClick={() => void navigator.clipboard?.writeText(v.code)}
                      >
                        Copy
                      </button>
                      {v.active && (
                        <button
                          type="button"
                          className="ez-pc-btn danger"
                          onClick={() =>
                            void revokeVoucher(v.id, { removeFromSubscription: false })
                          }
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === "audit" && (
          <div className="ez-pc-table-wrap">
            <table className="ez-pc-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Operator</th>
                  <th>Action</th>
                  <th>Org</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {auditEntries.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="ez-pc-muted">
                      No platform operator actions logged yet.
                    </td>
                  </tr>
                ) : (
                  auditEntries.map((entry) => (
                    <tr key={entry.id}>
                      <td className="ez-pc-muted">{fmtDate(entry.createdAt)}</td>
                      <td>{entry.actorEmail}</td>
                      <td className="ez-pc-mono">{entry.action}</td>
                      <td className="ez-pc-mono ez-pc-muted">
                        {entry.orgId ? entry.orgId.slice(0, 8) : "—"}
                      </td>
                      <td className="ez-pc-mono ez-pc-muted" style={{ fontSize: 11.5 }}>
                        {entry.details ? JSON.stringify(entry.details) : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </main>

      {selectedOrgId && orgDetail && (
        <div
          className="ez-pc-detail-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${orgDetail.org.name} details`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedOrgId(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setSelectedOrgId(null);
          }}
        >
          <div className="ez-pc-detail-drawer">
            <div className="ez-pc-detail-head">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <h2 style={{ margin: 0, fontSize: 16 }}>{orgDetail.org.name}</h2>
                  <span className="ez-pc-pill">
                    {orgDetail.org.kind === "team" ? "Team Org" : "Personal Workspace"}
                  </span>
                </div>
                <div className="ez-pc-muted" style={{ fontSize: 12, marginTop: 3 }}>
                  Owner:{" "}
                  <strong style={{ color: "var(--ink)" }}>
                    {orgDetail.org.ownerName || "Unknown"}
                  </strong>
                  {orgDetail.org.ownerEmail ? ` (${orgDetail.org.ownerEmail})` : ""} · Created{" "}
                  {fmtDate(orgDetail.org.createdAt)}
                </div>
                <div className="ez-pc-muted ez-pc-mono" style={{ fontSize: 11, marginTop: 2 }}>
                  ID: {orgDetail.org.id} · Slug: {orgDetail.org.slug}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="ez-pc-btn"
                  onClick={() => void navigator.clipboard?.writeText(orgDetail.org.id)}
                  title="Copy organization UUID"
                >
                  Copy ID
                </button>
                <button type="button" className="ez-pc-btn" onClick={() => setSelectedOrgId(null)}>
                  Close
                </button>
              </div>
            </div>

            <div className="ez-pc-detail-body">
              <div className="ez-pc-card">
                <h3>Subscription &amp; Entitlement Override</h3>
                <div className="ez-pc-grid">
                  <label className="ez-pc-field">
                    <span>Plan</span>
                    <select
                      className="ez-pc-select"
                      value={editPlan}
                      onChange={(e) =>
                        setEditPlan(e.target.value as "free" | "team" | "enterprise")
                      }
                    >
                      <option value="free">free</option>
                      <option value="team">team</option>
                      <option value="enterprise">enterprise</option>
                    </select>
                  </label>
                  <label className="ez-pc-field">
                    <span>Status</span>
                    <select
                      className="ez-pc-select"
                      value={editStatus}
                      onChange={(e) =>
                        setEditStatus(
                          e.target.value as "active" | "trialing" | "past_due" | "canceled",
                        )
                      }
                    >
                      <option value="active">active</option>
                      <option value="trialing">trialing</option>
                      <option value="past_due">past_due</option>
                      <option value="canceled">canceled</option>
                    </select>
                  </label>
                  <label className="ez-pc-field">
                    <span>Seat Limit</span>
                    <input
                      className="ez-pc-input"
                      inputMode="numeric"
                      value={editSeats}
                      onChange={(e) => setEditSeats(e.target.value)}
                    />
                  </label>
                  <label className="ez-pc-field">
                    <span>Trial Ends (blank = no expiry)</span>
                    <input
                      type="date"
                      className="ez-pc-input"
                      value={editTrialEnds}
                      onChange={(e) => setEditTrialEnds(e.target.value)}
                    />
                  </label>
                </div>
                <div className="ez-pc-row" style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className="ez-pc-btn primary"
                    onClick={() => void saveEntitlement()}
                  >
                    Save Entitlement
                  </button>
                  <span className="ez-pc-muted ez-pc-mono" style={{ fontSize: 11 }}>
                    Customer: {orgDetail.org.stripeCustomerId ?? "none"}
                  </span>
                </div>
              </div>

              <VoucherCreator
                controlPlaneUrl={controlPlaneUrl}
                orgId={selectedOrgId}
                billingConfigured={billingConfigured}
                onCreated={(code, label) => {
                  setNotice({
                    kind: "ok",
                    text: `Issued voucher ${code} (${label}) for ${orgDetail.org.name}.`,
                  });
                  void loadOrgDetail(selectedOrgId);
                }}
              />

              <div className="ez-pc-card">
                <h3>Vouchers Reserved for This Org</h3>
                {orgVouchers.length === 0 ? (
                  <p className="ez-pc-muted">No org-reserved vouchers yet.</p>
                ) : (
                  orgVouchers.map((v) => (
                    <div key={v.id} className="ez-pc-voucher-item">
                      <div>
                        <strong className="ez-pc-mono">{v.code}</strong>{" "}
                        <span className="ez-pc-muted">
                          · {v.label} · used {v.timesRedeemed}
                          {v.maxRedemptions ? `/${v.maxRedemptions}` : ""}
                        </span>{" "}
                        {v.appliedToSubscription && (
                          <span className="ez-pc-pill active">applied</span>
                        )}
                        {!v.active && <span className="ez-pc-pill revoked">revoked</span>}
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        {v.active && (
                          <button
                            type="button"
                            className="ez-pc-btn"
                            onClick={() =>
                              void revokeVoucher(v.id, {
                                orgId: selectedOrgId,
                                removeFromSubscription: false,
                              })
                            }
                          >
                            Revoke
                          </button>
                        )}
                        {v.appliedToSubscription && (
                          <button
                            type="button"
                            className="ez-pc-btn danger"
                            onClick={() =>
                              void revokeVoucher(v.id, {
                                orgId: selectedOrgId,
                                removeFromSubscription: true,
                              })
                            }
                          >
                            Remove from Sub
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="ez-pc-card">
                <h3>
                  Members ({orgDetail.members.length}) &amp; Stacks ({orgDetail.stacks.length})
                </h3>
                {orgDetail.members.map((m) => (
                  <div
                    key={m.userId}
                    className="ez-pc-row"
                    style={{ padding: "4px 0", fontSize: 13 }}
                  >
                    <span>
                      {m.name || m.userId}{" "}
                      {m.email ? <span className="ez-pc-muted">({m.email})</span> : null}
                    </span>
                    <span className="ez-pc-pill">{m.role}</span>
                  </div>
                ))}
                {orgDetail.stacks.length > 0 && (
                  <div
                    style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--line)" }}
                  >
                    <div className="ez-pc-muted" style={{ marginBottom: 4, fontWeight: 600 }}>
                      Stacks
                    </div>
                    {orgDetail.stacks.map((s) => (
                      <div
                        key={s.id}
                        className="ez-pc-row"
                        style={{ padding: "3px 0", fontSize: 12.5 }}
                      >
                        <span>{s.name}</span>
                        <span className="ez-pc-muted ez-pc-mono" style={{ fontSize: 11 }}>
                          {s.id}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="ez-pc-card">
                <h3>
                  {orgDetail.org.suspendedAt ? "Organization Suspended" : "Suspend Organization"}
                </h3>
                {orgDetail.org.suspendedAt ? (
                  <>
                    <p className="ez-pc-muted">
                      Suspended since {fmtDate(orgDetail.org.suspendedAt)}:{" "}
                      {orgDetail.org.suspensionReason}
                    </p>
                    <button
                      type="button"
                      className="ez-pc-btn primary"
                      onClick={() => void toggleSuspend(false)}
                    >
                      Reactivate Organization
                    </button>
                  </>
                ) : (
                  <div className="ez-pc-row">
                    <input
                      className="ez-pc-input"
                      style={{ flex: 1 }}
                      placeholder="Suspension reason (min 3 chars)…"
                      value={suspendReason}
                      onChange={(e) => setSuspendReason(e.target.value)}
                    />
                    <button
                      type="button"
                      className="ez-pc-btn danger"
                      disabled={suspendReason.trim().length < 3}
                      onClick={() => void toggleSuspend(true)}
                    >
                      Suspend
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
