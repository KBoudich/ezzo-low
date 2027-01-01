import { parseLogLine, parseSinceMs } from "./parser";
import type { LogEvent, LogLevel, LogQueryResult } from "./types";

export interface CloudflareLogOptions {
  accountId: string;
  apiToken: string;
  app: string;
  stage: string;
  region?: string;
  since?: string;
  component?: string;
  level?: LogLevel;
  pattern?: string;
  limit?: number;
  now?: number;
  fetchImpl?: typeof fetch;
}

interface CfTelemetryEvent {
  timestamp?: number;
  $metadata?: {
    id?: string;
    service?: string;
    level?: string;
    message?: string;
    requestId?: string;
    trigger?: string;
    error?: string;
  };
  $workers?: {
    scriptName?: string;
    wallTimeMs?: number;
    cpuTimeMs?: number;
    outcome?: string;
  };
}

function componentFromScriptName(scriptName: string, prefix: string): string {
  const trimmed = scriptName.startsWith(prefix) ? scriptName.slice(prefix.length) : scriptName;
  return trimmed.replace(/Worker$/i, "") || scriptName;
}

/**
 * Queries Cloudflare Workers Observability Telemetry API for an SST v4 stack's Workers.
 * Pure `fetch()` — runs identically in Bun, Node, and Cloudflare Workers.
 */
export async function readCloudflareWorkerLogs(
  options: CloudflareLogOptions,
): Promise<LogQueryResult> {
  const fetcher = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const sinceMs = parseSinceMs(options.since ?? "15m");
  const from = now - sinceMs;
  const limit = Math.max(1, Math.min(500, options.limit ?? 200));
  const prefix = `${options.app}-${options.stage}-`;

  const filters: Array<Record<string, unknown>> = [
    { key: "$metadata.service", operation: "starts_with", type: "string", value: prefix },
  ];
  if (options.level) {
    filters.push({
      key: "$metadata.level",
      operation: "eq",
      type: "string",
      value: options.level.toLowerCase(),
    });
  }
  if (options.pattern?.trim()) {
    filters.push({
      key: "$metadata.message",
      operation: "includes",
      type: "string",
      value: options.pattern.trim(),
    });
  }

  const res = await fetcher(
    `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/workers/observability/telemetry/query`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.apiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        queryId: `ezzo-${now}`,
        view: "events",
        timeframe: { from, to: now },
        parameters: {
          filters,
          limit,
          orderBy: { value: "timestamp", order: "desc" },
        },
      }),
    },
  );

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      errors?: Array<{ message?: string }>;
    };
    const msg =
      body.errors?.[0]?.message ??
      `Cloudflare Workers Observability API returned HTTP ${res.status} (ensure token has Workers Observability: Read).`;
    return {
      source: "cloudflare",
      stage: options.stage,
      events: [],
      components: [],
      note: msg,
    };
  }

  const json = (await res.json().catch(() => ({}))) as {
    result?: { events?: { events?: CfTelemetryEvent[] } | CfTelemetryEvent[] };
  };
  const rawList = Array.isArray(json.result?.events)
    ? json.result.events
    : (json.result?.events?.events ?? []);

  const compFilter = options.component?.trim().toLowerCase() || "";
  const components = new Set<string>();
  const events: LogEvent[] = [];

  for (const item of rawList) {
    const scriptName = item.$workers?.scriptName ?? item.$metadata?.service ?? "worker";
    const comp = componentFromScriptName(scriptName, prefix);
    components.add(comp);
    if (compFilter && !comp.toLowerCase().includes(compFilter)) continue;

    const tsMs = typeof item.timestamp === "number" ? item.timestamp : now;
    const rawMsg =
      item.$metadata?.message ??
      item.$metadata?.error ??
      (item.$workers?.outcome ? `Worker invocation (${item.$workers.outcome})` : "");
    if (!rawMsg) continue;

    const ev = parseLogLine(rawMsg, {
      app: options.app,
      stage: options.stage,
      region: options.region ?? "edge",
      source: "cloudflare",
      component: comp,
      logGroup: scriptName,
      tsMs,
      requestId: item.$metadata?.requestId ?? null,
      uniqueSeed: `cf:${scriptName}:${item.$metadata?.id ?? tsMs}`,
    });

    if (item.$metadata?.level) {
      const upper = item.$metadata.level.toUpperCase();
      if (upper === "ERROR" || upper === "WARN" || upper === "INFO" || upper === "DEBUG") {
        ev.level = upper;
      }
    }
    if (item.$workers?.outcome === "exception") {
      ev.level = "ERROR";
    }
    if (typeof item.$workers?.wallTimeMs === "number") {
      ev.report = { durationMs: item.$workers.wallTimeMs };
    }
    if (options.level && ev.level !== options.level) continue;
    events.push(ev);
  }

  events.sort((a, b) => a.tsMs - b.tsMs);
  return {
    source: "cloudflare",
    stage: options.stage,
    events: events.slice(-limit),
    components: [...components].sort(),
    ...(events.length === 0
      ? {
          note: `No Cloudflare Worker telemetry events found for "${prefix}*" in the last ${options.since ?? "15m"}. Ensure Workers Observability is enabled on the Worker.`,
        }
      : {}),
  };
}
