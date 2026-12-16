import { createCloudWorkspaceBackend } from "@ezzo-low/ee-collab-web";
import { App } from "@ezzo-low/web/App";
import { WorkspaceBackendProvider } from "@ezzo-low/web/workspaceBackend";
import { useEffect, useMemo, useState } from "react";
import { OrgModal } from "./OrgModal";

interface SessionUser {
  id: string;
  name: string;
  email: string;
}

const CONTROL_PLANE_URL = (
  import.meta.env.VITE_CONTROL_PLANE_URL ?? "http://127.0.0.1:8787"
).replace(/\/+$/, "");

const ROOM_URL = (import.meta.env.VITE_ROOM_URL ?? CONTROL_PLANE_URL).replace(/\/+$/, "");

/**
 * Ezzo Cloud Shell:
 * - Authenticates via self-hosted MIT `better-auth` (`/api/auth/*`) on `ee/control-plane`
 * - Supports a local dev mode (`?devUser=Alice` or the quick Dev Login button) for testing
 *   two collaborative browser tabs against a local `wrangler dev` room
 * - Mounts `@ezzo-low/web`'s `<App />` inside `<WorkspaceBackendProvider>` with `CloudWorkspaceBackend`
 */
export function CloudApp() {
  const [user, setUser] = useState<SessionUser | null>(() => {
    const params = new URLSearchParams(window.location.search);
    const devUser = params.get("devUser");
    if (devUser) {
      return { id: `dev_${devUser.toLowerCase()}`, name: devUser, email: `${devUser}@local.dev` };
    }
    return null;
  });
  const [checking, setChecking] = useState(!user);
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [orgModalOpen, setOrgModalOpen] = useState(false);

  useEffect(() => {
    if (user) return;
    let cancelled = false;
    void fetch(`${CONTROL_PLANE_URL}/api/auth/get-session`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { user?: SessionUser } | null) => {
        if (!cancelled && data?.user) setUser(data.user);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const backend = useMemo(() => {
    if (!user) return null;
    const isDevBypass = user.id.startsWith("dev_");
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
      <div style={{ padding: "48px", fontFamily: "system-ui, sans-serif" }}>
        Connecting to Ezzo Cloud…
      </div>
    );
  }

  if (!user || !backend) {
    const submit = async (e: React.FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setError(null);
      try {
        const endpoint = mode === "signin" ? "/api/auth/sign-in/email" : "/api/auth/sign-up/email";
        const res = await fetch(`${CONTROL_PLANE_URL}${endpoint}`, {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            mode === "signin" ? { email, password } : { email, password, name: name || email },
          ),
        });
        const data = (await res.json().catch(() => ({}))) as {
          user?: SessionUser;
          message?: string;
        };
        if (!res.ok || !data.user) {
          throw new Error(data.message ?? `Authentication failed (${res.status})`);
        }
        setUser(data.user);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };

    return (
      <main
        style={{
          maxWidth: "380px",
          margin: "80px auto",
          padding: "24px",
          border: "1px solid var(--border, #cbd5e1)",
          borderRadius: "10px",
          fontFamily: "system-ui, sans-serif",
          display: "flex",
          flexDirection: "column",
          gap: "12px",
        }}
      >
        <h2 style={{ margin: 0 }}>Ezzo Cloud</h2>
        <p style={{ margin: 0, fontSize: "13px", opacity: 0.75 }}>
          Sign in to access multiplayer workspaces, Change Proposals, Challenges, and Quorum Voting.
        </p>
        {error && (
          <div role="alert" style={{ color: "#dc2626", fontSize: "12px" }}>
            {error}
          </div>
        )}
        <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {mode === "signup" && (
            <input
              type="text"
              placeholder="Your name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          )}
          <input
            type="email"
            placeholder="you@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <input
            type="password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button type="submit" className="primary" disabled={busy}>
            {mode === "signin" ? "Sign in" : "Create account"}
          </button>
        </form>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px" }}>
          <button type="button" onClick={() => setMode(mode === "signin" ? "signup" : "signin")}>
            {mode === "signin" ? "Need an account?" : "Already have an account?"}
          </button>
          <button
            type="button"
            onClick={() =>
              setUser({ id: "dev_alice", name: "Alice (Dev)", email: "alice@local.dev" })
            }
          >
            Local Dev Mode
          </button>
        </div>
      </main>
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
        Org & Billing · {user.name}
      </button>
      {orgModalOpen && (
        <OrgModal
          controlPlaneUrl={CONTROL_PLANE_URL}
          userName={user.name}
          isDevMode={user.id.startsWith("dev_")}
          onClose={() => setOrgModalOpen(false)}
          onSignOut={() => {
            if (!user.id.startsWith("dev_")) {
              void fetch(`${CONTROL_PLANE_URL}/api/auth/sign-out`, {
                method: "POST",
                credentials: "include",
              });
            }
            setOrgModalOpen(false);
            setUser(null);
          }}
        />
      )}
    </WorkspaceBackendProvider>
  );
}
