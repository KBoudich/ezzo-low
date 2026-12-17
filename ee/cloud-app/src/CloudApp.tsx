import { createCloudWorkspaceBackend } from "@ezzo-low/ee-collab-web";
import { App } from "@ezzo-low/web/App";
import { WorkspaceBackendProvider } from "@ezzo-low/web/workspaceBackend";
import { useEffect, useMemo, useRef, useState } from "react";
import { OrgModal } from "./OrgModal";

interface SessionUser {
  id: string;
  name: string;
  email: string;
}

interface AuthConfig {
  turnstileSiteKey: string | null;
  inviteRequired: boolean;
  signupDisabled: boolean;
  providers: { github: boolean; google: boolean };
}

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      theme?: "auto" | "light" | "dark";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ): string;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const CONTROL_PLANE_URL = (
  import.meta.env.VITE_CONTROL_PLANE_URL ?? "http://127.0.0.1:8787"
).replace(/\/+$/, "");

const ROOM_URL = (import.meta.env.VITE_ROOM_URL ?? CONTROL_PLANE_URL).replace(/\/+$/, "");
const ALLOW_LOCAL_DEV_MODE = import.meta.env.DEV;

/**
 * Ezzo Cloud Shell:
 * - Authenticates via self-hosted MIT `better-auth` (`/api/auth/*`) on `ee/control-plane`
 * - Enforces Cloudflare Turnstile bot verification & invite/allowlist signup gates in production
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
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [authConfig, setAuthConfig] = useState<AuthConfig>({
    turnstileSiteKey: null,
    inviteRequired: false,
    signupDisabled: false,
    providers: { github: false, google: false },
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [orgModalOpen, setOrgModalOpen] = useState(false);

  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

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
        if (configData) setAuthConfig(configData);
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Explicit Cloudflare Turnstile widget lifecycle (re-renders per action & resets after submit)
  useEffect(() => {
    const sitekey = authConfig.turnstileSiteKey;
    if (user || checking || !sitekey || !turnstileContainerRef.current) return;

    let cancelled = false;
    const mountWidget = () => {
      if (cancelled || !window.turnstile || !turnstileContainerRef.current) return;
      if (turnstileWidgetIdRef.current) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore stale widget cleanup
        }
        turnstileWidgetIdRef.current = null;
      }
      setTurnstileToken("");
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey,
        action: mode,
        theme: "auto",
        callback: (token) => setTurnstileToken(token),
        "expired-callback": () => setTurnstileToken(""),
        "error-callback": () => setTurnstileToken(""),
      });
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]',
      );
      if (existingScript) {
        existingScript.addEventListener("load", mountWidget, { once: true });
      } else {
        const script = document.createElement("script");
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        script.addEventListener("load", mountWidget, { once: true });
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [authConfig.turnstileSiteKey, mode, user, checking]);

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
      <div style={{ padding: "48px", fontFamily: "system-ui, sans-serif" }}>
        Connecting to Ezzo Cloud…
      </div>
    );
  }

  if (!user || !backend) {
    const startOAuth = async (provider: "github" | "google") => {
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

    const submit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (authConfig.turnstileSiteKey && !turnstileToken) {
        setError("Please complete the human verification check first.");
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const endpoint = mode === "signin" ? "/api/auth/sign-in/email" : "/api/auth/sign-up/email";
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (turnstileToken) headers["cf-turnstile-response"] = turnstileToken;
        if (mode === "signup" && inviteCode.trim()) {
          headers["x-ezzo-invite-code"] = inviteCode.trim();
        }
        const res = await fetch(`${CONTROL_PLANE_URL}${endpoint}`, {
          method: "POST",
          credentials: "include",
          headers,
          body: JSON.stringify(
            mode === "signin" ? { email, password } : { email, password, name: name || email },
          ),
        });
        const data = (await res.json().catch(() => ({}))) as {
          user?: SessionUser;
          message?: string;
          error?: string;
        };
        if (!res.ok || !data.user) {
          throw new Error(data.message ?? data.error ?? `Authentication failed (${res.status})`);
        }
        setUser(data.user);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
        // Turnstile tokens are single-use — always reset widget after a submission attempt
        if (turnstileWidgetIdRef.current && window.turnstile) {
          try {
            window.turnstile.reset(turnstileWidgetIdRef.current);
          } catch {
            // ignore
          }
          setTurnstileToken("");
        }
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
        {(authConfig.providers.github || authConfig.providers.google) && (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {authConfig.providers.github && (
              <button type="button" disabled={busy} onClick={() => void startOAuth("github")}>
                Continue with GitHub
              </button>
            )}
            {authConfig.providers.google && (
              <button type="button" disabled={busy} onClick={() => void startOAuth("google")}>
                Continue with Google
              </button>
            )}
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
          {mode === "signup" && authConfig.inviteRequired && (
            <input
              type="text"
              placeholder="Invite code"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              required
            />
          )}
          {authConfig.turnstileSiteKey && <div ref={turnstileContainerRef} />}
          <button
            type="submit"
            className="primary"
            disabled={busy || (Boolean(authConfig.turnstileSiteKey) && !turnstileToken)}
          >
            {mode === "signin" ? "Sign in" : "Create account"}
          </button>
        </form>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px" }}>
          {!authConfig.signupDisabled && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setMode(mode === "signin" ? "signup" : "signin");
              }}
            >
              {mode === "signin" ? "Need an account?" : "Already have an account?"}
            </button>
          )}
          {ALLOW_LOCAL_DEV_MODE && (
            <button
              type="button"
              onClick={() =>
                setUser({ id: "dev_alice", name: "Alice (Dev)", email: "alice@local.dev" })
              }
            >
              Local Dev Mode
            </button>
          )}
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
