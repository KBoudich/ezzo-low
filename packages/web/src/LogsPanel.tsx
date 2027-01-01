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
  const [source, setSource] = useState<"auto" | "local" | "cloudwatch">("auto");
  const [stage, setStage] = useState("dev");
  const [since, setSince] = useState<(typeof SINCE_OPTIONS)[number]>("15m");
  const [level, setLevel] = useState<"" | LogLevel>("");
  const [component, setComponent] = useState(selectedComponent ?? "");
  const [query, setQuery] = useState("");
  const [live, setLive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<LogQueryResult | null>(null);
  const [events, setEvents] = useState<LogEvent[]>([]);
  const [error, setError] = useState<string>();
  const streamRef = useRef<EventSource | null>(null);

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

  const fetchLogs = useCallback(async () => {
    if (mode === "cloud" && !api.getLogs) return;
    setLoading(true);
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
      });
      setResult(res);
      setEvents(res.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, mode, stackId, source, stage, since, component, level, query, savedProfile]);

  useEffect(() => {
    if (mode === "local") void fetchLogs();
  }, [mode, fetchLogs]);

  // Live SSE tailing when `live` is toggled on (local mode)
  useEffect(() => {
    streamRef.current?.close();
    streamRef.current = null;
    if (!live || mode !== "local") return;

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
  }, [live, mode, api, stackId, source, stage, since, component, level, query, savedProfile]);

  if (mode === "cloud") {
    return (
      <div className="logs-panel">
        <div className="logs-empty">
          <b>Live Stack Logs</b>
          <p className="sub">
            Local <code>sst dev</code> and AWS CloudWatch live log streaming are active in Ezzo Low
            local mode (<code>bun run dev</code>). In Ezzo Cloud, connect a read-only CloudWatch
            role (coming in Phase 3) or view CI deploy logs in <b>Test in cloud</b>.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="logs-panel">
      <div className="logs-toolbar">
        <select
          id="logs-source"
          name="logsSource"
          aria-label="Log source"
          value={source}
          onChange={(e) => setSource(e.target.value as "auto" | "local" | "cloudwatch")}
        >
          <option value="auto">Auto</option>
          <option value="local">Local (sst dev)</option>
          <option value="cloudwatch">CloudWatch</option>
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
      </div>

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
        {loading && events.length === 0 ? (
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
