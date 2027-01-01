import { parseLogLine, parseSinceMs } from "./parser";
import type { LogEvent, LogLevel, LogQueryResult } from "./types";

export interface AwsTempCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface CloudWatchHttpOptions {
  app: string;
  stage: string;
  region: string;
  credentials: AwsTempCredentials;
  since?: string;
  component?: string;
  level?: LogLevel;
  pattern?: string;
  limit?: number;
  now?: number;
  fetchImpl?: typeof fetch;
}

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

async function hmacSha256(
  key: ArrayBuffer | Uint8Array<ArrayBuffer>,
  msg: string,
): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, enc.encode(msg));
}

/** Pure WebCrypto AWS Signature Version 4 signer (runs in Cloudflare Workers, Bun & Node). */
export async function signAwsJsonRequest(opts: {
  url: string;
  target: string;
  body: string;
  service: string;
  region: string;
  credentials: AwsTempCredentials;
  date?: Date;
}): Promise<Record<string, string>> {
  const u = new URL(opts.url);
  const now = opts.date ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = await sha256Hex(opts.body);

  const headers: Record<string, string> = {
    "content-type": "application/x-amz-json-1.1",
    host: u.host,
    "x-amz-date": amzDate,
    "x-amz-target": opts.target,
    ...(opts.credentials.sessionToken
      ? { "x-amz-security-token": opts.credentials.sessionToken }
      : {}),
  };

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join("");
  const signedHeaders = sortedKeys.join(";");
  const canonicalRequest = [
    "POST",
    u.pathname || "/",
    u.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${dateStamp}/${opts.region}/${opts.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join(
    "\n",
  );

  const kDate = await hmacSha256(enc.encode(`AWS4${opts.credentials.secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, opts.region);
  const kService = await hmacSha256(kRegion, opts.service);
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${opts.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function componentFromGroup(logGroup: string, prefix: string): string {
  const rest = logGroup.startsWith(prefix) ? logGroup.slice(prefix.length) : logGroup;
  return (
    rest
      .replace(/^\/aws\/lambda\//, "")
      .replace(/-[a-z0-9]{6,}$/i, "")
      .replace(/Function$/, "") || logGroup
  );
}

/**
 * Edge-compatible AWS CloudWatch Logs reader using WebCrypto SigV4 JSON-RPC
 * (zero AWS CLI or Node dependencies — runs directly inside Cloudflare Workers `ee/control-plane`).
 */
export async function readCloudWatchLogsHttp(
  options: CloudWatchHttpOptions,
): Promise<LogQueryResult> {
  const fetcher = options.fetchImpl ?? fetch;
  const endpoint = `https://logs.${options.region}.amazonaws.com/`;
  const prefix = `/aws/lambda/${options.app}-${options.stage}-`;

  const callLogs = async <T>(target: string, payload: Record<string, unknown>): Promise<T> => {
    const body = JSON.stringify(payload);
    const headers = await signAwsJsonRequest({
      url: endpoint,
      target: `Logs_20140328.${target}`,
      body,
      service: "logs",
      region: options.region,
      credentials: options.credentials,
    });
    const res = await fetcher(endpoint, { method: "POST", headers, body });
    const data = (await res.json().catch(() => ({}))) as T & { message?: string; __type?: string };
    if (!res.ok) {
      throw new Error(data.message ?? data.__type ?? `AWS CloudWatch Logs HTTP ${res.status}`);
    }
    return data;
  };

  let logGroups: string[];
  try {
    const res = await callLogs<{ logGroups?: Array<{ logGroupName?: string }> }>(
      "DescribeLogGroups",
      { logGroupNamePrefix: prefix, limit: 25 },
    );
    logGroups = (res.logGroups ?? [])
      .map((g) => g.logGroupName)
      .filter((name): name is string => typeof name === "string");
  } catch (err) {
    return {
      source: "cloudwatch",
      stage: options.stage,
      events: [],
      components: [],
      note: err instanceof Error ? err.message : String(err),
    };
  }

  const components = logGroups.map((g) => componentFromGroup(g, prefix)).sort();
  if (logGroups.length === 0) {
    return {
      source: "cloudwatch",
      stage: options.stage,
      events: [],
      components: [],
      note: `No CloudWatch log groups found with prefix ${prefix} in ${options.region}.`,
    };
  }

  const compFilter = options.component?.trim().toLowerCase() || "";
  const targetGroups = compFilter
    ? logGroups.filter((g) => componentFromGroup(g, prefix).toLowerCase().includes(compFilter))
    : logGroups;

  const sinceMs = parseSinceMs(options.since ?? "15m");
  const startTime = (options.now ?? Date.now()) - sinceMs;
  const perGroupLimit = Math.max(
    20,
    Math.min(200, Math.ceil((options.limit ?? 300) / Math.max(1, targetGroups.length))),
  );
  const pattern = options.pattern?.trim();

  const events: LogEvent[] = [];
  await Promise.all(
    targetGroups.slice(0, 12).map(async (logGroup) => {
      const comp = componentFromGroup(logGroup, prefix);
      try {
        const res = await callLogs<{
          events?: Array<{ eventId?: string; timestamp?: number; message?: string }>;
        }>("FilterLogEvents", {
          logGroupName: logGroup,
          startTime,
          limit: perGroupLimit,
          ...(pattern ? { filterPattern: pattern } : {}),
        });
        for (const ev of res.events ?? []) {
          if (!ev.message) continue;
          const parsed = parseLogLine(ev.message, {
            app: options.app,
            stage: options.stage,
            region: options.region,
            source: "cloudwatch",
            component: comp,
            logGroup,
            tsMs: ev.timestamp ?? Date.now(),
            uniqueSeed: `${logGroup}:${ev.eventId ?? ev.timestamp ?? ""}`,
          });
          if (options.level && parsed.level !== options.level) continue;
          events.push(parsed);
        }
      } catch {
        // Ignore individual log-group read error so remaining groups still render
      }
    }),
  );

  events.sort((a, b) => a.tsMs - b.tsMs);
  const limit = Math.max(1, Math.min(2000, options.limit ?? 300));
  const sliced = events.slice(-limit);
  return {
    source: "cloudwatch",
    stage: options.stage,
    events: sliced,
    components,
    ...(sliced.length === 0
      ? {
          note: `Connected to ${logGroups.length} AWS CloudWatch log groups (${components.join(", ")}), 0 events in the last ${options.since ?? "15m"}. Invoke an endpoint or widen the time window.`,
        }
      : {}),
  };
}
