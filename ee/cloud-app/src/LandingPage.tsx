import { useEffect } from "react";
import "./landing.css";

export interface AuthProvidersState {
  github: boolean;
  gitlab: boolean;
}

interface LandingPageProps {
  providers: AuthProvidersState;
  authModalOpen: boolean;
  onOpenAuth: () => void;
  onCloseAuth: () => void;
  onOAuthSignIn: (provider: "github" | "gitlab") => void;
  busy: boolean;
  error: string | null;
  allowLocalDevMode: boolean;
  onLocalDevLogin?: () => void;
}

function GitHubIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8a8.01 8.01 0 0 0 5.47 7.59c.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

function GitLabIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 14.7 10.95 5.6H5.05L8 14.7Z" fill="#E24329" />
      <path d="M8 14.7 5.05 5.6H.9L8 14.7Z" fill="#FC6D26" />
      <path d="M.9 5.6.01 8.34a.6.6 0 0 0 .22.67L8 14.7.9 5.6Z" fill="#FCA326" />
      <path d="M.9 5.6h4.15L3.26.13a.3.3 0 0 0-.57 0L.9 5.6Z" fill="#E24329" />
      <path d="M8 14.7 10.95 5.6h4.15L8 14.7Z" fill="#FC6D26" />
      <path d="M15.1 5.6l.89 2.74a.6.6 0 0 1-.22.67L8 14.7 15.1 5.6Z" fill="#FCA326" />
      <path d="M15.1 5.6h-4.15L12.74.13a.3.3 0 0 1 .57 0L15.1 5.6Z" fill="#E24329" />
    </svg>
  );
}

export function LandingPage({
  providers,
  authModalOpen,
  onOpenAuth,
  onCloseAuth,
  onOAuthSignIn,
  busy,
  error,
  allowLocalDevMode,
  onLocalDevLogin,
}: LandingPageProps) {
  useEffect(() => {
    if (!authModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseAuth();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [authModalOpen, onCloseAuth]);

  return (
    <div className="ez-landing">
      <header className="ez-nav">
        <a className="ez-brand" href="/">
          <span className="ez-brand-mark" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect
                x="1.5"
                y="1.5"
                width="5"
                height="5"
                rx="1"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <rect
                x="9.5"
                y="9.5"
                width="5"
                height="5"
                rx="1"
                stroke="var(--accent)"
                strokeWidth="1.5"
              />
              <path d="M6.5 4h3a1.5 1.5 0 0 1 1.5 1.5v4" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </span>
          <span>ezzo-low</span>
        </a>
        <nav className="ez-nav-actions" aria-label="Primary">
          <a
            className="ez-nav-link"
            href="https://github.com/KBoudich/ezzo-low"
            target="_blank"
            rel="noreferrer"
          >
            GitHub
          </a>
          <button type="button" className="ez-btn ez-btn-primary" onClick={onOpenAuth}>
            Sign in
          </button>
        </nav>
      </header>

      <main>
        <section className="ez-hero">
          <div>
            <h1 className="ez-hero-title">Design SST v4 cloud stacks on a shared canvas.</h1>
            <p className="ez-hero-lead">
              Wire AWS and Cloudflare components visually with two-way TypeScript sync, real-time
              multiplayer rooms, live FinOps cost deltas, security gates, and Quorum Change
              Proposals.
            </p>
            <div className="ez-hero-cta">
              <button type="button" className="ez-btn ez-btn-primary" onClick={onOpenAuth}>
                Sign in to Ezzo Cloud
              </button>
              <code className="ez-cmd-box" title="Run the free MIT solo designer locally">
                bun run dev
              </code>
            </div>
            <p className="ez-hero-note">
              OAuth-only access via GitHub or GitLab. Your solo designer and generated SST v4 code
              remain 100% MIT open source.
            </p>
          </div>

          <figure
            className="ez-blueprint"
            style={{ margin: 0 }}
            aria-label="Sample SST v4 collaborative architecture diagram"
          >
            <div className="ez-blueprint-bar">
              <span>
                <b>orders-api</b> · SST 4.17 · AWS + Cloudflare
              </span>
              <span className="ez-status-chip">
                <span className="ez-status-dot" />
                Live · 2 editors
              </span>
            </div>
            <div className="ez-blueprint-canvas">
              <svg
                className="ez-blueprint-svg"
                viewBox="0 0 520 260"
                role="img"
                aria-label="Diagram connecting EdgeWorker to ApiGatewayV2, CreateOrder Function, DynamoDB Orders table, and S3 Receipts bucket"
              >
                {/* Orthogonal connectors */}
                <path d="M124 88 H164" stroke="var(--muted)" strokeWidth="1.5" fill="none" />
                <path
                  d="M286 88 H326 V52 H356"
                  stroke="var(--muted)"
                  strokeWidth="1.5"
                  strokeDasharray="4 3"
                  fill="none"
                />
                <path
                  d="M286 88 H326 V152 H356"
                  stroke="var(--muted)"
                  strokeWidth="1.5"
                  strokeDasharray="4 3"
                  fill="none"
                />
                <path d="M225 120 V192 H356" stroke="var(--muted)" strokeWidth="1.5" fill="none" />

                {/* Cloudflare Worker */}
                <g transform="translate(12, 56)">
                  <rect
                    width="112"
                    height="64"
                    rx="7"
                    fill="var(--panel)"
                    stroke="var(--line)"
                    strokeWidth="1.2"
                  />
                  <rect x="12" y="14" width="7" height="7" rx="1.5" fill="var(--cf)" />
                  <text
                    x="25"
                    y="21"
                    fontSize="9.5"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    CF · WORKER
                  </text>
                  <text
                    x="12"
                    y="42"
                    fontSize="13"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    EdgeProxy
                  </text>
                </g>

                {/* AWS Lambda */}
                <g transform="translate(164, 56)">
                  <rect
                    width="122"
                    height="64"
                    rx="7"
                    fill="var(--panel)"
                    stroke="var(--accent)"
                    strokeWidth="1.6"
                  />
                  <rect x="12" y="14" width="7" height="7" rx="1.5" fill="var(--aws)" />
                  <text
                    x="25"
                    y="21"
                    fontSize="9.5"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    AWS · FUNCTION
                  </text>
                  <text
                    x="12"
                    y="42"
                    fontSize="13"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    CreateOrder
                  </text>
                </g>

                {/* DynamoDB */}
                <g transform="translate(356, 20)">
                  <rect
                    width="148"
                    height="64"
                    rx="7"
                    fill="var(--panel)"
                    stroke="var(--line)"
                    strokeWidth="1.2"
                  />
                  <rect x="12" y="14" width="7" height="7" rx="1.5" fill="var(--aws)" />
                  <text
                    x="25"
                    y="21"
                    fontSize="9.5"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    AWS · DYNAMO
                  </text>
                  <text
                    x="12"
                    y="42"
                    fontSize="13"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    OrdersTable
                  </text>
                </g>

                {/* S3 Bucket */}
                <g transform="translate(356, 120)">
                  <rect
                    width="148"
                    height="64"
                    rx="7"
                    fill="var(--panel)"
                    stroke="var(--line)"
                    strokeWidth="1.2"
                  />
                  <rect x="12" y="14" width="7" height="7" rx="1.5" fill="var(--aws)" />
                  <text
                    x="25"
                    y="21"
                    fontSize="9.5"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    AWS · BUCKET
                  </text>
                  <text
                    x="12"
                    y="42"
                    fontSize="13"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    Receipts
                  </text>
                </g>

                {/* Queue */}
                <g transform="translate(356, 198)">
                  <rect
                    width="148"
                    height="46"
                    rx="7"
                    fill="var(--panel)"
                    stroke="var(--line)"
                    strokeWidth="1.2"
                  />
                  <rect x="12" y="12" width="7" height="7" rx="1.5" fill="var(--aws)" />
                  <text
                    x="25"
                    y="19"
                    fontSize="9.5"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    AWS · QUEUE
                  </text>
                  <text
                    x="12"
                    y="36"
                    fontSize="12"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    Fulfilment
                  </text>
                </g>

                {/* Live collaborator cursor */}
                <g transform="translate(262, 134)">
                  <path d="M0 0 L4 14 L8 9 L14 8 Z" fill="var(--cf)" />
                  <rect x="12" y="10" width="46" height="18" rx="4" fill="var(--cf)" />
                  <text
                    x="20"
                    y="22"
                    fontSize="10"
                    fontWeight="600"
                    fill="#ffffff"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    Sarah
                  </text>
                </g>
              </svg>
            </div>
            <div className="ez-blueprint-foot">
              <span>FinOps delta: +$4.20/mo</span>
              <span>Security: 0 blocking</span>
              <span>RFC #12 · 1/1 Architect approved</span>
            </div>
          </figure>
        </section>

        <section className="ez-specs" aria-label="Core capabilities">
          <div className="ez-spec-grid">
            <div className="ez-spec-item">
              <div className="ez-spec-num">01</div>
              <h3>Two-way SST v4 sync</h3>
              <p>
                Every drag on the canvas writes clean TypeScript. Hand-written code outside managed
                blocks is preserved untouched.
              </p>
            </div>
            <div className="ez-spec-item">
              <div className="ez-spec-num">02</div>
              <h3>Multiplayer rooms &amp; RFCs</h3>
              <p>
                Co-edit graphs and files over Yjs Durable Objects, raise blocking challenges, run
                design polls, and merge with auto-ADRs.
              </p>
            </div>
            <div className="ez-spec-item">
              <div className="ez-spec-num">03</div>
              <h3>Cloud-pinned safe deploys</h3>
              <p>
                Environment RBAC, stage deploy leases, and GitHub OIDC roles pinned to verified AWS
                and Cloudflare accounts. Zero stored keys.
              </p>
            </div>
            <div className="ez-spec-item">
              <div className="ez-spec-num">04</div>
              <h3>Open-core, zero lock-in</h3>
              <p>
                Your stack graph and SST project open directly in the MIT local designer anytime —
                no proprietary runtime required.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="ez-footer">
        <div className="ez-footer-inner">
          <span>ezzo-low · packages/* MIT · ee/* ELv2</span>
          <span>OAuth-only authentication · Zero customer cloud credentials stored</span>
        </div>
      </footer>

      {authModalOpen && (
        <div className="ez-modal-backdrop">
          <button
            type="button"
            className="ez-modal-scrim"
            aria-label="Close sign in dialog"
            onClick={onCloseAuth}
          />
          <div className="ez-modal" role="dialog" aria-modal="true" aria-labelledby="ez-auth-title">
            <div className="ez-modal-head">
              <h2 id="ez-auth-title">Sign in to Ezzo Cloud</h2>
              <button
                type="button"
                className="ez-modal-close"
                onClick={onCloseAuth}
                aria-label="Close sign in dialog"
              >
                ×
              </button>
            </div>
            <p className="ez-modal-sub">
              Continue with your source control provider to access team workspaces, Change
              Proposals, and live rooms.
            </p>
            {error && (
              <div className="ez-modal-error" role="alert">
                {error}
              </div>
            )}
            <div className="ez-oauth-stack">
              <button
                type="button"
                className="ez-btn ez-btn-primary ez-oauth-btn"
                disabled={busy || !providers.github}
                onClick={() => onOAuthSignIn("github")}
                title={providers.github ? undefined : "GitHub OAuth is not configured yet"}
              >
                <GitHubIcon />
                <span>Continue with GitHub</span>
              </button>
              <button
                type="button"
                className="ez-btn ez-oauth-btn"
                disabled={busy || !providers.gitlab}
                onClick={() => onOAuthSignIn("gitlab")}
                title={
                  providers.gitlab
                    ? undefined
                    : "GitLab OAuth is not configured on this environment yet"
                }
              >
                <GitLabIcon />
                <span>
                  {providers.gitlab ? "Continue with GitLab" : "Continue with GitLab (coming soon)"}
                </span>
              </button>
            </div>
            <div className="ez-modal-foot">
              <span>Password registration is disabled.</span>
              {allowLocalDevMode && onLocalDevLogin && (
                <button type="button" className="ez-btn" onClick={onLocalDevLogin}>
                  Local Dev Mode
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
