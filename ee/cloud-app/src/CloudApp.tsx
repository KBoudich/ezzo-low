import { createCloudWorkspaceBackend } from "@ezzo-low/ee-collab-web";
import { App } from "@ezzo-low/web/App";
import { WorkspaceBackendProvider } from "@ezzo-low/web/workspaceBackend";
import { useEffect, useMemo, useState } from "react";
import { type AuthProvidersState, LandingPage } from "./LandingPage";
import { OrgModal } from "./OrgModal";
import { PlatformConsole } from "./PlatformConsole";
import "./orgModal.css";

interface SessionUser {
  id: string;
  name: string;
  email: string;
}

interface AuthConfig {
  providers: AuthProvidersState;
}

const CONTROL_PLANE_URL = (
  import.meta.env.VITE_CONTROL_PLANE_URL ?? "http://127.0.0.1:8787"
).replace(/\/+$/, "");

const ROOM_URL = (import.meta.env.VITE_ROOM_URL ?? CONTROL_PLANE_URL).replace(/\/+$/, "");
const ALLOW_LOCAL_DEV_MODE = import.meta.env.DEV;

/**
 * Ezzo Cloud Shell:
 * - Renders the Ezzo Cloud landing page with an OAuth-only (GitHub & GitLab) auth modal when signed out
 * - Authenticates via self-hosted MIT `better-auth` (`/api/auth/*`) on `ee/control-plane`
 * - Restricts `?devUser=` & Local Dev Mode strictly to `import.meta.env.DEV`
 * - Mounts `@ezzo-low/web`'s `<App />` inside `<WorkspaceBackendProvider>` with `CloudWorkspaceBackend`
 */
export function CloudApp() {
  const [user, setUser] = useState<SessionUser | null>(() => {
    if (!ALLOW_LOCAL_DEV_MODE) return null;
    const params = new URLSearchParams(window.location.search);
    const devUser = params.get("devUser");
    if (devUser) {
      return { id: `dev_${devUser.toLowerCase()}`, name: devUser, email: `${devUser}@local.dev` };
    }
    return null;
  });
  const [checking, setChecking] = useState(!user);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [providers, setProviders] = useState<AuthProvidersState>({
    github: false,
    gitlab: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [orgModalOpen, setOrgModalOpen] = useState(false);
  const [platformConsoleOpen, setPlatformConsoleOpen] = useState(
    () => window.location.hash === "#/platform",
  );
  const [platformAccess, setPlatformAccess] = useState<{
    isPlatformAdmin: boolean;
    email?: string;
    billingConfigured: boolean;
  }>({ isPlatformAdmin: false, billingConfigured: false });
  const [activeOrgId, setActiveOrgId] = useState<string>(() => {
    try {
      return localStorage.getItem("ezzo-cloud.activeOrgId") ?? "";
    } catch {
      return "";
    }
  });
  const [activeOrgName, setActiveOrgName] = useState<string>(() => {
    try {
      return localStorage.getItem("ezzo-cloud.activeOrgName") ?? "";
    } catch {
      return "";
    }
  });
  const [pendingInvitesCount, setPendingInvitesCount] = useState(0);
  const [inStackView, setInStackView] = useState(() => window.location.hash.startsWith("#/stack/"));

  useEffect(() => {
    const syncHash = () => {
      setInStackView(window.location.hash.startsWith("#/stack/"));
      if (window.location.hash === "#/platform") setPlatformConsoleOpen(true);
    };
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  useEffect(() => {
    if (user) return;
    let cancelled = false;
    void Promise.all([
      fetch(`${CONTROL_PLANE_URL}/api/auth/get-session`, { credentials: "include" })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null),
      fetch(`${CONTROL_PLANE_URL}/api/auth/config`, { credentials: "include" })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null),
    ])
      .then(([sessionData, configData]: [{ user?: SessionUser } | null, AuthConfig | null]) => {
        if (cancelled) return;
        if (sessionData?.user) setUser(sessionData.user);
        if (configData?.providers) setProviders(configData.providers);
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    if (!user || (ALLOW_LOCAL_DEV_MODE && user.id.startsWith("dev_"))) return;
    let cancelled = false;
    void fetch(`${CONTROL_PLANE_URL}/api/auth/organization/list-user-invitations`, {
      credentials: "include",
    })
      .then((res) => (res.ok ? res.json() : []))
      .then((data: Array<{ status?: string }>) => {
        if (cancelled || !Array.isArray(data)) return;
        setPendingInvitesCount(data.filter((inv) => inv.status === "pending").length);
      })
      .catch(() => {});
    void fetch(`${CONTROL_PLANE_URL}/rpc/platform/me`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            isPlatformAdmin?: boolean;
            email?: string;
            billingConfigured?: boolean;
          } | null,
        ) => {
          if (cancelled || !data) return;
          setPlatformAccess({
            isPlatformAdmin: Boolean(data.isPlatformAdmin),
            ...(data.email ? { email: data.email } : {}),
            billingConfigured: Boolean(data.billingConfigured),
          });
        },
      )
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user]);

  const selectOrg = (orgId: string, orgName?: string) => {
    setActiveOrgId(orgId);
    setActiveOrgName(orgId ? (orgName ?? "") : "");
    try {
      if (orgId) {
        localStorage.setItem("ezzo-cloud.activeOrgId", orgId);
        if (orgName) localStorage.setItem("ezzo-cloud.activeOrgName", orgName);
        else localStorage.removeItem("ezzo-cloud.activeOrgName");
      } else {
        localStorage.removeItem("ezzo-cloud.activeOrgId");
        localStorage.removeItem("ezzo-cloud.activeOrgName");
      }
    } catch {}
    if (window.location.hash.startsWith("#/stack/")) {
      window.location.hash = "";
    }
  };

  const backend = useMemo(() => {
    if (!user) return null;
    const isDevBypass = ALLOW_LOCAL_DEV_MODE && user.id.startsWith("dev_");
    return createCloudWorkspaceBackend({
      roomBaseUrl: ROOM_URL,
      controlPlaneBaseUrl: CONTROL_PLANE_URL,
      localUser: { userId: user.id, name: user.name },
      useRemoteStacks: !isDevBypass,
      ...(activeOrgId ? { orgId: activeOrgId } : {}),
      onOpenOrgSettings: () => setOrgModalOpen(true),
      ...(isDevBypass ? { getControlPlaneHeaders: () => ({ "x-test-user": user.id }) } : {}),
      fetchRoomToken: async (stackId, branch = "main") => {
        if (isDevBypass) {
          return { token: "", roomId: branch === "main" ? stackId : `${stackId}:${branch}` };
        }
        const res = await fetch(`${CONTROL_PLANE_URL}/rpc/rooms/token`, {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ stackId, branch }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          const err = new Error(
            body.error ?? `Failed to get room token (${res.status})`,
          ) as Error & {
            status?: number;
          };
          err.status = res.status;
          throw err;
        }
        return (await res.json()) as { token: string; roomId: string };
      },
    });
  }, [user, activeOrgId]);

  if (checking) {
    return (
      <div className="skel-cloud-boot" role="status" aria-label="Connecting to Ezzo Cloud">
        <div className="skel-boot-bar">
          <span className="skel" style={{ width: 112, height: 18, borderRadius: 6 }} />
          <span
            className="skel"
            style={{ width: 72, height: 22, borderRadius: 99, marginLeft: "auto" }}
          />
        </div>
        <div className="skel-boot-card">
          <span className="skel" style={{ width: 140, height: 20, borderRadius: 6 }} />
          <span className="skel" style={{ width: "68%", height: 13, borderRadius: 6 }} />
          <span className="skel" style={{ width: "100%", height: 38, borderRadius: 8 }} />
          <span className="skel" style={{ width: "100%", height: 54, borderRadius: 8 }} />
          <span className="skel" style={{ width: "100%", height: 54, borderRadius: 8 }} />
        </div>
      </div>
    );
  }

  if (!user || !backend) {
    const startOAuth = async (provider: "github" | "gitlab") => {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`${CONTROL_PLANE_URL}/api/auth/sign-in/social`, {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ provider, callbackURL: window.location.origin }),
        });
        const data = (await res.json().catch(() => ({}))) as { url?: string; message?: string };
        if (!res.ok || !data.url) {
          throw new Error(data.message ?? `Failed to start ${provider} sign-in`);
        }
        window.location.href = data.url;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      }
    };

    return (
      <LandingPage
        providers={providers}
        authModalOpen={authModalOpen}
        onOpenAuth={() => {
          setError(null);
          setAuthModalOpen(true);
        }}
        onCloseAuth={() => setAuthModalOpen(false)}
        onOAuthSignIn={(provider) => void startOAuth(provider)}
        busy={busy}
        error={error}
        allowLocalDevMode={ALLOW_LOCAL_DEV_MODE}
        onLocalDevLogin={() => {
          setAuthModalOpen(false);
          setUser({ id: "dev_alice", name: "Alice (Dev)", email: "alice@local.dev" });
        }}
      />
    );
  }

  const initials =
    user.name
      .trim()
      .split(/\s+/)
      .map((s) => s[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "U";

  return (
    <WorkspaceBackendProvider key={activeOrgId || "default"} backend={backend}>
      <App />
      {!inStackView && (
        <div className="ez-home-top-actions">
          {platformAccess.isPlatformAdmin && (
            <button
              type="button"
              className="ez-platform-trigger"
              onClick={() => setPlatformConsoleOpen(true)}
              title="Open Platform Management Console"
            >
              Platform Console
            </button>
          )}
          <button
            type="button"
            className="ez-home-account"
            onClick={() => setOrgModalOpen(true)}
            title="Workspace, teammates, cloud accounts, and billing"
          >
            <span className="ez-home-avatar" aria-hidden="true">
              {initials}
            </span>
            <span>
              {activeOrgId ? activeOrgName || "Organization" : "Personal"} · {user.name}
            </span>
            {pendingInvitesCount > 0 && (
              <span className="ez-invite-badge">
                {pendingInvitesCount} {pendingInvitesCount === 1 ? "invite" : "invites"}
              </span>
            )}
          </button>
        </div>
      )}
      {platformConsoleOpen && platformAccess.isPlatformAdmin && (
        <PlatformConsole
          controlPlaneUrl={CONTROL_PLANE_URL}
          {...(platformAccess.email ? { adminEmail: platformAccess.email } : {})}
          billingConfigured={platformAccess.billingConfigured}
          onClose={() => {
            setPlatformConsoleOpen(false);
            if (window.location.hash === "#/platform") window.location.hash = "";
          }}
        />
      )}
      {orgModalOpen && (
        <OrgModal
          controlPlaneUrl={CONTROL_PLANE_URL}
          userName={user.name}
          userEmail={user.email}
          isDevMode={ALLOW_LOCAL_DEV_MODE && user.id.startsWith("dev_")}
          activeOrgId={activeOrgId}
          onSelectOrg={selectOrg}
          onPendingInvitesChange={setPendingInvitesCount}
          onClose={() => setOrgModalOpen(false)}
          onSignOut={() => {
            void (async () => {
              if (!user.id.startsWith("dev_")) {
                await fetch(`${CONTROL_PLANE_URL}/api/auth/sign-out`, {
                  method: "POST",
                  credentials: "include",
                  headers: { "content-type": "application/json" },
                  body: "{}",
                }).catch(() => {});
              }
              try {
                localStorage.removeItem("ezzo-cloud.activeOrgId");
                localStorage.removeItem("ezzo-cloud.activeOrgName");
              } catch {}
              window.location.hash = "";
              setActiveOrgId("");
              setActiveOrgName("");
              setPendingInvitesCount(0);
              setOrgModalOpen(false);
              setChecking(false);
              setUser(null);
            })();
          }}
        />
      )}
    </WorkspaceBackendProvider>
  );
}
