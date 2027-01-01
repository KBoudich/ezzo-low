import type { Graph } from "@ezzo-low/graph";
import type { LogEvent, LogLevel, LogQueryResult } from "@ezzo-low/logs/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Skeleton } from "./Skeleton";
import { useWorkspaceBackend } from "./workspaceBackend";

const LEVEL_OPTIONS: ReadonlyArray<{ value: "" | LogLevel; label: string }> = [
  { value: "", label: "All levels" },
  { value: "ERROR", label: "Errors" },
  { value: "WARN", label: "Warnings" },
  { value: "INFO", label: "Info" },
];

const SINCE_OPTIONS = ["5m", "15m", "1h", "6h", "24h"] as const;

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatDiagnosePrompt(ev: LogEvent): string {
  const lines = [
    `I hit a runtime error in component "${ev.component}" (stage: ${ev.stage}, source: ${ev.source}).`,
    ev.requestId ? `Request ID: ${ev.requestId}` : "",
    `Error: ${ev.error?.type ? `${ev.error.type}: ` : ""}${ev.error?.message ?? ev.message}`,
  ].filter(Boolean);

  if (ev.error?.frames?.length) {
    lines.push("", "Stack trace:");
    for (const f of ev.error.frames.slice(0, 8)) {
      lines.push(
        `  at ${f.fn ? `${f.fn} ` : ""}(${f.file}:${f.line}${f.column ? `:${f.column}` : ""})`,
      );
    }
    const ctxFrame = ev.error.frames.find((f) => f.context && f.context.length > 0);
    if (ctxFrame?.context) {
      lines.push("", `Source context (${ctxFrame.file}:${ctxFrame.line}):`, "```ts");
      for (const c of ctxFrame.context) {
        lines.push(`${c.highlight ? ">" : " "} ${c.line} | ${c.text}`);
      }
      lines.push("```");
    }
  }
  lines.push(
    "",
    "Inspect the relevant handler/worker file in this stack, explain the root cause, and propose a minimal fix with propose_file_changes.",
  );
  return lines.join("\n");
}

/**
 * Live stack log viewer powered by `@ezzo-low/logs` (local `.sst/log/lambda/` & AWS CloudWatch).
 * Includes structured Lambda REPORT metrics, remapped TypeScript stack traces, and 1-click AI diagnosis.
 */
export function LogsPanel({
  stackId,
  graph,
  selectedComponent,
  onAskAssistant,
}: {
  stackId: string;
  graph: Graph;
  selectedComponent?: string;
  onAskAssistant: (prompt: string) => void;
}) {
  const { api, mode } = useWorkspaceBackend();
  const [source, setSource] = useState<"auto" | "local" | "cloudwatch" | "cloudflare">("auto");
  const [stage, setStage] = useState(mode === "cloud" ? "preview" : "dev");
  const [since, setSince] = useState<(typeof SINCE_OPTIONS)[number]>("15m");
  const [level, setLevel] = useState<"" | LogLevel>("");
  const [component, setComponent] = useState(selectedComponent ?? "");
  const [query, setQuery] = useState("");
  const [live, setLive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<LogQueryResult | null>(null);
  const [events, setEvents] = useState<LogEvent[]>([]);
  const [error, setError] = useState<string>();
  const [credsOpen, setCredsOpen] = useState(false);
  const [cfAccountId, setCfAccountId] = useState(() => {
    try {
      return (
        sessionStorage.getItem("ezzo-logs.cfAccountId") ??
        localStorage.getItem("ezzo-logs.cfAccountId") ??
        ""
      );
    } catch {
      return "";
    }
  });
  const [cfToken, setCfToken] = useState(() => {
    try {
      return sessionStorage.getItem("ezzo-logs.cfToken") ?? "";
    } catch {
      return "";
    }
  });
  const [awsAccessKey, setAwsAccessKey] = useState("");
  const [awsSecretKey, setAwsSecretKey] = useState("");
  const [awsSessionToken, setAwsSessionToken] = useState("");
  const streamRef = useRef<EventSource | null>(null);
  const inFlightRef = useRef(false);

  const knownComponents = useMemo(() => {
    const names = new Set<string>();
    for (const n of graph.nodes) {
      if (n.kind === "aws.Function" || n.kind === "cloudflare.Worker" || n.kind === "aws.Auth") {
        names.add(n.name);
      }
    }
    for (const c of result?.components ?? []) names.add(c);
    return [...names].sort();
  }, [graph.nodes, result?.components]);

  const savedProfile = useMemo(() => {
    try {
      return localStorage.getItem("ezzo-low.awsProfile") || undefined;
    } catch {
      return undefined;
    }
  }, []);

  const cfAccountValid = /^[0-9a-f]{32}$/i.test(cfAccountId.trim());
  const cfTokenLooksLikeAiKey = /^sk-/i.test(cfToken.trim());
  const hasCfCreds = Boolean(cfAccountValid && cfToken.trim() && !cfTokenLooksLikeAiKey);
  const hasAwsCreds = Boolean(awsAccessKey.trim() && awsSecretKey.trim());
  const hasCloudCreds = hasCfCreds || hasAwsCreds;

  const fetchLogs = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (mode === "cloud" && !hasCloudCreds) {
        setResult({
          source: "none",
          stage,
          events: [],
          components: [],
          note: cfTokenLooksLikeAiKey
            ? "The Cloudflare token field contains an AI API key (sk-…) — likely browser autofill. Paste or save your Cloudflare token in Test in cloud (Step 2b)."
            : cfAccountId.trim() && !cfAccountValid
              ? "Cloudflare Account ID must be a 32-character hex ID (found in Cloudflare Dashboard → Workers & Pages → Account ID)."
              : "Save your Cloudflare token in Test in cloud (Step 2b) to auto-connect for this session, or click Connect to attach read-only Cloudflare / AWS STS credentials.",
        });
        return;
      }
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      if (!opts?.silent) setLoading(true);
      setError(undefined);
      try {
        const res = await api.getLogs(stackId, {
          source,
          stage,
          since,
          ...(component ? { component } : {}),
          ...(level ? { level } : {}),
          ...(query.trim() ? { q: query.trim() } : {}),
          ...(savedProfile ? { profile: savedProfile } : {}),
          ...(hasCfCreds
            ? { cloudflare: { accountId: cfAccountId.trim(), apiToken: cfToken.trim() } }
            : {}),
          ...(hasAwsCreds
            ? {
                aws: {
                  accessKeyId: awsAccessKey.trim(),
                  secretAccessKey: awsSecretKey.trim(),
                  ...(awsSessionToken.trim() ? { sessionToken: awsSessionToken.trim() } : {}),
                  region: graph.app.region,
                },
              }
            : {}),
        });
        setResult(res);
        setEvents(res.events);
        if (res.note && /rate limit|429/i.test(res.note)) {
          setLive(false);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        if (/rate limit|429/i.test(msg)) setLive(false);
      } finally {
        inFlightRef.current = false;
        if (!opts?.silent) setLoading(false);
      }
    },
    [
      api,
      mode,
      hasCloudCreds,
      hasCfCreds,
      hasAwsCreds,
      cfAccountValid,
      cfTokenLooksLikeAiKey,
      stackId,
      source,
      stage,
      since,
      component,
      level,
      query,
      savedProfile,
      cfAccountId,
      cfToken,
      awsAccessKey,
      awsSecretKey,
      awsSessionToken,
      graph.app.region,
    ],
  );

  // Debounce auto-fetch so typing credentials or search filters never fires a request per keystroke.
  useEffect(() => {
    if (mode !== "local" && !hasCloudCreds) {
      void fetchLogs();
      return;
    }
    const timer = window.setTimeout(() => {
      void fetchLogs();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [mode, hasCloudCreds, fetchLogs]);

  // Live streaming: SSE in local mode, 10-second poll in Cloud / Cloudflare mode (respects CF Observability rate limits)
  useEffect(() => {
    streamRef.current?.close();
    streamRef.current = null;
    if (!live) return;

    if (mode === "cloud" || source === "cloudflare") {
      const timer = window.setInterval(() => {
        void fetchLogs({ silent: true });
      }, 10_000);
      return () => window.clearInterval(timer);
    }

    const url = api.streamLogsUrl(stackId, {
      source,
      stage,
      since,
      ...(component ? { component } : {}),
      ...(level ? { level } : {}),
      ...(query.trim() ? { q: query.trim() } : {}),
      ...(savedProfile ? { profile: savedProfile } : {}),
    });
    const es = new EventSource(url);
    streamRef.current = es;
    es.addEventListener("log", (e) => {
      try {
        const ev = JSON.parse((e as MessageEvent).data) as LogEvent;
        setEvents((prev) => {
          if (prev.some((p) => p.dedupeKey === ev.dedupeKey)) return prev;
          return [...prev.slice(-499), ev];
        });
      } catch {
        // ignore malformed chunk
      }
    });
    es.addEventListener("status", (e) => {
      try {
        const st = JSON.parse((e as MessageEvent).data) as {
          source?: LogQueryResult["source"];
          stage?: string;
          note?: string;
        };
        setResult((prev) => ({
          source: st.source ?? prev?.source ?? "none",
          stage: st.stage ?? prev?.stage ?? stage,
          events: prev?.events ?? [],
          components: prev?.components ?? [],
          ...(st.note ? { note: st.note } : {}),
        }));
      } catch {
        // ignore
      }
    });
    es.onerror = () => {
      setLive(false);
    };
    return () => {
      es.close();
      streamRef.current = null;
    };
  }, [
    live,
    mode,
    api,
    stackId,
    source,
    stage,
    since,
    component,
    level,
    query,
    savedProfile,
    fetchLogs,
  ]);

  return (
    <div className="logs-panel">
      <div className="logs-toolbar">
        <select
          id="logs-source"
          name="logsSource"
          aria-label="Log source"
          value={source}
          onChange={(e) =>
            setSource(e.target.value as "auto" | "local" | "cloudwatch" | "cloudflare")
          }
        >
          <option value="auto">Auto</option>
          {mode === "local" && <option value="local">Local (sst dev)</option>}
          <option value="cloudwatch">AWS CloudWatch</option>
          <option value="cloudflare">Cloudflare Workers</option>
        </select>
        <input
          id="logs-stage"
          name="logsStage"
          type="text"
          aria-label="Stage"
          value={stage}
          onChange={(e) => setStage(e.target.value)}
          placeholder="stage"
          style={{ width: 68 }}
        />
        <select
          id="logs-since"
          name="logsSince"
          aria-label="Time window"
          value={since}
          onChange={(e) => setSince(e.target.value as (typeof SINCE_OPTIONS)[number])}
        >
          {SINCE_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          id="logs-level"
          name="logsLevel"
          aria-label="Log level"
          value={level}
          onChange={(e) => setLevel(e.target.value as "" | LogLevel)}
        >
          {LEVEL_OPTIONS.map((o) => (
            <option key={o.label} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={live ? "primary" : undefined}
          aria-pressed={live}
          onClick={() => setLive((v) => !v)}
          title="Stream new log lines live via SSE"
        >
          {live ? "● Live" : "Follow"}
        </button>
        <button type="button" disabled={loading} onClick={() => void fetchLogs()}>
          {loading ? "…" : "↻"}
        </button>
        {(mode === "cloud" || source === "cloudflare") && (
          <button
            type="button"
            className={credsOpen || !hasCloudCreds ? "primary" : undefined}
            onClick={() => setCredsOpen((v) => !v)}
          >
            {hasCloudCreds ? "Keys ✓" : "Connect"}
          </button>
        )}
      </div>

      {(credsOpen || (mode === "cloud" && !hasCloudCreds)) && (
        <div className="logs-creds">
          <div className="sub">Session-only read credentials (never saved to Ezzo servers).</div>
          <div className="logs-creds-grid">
            <input
              id="logs-cf-account"
              name="cfAccountId"
              type="text"
              autoComplete="off"
              spellCheck={false}
              data-1p-ignore="true"
              data-lpignore="true"
              placeholder="Cloudflare Account ID"
              value={cfAccountId}
              onChange={(e) => {
                setCfAccountId(e.target.value);
                try {
                  sessionStorage.setItem("ezzo-logs.cfAccountId", e.target.value);
                } catch {}
              }}
            />
            <input
              id="logs-cf-token"
              name="cfObservabilityToken"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              data-1p-ignore="true"
              data-lpignore="true"
              placeholder="Cloudflare Token (auto-filled from Step 2b or paste)"
              value={cfToken}
              onChange={(e) => {
                setCfToken(e.target.value);
                try {
                  sessionStorage.setItem("ezzo-logs.cfToken", e.target.value);
                } catch {}
              }}
            />
            {mode === "cloud" && (
              <>
                <input
                  id="logs-aws-key"
                  name="awsAccessKey"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder="AWS STS Access Key ID (optional)"
                  value={awsAccessKey}
                  onChange={(e) => setAwsAccessKey(e.target.value)}
                />
                <input
                  id="logs-aws-secret"
                  name="awsSecretKey"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder="AWS STS Secret Access Key"
                  value={awsSecretKey}
                  onChange={(e) => setAwsSecretKey(e.target.value)}
                />
                <input
                  id="logs-aws-session"
                  name="awsSessionToken"
                  type="password"
                  placeholder="AWS STS Session Token (for temporary creds)"
                  value={awsSessionToken}
                  onChange={(e) => setAwsSessionToken(e.target.value)}
                  style={{ gridColumn: "1 / -1" }}
                />
              </>
            )}
          </div>
        </div>
      )}

      <div className="logs-filters">
        <select
          id="logs-component"
          name="logsComponent"
          aria-label="Filter by component"
          value={component}
          onChange={(e) => setComponent(e.target.value)}
        >
          <option value="">All components ({knownComponents.length})</option>
          {knownComponents.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <input
          id="logs-search"
          name="logsSearch"
          type="search"
          aria-label="Search logs"
          placeholder="Filter text…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {error && (
        <div className="error" style={{ margin: "6px 10px" }}>
          {error}
        </div>
      )}

      <div className="logs-list" aria-live="polite">
        {loading && !result && events.length === 0 ? (
          <div style={{ display: "grid", gap: 8, padding: 10 }}>
            <Skeleton width="90%" height={14} />
            <Skeleton width="76%" height={14} />
            <Skeleton width="84%" height={14} />
          </div>
        ) : events.length === 0 ? (
          <div className="logs-empty">
            <div className="sub">
              {result?.note ??
                `No logs found in the last ${since} for stage "${stage}". Start \`sst dev\` or deploy to AWS to see logs here.`}
            </div>
          </div>
        ) : (
          events.map((ev) => (
            <div
              key={ev.dedupeKey}
              className={`log-row${ev.level === "ERROR" ? " is-error" : ev.level === "WARN" ? " is-warn" : ""}`}
            >
              <div className="log-row-head">
                <span className="log-ts">{formatTime(ev.ts)}</span>
                <span className={`log-lvl log-lvl-${(ev.level ?? "LOG").toLowerCase()}`}>
                  {ev.level ?? "LOG"}
                </span>
                <span className="log-comp" title={ev.logGroup ?? ev.source}>
                  {ev.component}
                </span>
                {ev.report && (
                  <span className="log-report-pill">
                    {ev.report.durationMs !== undefined
                      ? `${ev.report.durationMs.toFixed(1)}ms`
                      : ""}
                    {ev.report.maxMemoryUsedMb !== undefined
                      ? ` · ${ev.report.maxMemoryUsedMb}MB`
                      : ""}
                    {ev.report.initDurationMs !== undefined
                      ? ` · cold ${ev.report.initDurationMs.toFixed(0)}ms`
                      : ""}
                  </span>
                )}
                {ev.level === "ERROR" && (
                  <button
                    type="button"
                    className="log-ai-btn"
                    onClick={() => onAskAssistant(formatDiagnosePrompt(ev))}
                  >
                    Diagnose with AI →
                  </button>
                )}
              </div>
              <div className="log-msg">{ev.message}</div>
              {ev.error && ev.error.frames.length > 0 && (
                <details className="log-trace">
                  <summary>
                    Stack trace ({ev.error.frames.length} frame
                    {ev.error.frames.length === 1 ? "" : "s"})
                  </summary>
                  <pre>
                    {ev.error.frames
                      .map(
                        (f) =>
                          `at ${f.fn ? `${f.fn} ` : ""}(${f.file}:${f.line}${f.column ? `:${f.column}` : ""})${f.mapped ? " [TS]" : ""}`,
                      )
                      .join("\n")}
                  </pre>
                  {ev.error.frames[0]?.context && (
                    <pre className="log-context">
                      {ev.error.frames[0].context
                        .map((c) => `${c.highlight ? ">" : " "} ${c.line} | ${c.text}`)
                        .join("\n")}
                    </pre>
                  )}
                </details>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
