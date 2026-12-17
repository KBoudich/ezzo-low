import { createCloudWorkspaceBackend } from "@ezzo-low/ee-collab-web";
import { App } from "@ezzo-low/web/App";
import { WorkspaceBackendProvider } from "@ezzo-low/web/workspaceBackend";
import { useEffect, useMemo, useState } from "react";
import { type AuthProvidersState, LandingPage } from "./LandingPage";
import { OrgModal } from "./OrgModal";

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

  const backend = useMemo(() => {
    if (!user) return null;
    const isDevBypass = ALLOW_LOCAL_DEV_MODE && user.id.startsWith("dev_");
    return createCloudWorkspaceBackend({
      roomBaseUrl: ROOM_URL,
      controlPlaneBaseUrl: CONTROL_PLANE_URL,
      localUser: { userId: user.id, name: user.name },
      useRemoteStacks: !isDevBypass,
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
          throw new Error(body.error ?? `Failed to get room token (${res.status})`);
        }
        return (await res.json()) as { token: string; roomId: string };
      },
    });
  }, [user]);

  if (checking) {
    return (
      <div style={{ padding: "48px", fontFamily: "system-ui, sans-serif", color: "var(--muted)" }}>
        Connecting to Ezzo Cloud…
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

  return (
    <WorkspaceBackendProvider backend={backend}>
      <App />
      <button
        type="button"
        onClick={() => setOrgModalOpen(true)}
        title="Organization, invites, and Stripe billing"
        style={{
          position: "fixed",
          bottom: "12px",
          left: "12px",
          zIndex: 90,
          fontSize: "11px",
          padding: "5px 10px",
          borderRadius: "999px",
        }}
      >
        Org &amp; Billing · {user.name}
      </button>
      {orgModalOpen && (
        <OrgModal
          controlPlaneUrl={CONTROL_PLANE_URL}
          userName={user.name}
          isDevMode={ALLOW_LOCAL_DEV_MODE && user.id.startsWith("dev_")}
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
              window.location.hash = "";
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
