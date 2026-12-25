import { useEffect, useRef, useState } from "react";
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

/** Authentic 24x24 cloud component line glyphs matching @ezzo-low/web/src/Glyph.tsx */
const CLOUD_GLYPHS = {
  globe:
    "M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16zM4 12h16M12 4c2.5 2.3 2.5 13.7 0 16M12 4c-2.5 2.3-2.5 13.7 0 16",
  api: "M4 9h14M14 5l4 4l-4 4M20 15H6M10 11l-4 4l4 4",
  function: "M7 5h4l6 14M11.5 11.2L6 19",
  table: "M4 6h16v12H4zM4 10.5h16M4 14.5h16M10 6v12",
  bucket: "M5 7a7 2.5 0 0 1 14 0a7 2.5 0 0 1-14 0zM5 7l1.6 11.2a5.5 2 0 0 0 10.8 0L19 7",
  queue: "M4 7h11M4 12h14M4 17h11M17 5.5l3.5 1.5L17 8.5M20 12.5l-2.5 1.5M17 15.5l3.5 1.5L17 18.5",
} as const;

const HERO_PROMPTS = [
  {
    prompt: "Build an orders API with JWT auth, DynamoDB, and an Astro dashboard",
    badge: "System Design · +$4.20/mo · 0 security issues",
    focusNodes: [0, 1],
  },
  {
    prompt: "Add an SQS fulfilment queue and S3 receipt archive on order creation",
    badge: "Event-Driven · Async decoupled · Auto-ADR #04",
    focusNodes: [2, 3],
  },
  {
    prompt: "Vibe-code a Stripe-grade orders dashboard with live Mock ↔ Live API",
    badge: "Preview · Running · POST /orders 201 MOCK 1ms",
    focusNodes: [0, 1, 2, 3],
  },
] as const;

const PROVIDER_STRIP = [
  "OpenRouter",
  "Anthropic",
  "OpenAI",
  "Google Gemini",
  "AWS Bedrock",
  "Azure OpenAI",
  "DeepSeek",
  "Groq",
  "xAI",
  "Mistral",
  "Ollama",
  "AWS",
  "Cloudflare",
] as const;

const WORKFLOW_STEPS = [
  {
    num: "01",
    title: "AI system design & diagram-to-stack",
    desc: "Describe a system in plain English or drop an architecture screenshot. Your AI assistant (18 BYOK LLM providers) designs AWS & Cloudflare infrastructure synced live to TypeScript.",
    file: "ai · system design",
  },
  {
    num: "02",
    title: "Vibe-coded frontend & live SSR previews",
    desc: "Prompt the AI to build Astro, React, or Next.js interfaces in a preview-first workbench with isolated SSR previews, persistent Mock API, 1-click Live API bridge, and API Calls Inspector.",
    file: "workbench · live preview",
  },
  {
    num: "03",
    title: "FinOps, security & team governance",
    desc: "Co-edit in real time with live monthly cost deltas, security guardrails, blocking challenges, design polls, Architect quorum sign-off, and auto-ADRs.",
    file: "rfc-12 · finops & security",
  },
  {
    num: "04",
    title: "Zero-lock-in cloud deploys",
    desc: "Export clean TypeScript infrastructure (powered by SST v4) to GitHub or GitLab and deploy to your own AWS & Cloudflare accounts via short-lived OIDC roles — zero stored keys.",
    file: "deploy · production",
  },
] as const;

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

function CloudBadgeIcon({ provider }: { provider: "aws" | "cloudflare" }) {
  return provider === "cloudflare" ? (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6.5 17.5h11.2a3.3 3.3 0 0 0 .4-6.58A5.2 5.2 0 0 0 8.1 9.4a3.8 3.8 0 0 0-1.6 8.1Z"
        stroke="var(--cf)"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
    </svg>
  ) : (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4.5 16.5c4.5 3.1 10.5 3.1 15 0M17.5 14.5l2.5 1.7-1.4 2.6"
        stroke="var(--aws)"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7 12.5 9.2 6.5l2.3 6M7.6 10.7h3.3M13.5 6.5l1.3 6 1.5-4.4 1.5 4.4 1.3-6"
        stroke="var(--aws)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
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
  const [activeStep, setActiveStep] = useState(0);
  const [paused, setPaused] = useState(false);
  const [promptIdx, setPromptIdx] = useState(0);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  // Calm auto-advance through the 4 workflow steps & live hero prompts; pauses on user toggle or hover
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      setActiveStep((prev) => (prev + 1) % WORKFLOW_STEPS.length);
      setPromptIdx((prev) => (prev + 1) % HERO_PROMPTS.length);
    }, 4800);
    return () => window.clearInterval(timer);
  }, [paused]);

  const activePrompt = HERO_PROMPTS[promptIdx]!;

  const copyCli = () => {
    void navigator.clipboard?.writeText("bun run dev");
    setCopiedCmd(true);
    window.setTimeout(() => setCopiedCmd(false), 1800);
  };

  // Native <dialog> showModal() / close() sync with Safari light-dismiss fallback
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (authModalOpen && !dialog.open) {
      dialog.showModal();
    } else if (!authModalOpen && dialog.open) {
      dialog.close();
    }
  }, [authModalOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onClose = () => onCloseAuth();
    const onClick = (e: MouseEvent) => {
      if ("closedBy" in HTMLDialogElement.prototype) return;
      const r = dialog.getBoundingClientRect();
      const outside =
        e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      if (outside) dialog.close();
    };
    dialog.addEventListener("close", onClose);
    dialog.addEventListener("click", onClick);
    return () => {
      dialog.removeEventListener("close", onClose);
      dialog.removeEventListener("click", onClick);
    };
  }, [onCloseAuth]);

  const currentStep = WORKFLOW_STEPS[activeStep]!;

  return (
    <div className="ez-landing">
      <header className="ez-nav">
        <a className="ez-brand" href="/">
          <svg
            className="ez-brand-logo"
            width="30"
            height="30"
            viewBox="0 0 64 64"
            fill="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient
                id="ez-nav-bg"
                x1="8"
                y1="6"
                x2="56"
                y2="58"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#272520" />
                <stop offset="100%" stopColor="#151412" />
              </linearGradient>
              <linearGradient
                id="ez-nav-acc"
                x1="16"
                y1="16"
                x2="48"
                y2="48"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#fdba74" />
                <stop offset="100%" stopColor="#ea580c" />
              </linearGradient>
            </defs>
            <rect
              x="2"
              y="2"
              width="60"
              height="60"
              rx="15"
              fill="url(#ez-nav-bg)"
              stroke="#3c3932"
              strokeWidth="2"
            />
            <path d="M18 18V46" stroke="#ece9df" strokeWidth="4.5" strokeLinecap="round" />
            <path d="M18 18H40" stroke="url(#ez-nav-acc)" strokeWidth="4.5" strokeLinecap="round" />
            <circle cx="46" cy="18" r="4.5" fill="#fb923c" />
            <path d="M18 32H34" stroke="#ece9df" strokeWidth="4.5" strokeLinecap="round" />
            <rect
              x="37"
              y="27.5"
              width="9"
              height="9"
              rx="2.5"
              stroke="#fb923c"
              strokeWidth="2.5"
              fill="#151412"
            />
            <path d="M18 46H40" stroke="#93c5fd" strokeWidth="4.5" strokeLinecap="round" />
            <circle cx="46" cy="46" r="4.5" fill="#93c5fd" />
            <path d="M46 22.5V27.5" stroke="#6b6a63" strokeWidth="2" strokeDasharray="2 2" />
          </svg>
          <span className="ez-brand-wordmark">
            <span className="ez-brand-accent">ezzo</span>-low
          </span>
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
          <div className="ez-hero-copy">
            <div className="ez-eyebrow ez-reveal" style={{ animationDelay: "40ms" }}>
              <span className="ez-eyebrow-dot" aria-hidden="true" />
              <span>AI-Native Cloud &amp; Full-Stack Builder · 18 BYOK Models</span>
            </div>
            <h1 className="ez-hero-title ez-reveal" style={{ animationDelay: "110ms" }}>
              Stop stitching AI prototypes.
              <span className="ez-hero-accent">Ship real cloud systems.</span>
            </h1>
            <p className="ez-hero-lead ez-reveal" style={{ animationDelay: "180ms" }}>
              Most AI builders stop at a fragile frontend demo. <strong>ezzo-low</strong> lets your
              AI design real <strong>AWS &amp; Cloudflare</strong> architecture, vibe-code
              production UIs in live SSR previews, price every change with <strong>FinOps</strong>,
              and enforce security before anything deploys.
            </p>
            <div className="ez-hero-cta ez-reveal" style={{ animationDelay: "250ms" }}>
              <button
                type="button"
                className="ez-btn ez-btn-primary ez-btn-lg"
                onClick={onOpenAuth}
              >
                Start building free
                <span aria-hidden="true">→</span>
              </button>
              <button
                type="button"
                className="ez-cmd-box ez-cmd-btn"
                onClick={copyCli}
                title="Copy local open-source quickstart command"
              >
                <span className="ez-cmd-prompt" aria-hidden="true">
                  $
                </span>
                <span>bun run dev</span>
                <span className="ez-cmd-copy">{copiedCmd ? "Copied ✓" : "Copy"}</span>
              </button>
            </div>
            <div className="ez-trust-strip ez-reveal" style={{ animationDelay: "320ms" }}>
              <span>18 AI Providers (BYOK)</span>
              <span aria-hidden="true">·</span>
              <span>Clean TypeScript, Zero Lock-In</span>
              <span aria-hidden="true">·</span>
              <span>MIT Open-Source Core</span>
            </div>
          </div>

          <figure
            className="ez-blueprint ez-reveal"
            style={{ animationDelay: "160ms" }}
            aria-label="AI-native AWS and Cloudflare full-stack architecture workspace"
          >
            <div className="ez-blueprint-bar">
              <span>
                <b>orders-platform</b> · AI-Synced
              </span>
              <span className="ez-cloud-pills">
                <span className="ez-cloud-pill">
                  <CloudBadgeIcon provider="cloudflare" />
                  Cloudflare
                </span>
                <span className="ez-cloud-pill">
                  <CloudBadgeIcon provider="aws" />
                  AWS
                </span>
                <button
                  type="button"
                  className="ez-pause-btn"
                  onClick={() => setPaused((p) => !p)}
                  title={paused ? "Resume animation" : "Pause animation"}
                >
                  {paused ? "Play" : "Pause"}
                </button>
              </span>
            </div>

            <div className="ez-ai-prompt-bar" aria-live="polite">
              <span className="ez-ai-tag">EZZO AI</span>
              <span key={promptIdx} className="ez-ai-prompt-text">
                {activePrompt.prompt}
                <span className="ez-ai-caret" aria-hidden="true" />
              </span>
            </div>

            <div className="ez-blueprint-canvas">
              <svg
                className="ez-blueprint-svg"
                viewBox="0 0 540 272"
                role="img"
                aria-label="Hybrid architecture connecting Cloudflare EdgeWorker to AWS ApiGateway, CreateOrder Function, DynamoDB Orders table, S3 Receipts bucket, and SQS Fulfilment queue"
              >
                {/* Animated orthogonal links */}
                <path
                  className="ez-link-flow"
                  d="M128 92 H174"
                  stroke="var(--cf)"
                  strokeWidth="1.6"
                  fill="none"
                />
                <path
                  className="ez-link-flow"
                  d="M312 92 H346 V54 H374"
                  stroke="var(--aws)"
                  strokeWidth="1.5"
                  fill="none"
                />
                <path
                  className="ez-link-flow"
                  d="M312 92 H346 V148 H374"
                  stroke="var(--aws)"
                  strokeWidth="1.5"
                  fill="none"
                />
                <path
                  className="ez-link-flow"
                  d="M243 130 V224 H374"
                  stroke="var(--muted)"
                  strokeWidth="1.5"
                  fill="none"
                />

                {/* Cloudflare Worker Node */}
                <g transform="translate(10, 56)">
                  <rect
                    className="ez-node-focus"
                    width="118"
                    height="72"
                    rx="8"
                    fill="var(--panel)"
                    stroke={activeStep === 0 ? "var(--cf)" : "var(--line)"}
                    strokeWidth={activeStep === 0 ? "1.6" : "1.2"}
                  />
                  <rect
                    x="10"
                    y="12"
                    width="24"
                    height="24"
                    rx="6"
                    fill="color-mix(in srgb, var(--cf) 14%, transparent)"
                    stroke="color-mix(in srgb, var(--cf) 45%, transparent)"
                  />
                  <g
                    transform="translate(14, 16) scale(0.67)"
                    fill="none"
                    stroke="var(--cf)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d={CLOUD_GLYPHS.globe} />
                  </g>
                  <text
                    x="40"
                    y="22"
                    fontSize="9"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    CF · WORKER
                  </text>
                  <text
                    x="40"
                    y="35"
                    fontSize="12.5"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    EdgeProxy
                  </text>
                  <text
                    x="12"
                    y="58"
                    fontSize="9.5"
                    fill="var(--muted)"
                    fontFamily="ui-monospace, monospace"
                  >
                    POST /orders
                  </text>
                </g>

                {/* AWS Lambda Node */}
                <g transform="translate(174, 56)">
                  <rect
                    className="ez-node-focus"
                    width="138"
                    height="74"
                    rx="8"
                    fill="var(--panel)"
                    stroke={activeStep === 1 || activeStep === 0 ? "var(--accent)" : "var(--line)"}
                    strokeWidth="1.6"
                  />
                  <rect
                    x="10"
                    y="12"
                    width="24"
                    height="24"
                    rx="6"
                    fill="color-mix(in srgb, var(--aws) 15%, transparent)"
                    stroke="color-mix(in srgb, var(--aws) 45%, transparent)"
                  />
                  <g
                    transform="translate(14, 16) scale(0.67)"
                    fill="none"
                    stroke="var(--aws)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d={CLOUD_GLYPHS.function} />
                  </g>
                  <text
                    x="40"
                    y="22"
                    fontSize="9"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    AWS · FUNCTION
                  </text>
                  <text
                    x="40"
                    y="35"
                    fontSize="12.5"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    CreateOrder
                  </text>
                  <text
                    x="12"
                    y="60"
                    fontSize="9.5"
                    fill="var(--muted)"
                    fontFamily="ui-monospace, monospace"
                  >
                    arm64 · 512 MB
                  </text>
                </g>

                {/* AWS DynamoDB Node */}
                <g transform="translate(374, 18)">
                  <rect
                    className="ez-node-focus"
                    width="154"
                    height="70"
                    rx="8"
                    fill="var(--panel)"
                    stroke={activeStep === 2 ? "var(--ok)" : "var(--line)"}
                    strokeWidth="1.2"
                  />
                  <rect
                    x="10"
                    y="12"
                    width="24"
                    height="24"
                    rx="6"
                    fill="color-mix(in srgb, var(--cat-database) 15%, transparent)"
                    stroke="color-mix(in srgb, var(--cat-database) 45%, transparent)"
                  />
                  <g
                    transform="translate(14, 16) scale(0.67)"
                    fill="none"
                    stroke="var(--cat-database)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d={CLOUD_GLYPHS.table} />
                  </g>
                  <text
                    x="40"
                    y="22"
                    fontSize="9"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    AWS · DYNAMO
                  </text>
                  <text
                    x="40"
                    y="35"
                    fontSize="12.5"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    OrdersTable
                  </text>
                  <text
                    x="12"
                    y="57"
                    fontSize="9.5"
                    fill="var(--muted)"
                    fontFamily="ui-monospace, monospace"
                  >
                    on-demand · pitr
                  </text>
                </g>

                {/* AWS S3 Bucket Node */}
                <g transform="translate(374, 110)">
                  <rect
                    className="ez-node-focus"
                    width="154"
                    height="70"
                    rx="8"
                    fill="var(--panel)"
                    stroke="var(--line)"
                    strokeWidth="1.2"
                  />
                  <rect
                    x="10"
                    y="12"
                    width="24"
                    height="24"
                    rx="6"
                    fill="color-mix(in srgb, var(--cat-storage) 15%, transparent)"
                    stroke="color-mix(in srgb, var(--cat-storage) 45%, transparent)"
                  />
                  <g
                    transform="translate(14, 16) scale(0.67)"
                    fill="none"
                    stroke="var(--cat-storage)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d={CLOUD_GLYPHS.bucket} />
                  </g>
                  <text
                    x="40"
                    y="22"
                    fontSize="9"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    AWS · BUCKET
                  </text>
                  <text
                    x="40"
                    y="35"
                    fontSize="12.5"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    Receipts
                  </text>
                  <text
                    x="12"
                    y="57"
                    fontSize="9.5"
                    fill="var(--muted)"
                    fontFamily="ui-monospace, monospace"
                  >
                    private · kms
                  </text>
                </g>

                {/* AWS SQS Queue Node */}
                <g transform="translate(374, 198)">
                  <rect
                    className="ez-node-focus"
                    width="154"
                    height="56"
                    rx="8"
                    fill="var(--panel)"
                    stroke={activeStep === 3 ? "var(--ok)" : "var(--line)"}
                    strokeWidth="1.2"
                  />
                  <rect
                    x="10"
                    y="10"
                    width="24"
                    height="24"
                    rx="6"
                    fill="color-mix(in srgb, var(--cat-messaging) 15%, transparent)"
                    stroke="color-mix(in srgb, var(--cat-messaging) 45%, transparent)"
                  />
                  <g
                    transform="translate(14, 14) scale(0.67)"
                    fill="none"
                    stroke="var(--cat-messaging)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d={CLOUD_GLYPHS.queue} />
                  </g>
                  <text
                    x="40"
                    y="20"
                    fontSize="9"
                    fill="var(--muted)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    AWS · QUEUE
                  </text>
                  <text
                    x="40"
                    y="33"
                    fontSize="12.5"
                    fontWeight="600"
                    fill="var(--ink)"
                    fontFamily="ui-sans-serif, system-ui"
                  >
                    Fulfilment
                  </text>
                </g>

                {/* Calmly drifting teammate cursor */}
                <g className="ez-peer-cursor">
                  <path d="M0 0 L4 14 L8 9 L14 8 Z" fill="var(--cf)" />
                  <rect x="12" y="10" width="48" height="18" rx="4" fill="var(--cf)" />
                  <text
                    x="19"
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
              <span key={promptIdx} className="ez-foot-highlight">
                {activePrompt.badge}
              </span>
              <span>RFC #12 · 1/1 Architect approved</span>
            </div>
          </figure>
        </section>

        <section className="ez-marquee-wrap" aria-label="Supported AI providers and clouds">
          <div className={`ez-marquee-track${paused ? " paused" : ""}`}>
            {[...PROVIDER_STRIP, ...PROVIDER_STRIP].map((name, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: duplicated marquee strip for seamless loop
              <span key={`${name}-${i}`} className="ez-marquee-item">
                {name}
              </span>
            ))}
          </div>
        </section>

        <section className="ez-workflow" aria-label="How teams ship with ezzo-low">
          <div className="ez-workflow-shell" data-paused={paused}>
            <div
              className="ez-step-list"
              role="tablist"
              aria-label="Workflow steps"
              onMouseEnter={() => setPaused(true)}
              onMouseLeave={() => setPaused(false)}
              onFocus={() => setPaused(true)}
            >
              {WORKFLOW_STEPS.map((step, idx) => (
                <button
                  key={step.num}
                  type="button"
                  role="tab"
                  aria-selected={activeStep === idx}
                  className="ez-step-btn"
                  onClick={() => {
                    setActiveStep(idx);
                    setPaused(true);
                  }}
                >
                  <span className="ez-step-bar" aria-hidden="true">
                    <span className="ez-step-bar-fill" />
                  </span>
                  <span className="ez-step-num">{step.num}</span>
                  <span>
                    <span className="ez-step-title">{step.title}</span>
                    <span className="ez-step-desc">{step.desc}</span>
                  </span>
                </button>
              ))}
            </div>

            <div className="ez-stage" role="tabpanel" aria-label={currentStep.title}>
              <div className="ez-stage-head">
                <span>{currentStep.file}</span>
                <span>step {currentStep.num} / 04</span>
              </div>
              <div key={currentStep.num} className="ez-stage-body">
                {activeStep === 0 && (
                  <pre className="ez-stage-code">
                    {`const orders = new sst.aws.Dynamo("OrdersTable", {
  fields: { pk: "string" },
  primaryIndex: { hashKey: "pk" },
});

export const createOrder = new sst.aws.Function("CreateOrder", {
  handler: "src/orders.create",
  architecture: "arm64",
  link: [orders, receipts, fulfilment],
});`}
                  </pre>
                )}
                {activeStep === 1 && (
                  <>
                    <div className="ez-stage-row">
                      <span>
                        <strong>Vibe Studio</strong> — Generated 6 Astro + Tailwind v4 components
                      </span>
                      <span className="ez-stage-tag ok">Preview · Running</span>
                    </div>
                    <div className="ez-stage-row">
                      <span>
                        <strong>API Bridge</strong> — POST /orders · 201 MOCK · 1ms
                      </span>
                      <span className="ez-stage-tag">Mock ↔ Live</span>
                    </div>
                    <div className="ez-stage-row">
                      <span>
                        <strong>BYOK AI</strong> — 18 providers · HttpOnly encrypted vault
                      </span>
                      <span className="ez-stage-tag ok">verified</span>
                    </div>
                  </>
                )}
                {activeStep === 2 && (
                  <>
                    <div className="ez-stage-row">
                      <span>
                        <strong>Quorum</strong> — 1/1 Architect approved (fresh hash)
                      </span>
                      <span className="ez-stage-tag ok">ready</span>
                    </div>
                    <div className="ez-stage-row">
                      <span>
                        <strong>FinOps Impact</strong> — Startup +$4.20/mo · Idle $0.00/mo
                      </span>
                      <span className="ez-stage-tag ok">within budget</span>
                    </div>
                    <pre className="ez-stage-code">
                      {`# ADR-0004: Hybrid EdgeProxy + Orders API
Status: Accepted · Merged by @sarah
Decision: Adopted Option B (-$32/mo idle)`}
                    </pre>
                  </>
                )}
                {activeStep === 3 && (
                  <>
                    <div className="ez-stage-row">
                      <span>
                        <strong>Stage Lease</strong> — production acquired by GitHub Actions
                      </span>
                      <span className="ez-stage-tag warn">locked</span>
                    </div>
                    <div className="ez-stage-row">
                      <span>
                        <strong>Pinned Accounts</strong> — AWS 4812•••901 · CF 54d9•••be
                      </span>
                      <span className="ez-stage-tag ok">verified</span>
                    </div>
                    <div className="ez-stage-row">
                      <span>
                        <strong>Credentials</strong> — Short-lived GitHub OIDC role only
                      </span>
                      <span className="ez-stage-tag ok">0 stored keys</span>
                    </div>
                  </>
                )}
              </div>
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

      <dialog ref={dialogRef} className="ez-modal" aria-labelledby="ez-auth-title">
        <div className="ez-modal-head">
          <h1 id="ez-auth-title">Sign in to Ezzo Cloud</h1>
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
          Sign in with GitHub or GitLab using identity-only permissions (profile &amp; email).
          Repository and workflow access is only requested later when you explicitly connect a
          repository to push or deploy.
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
        {allowLocalDevMode && onLocalDevLogin && (
          <div className="ez-modal-foot">
            <button type="button" className="ez-btn" onClick={onLocalDevLogin}>
              Local Dev Mode
            </button>
          </div>
        )}
      </dialog>
    </div>
  );
}
