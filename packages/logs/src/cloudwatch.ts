import { parseLogLine, parseSinceMs } from "./parser";
import type { LogEvent, LogLevel, LogQueryResult } from "./types";

export interface AwsCliResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export type AwsCliExec = (
  argv: string[],
  opts?: { timeoutMs?: number; env?: Record<string, string> },
) => Promise<AwsCliResult>;

export interface CloudWatchLogOptions {
  app: string;
  stage: string;
  region: string;
  profile?: string;
  since?: string;
  component?: string;
  level?: LogLevel;
  pattern?: string;
  limit?: number;
  now?: number;
  exec: AwsCliExec;
}

function componentNameFromLogGroup(logGroup: string, prefix: string): string {
  const rest = logGroup.startsWith(prefix) ? logGroup.slice(prefix.length) : logGroup;
  // SST v3/v4 log groups look like `/aws/lambda/<app>-<stage>-<ComponentName>Function-abcd1234`
  const cleaned = rest
    .replace(/^\/aws\/lambda\//, "")
    .replace(/-[a-z0-9]{6,}$/i, "")
    .replace(/Function$/, "");
  return cleaned || logGroup;
}

/**
 * Queries deployed AWS CloudWatch Logs for an SST v3/v4 stack using the local AWS CLI
 * (zero static credentials in the browser; respects the user's selected AWS profile/SSO session).
 */
export async function readCloudWatchLogs(options: CloudWatchLogOptions): Promise<LogQueryResult> {
  const prefix = `/aws/lambda/${options.app}-${options.stage}-`;
  const baseArgs = ["--region", options.region, "--output", "json"];
  if (options.profile) baseArgs.push("--profile", options.profile);

  const groupsRes = await options.exec(
    ["aws", "logs", "describe-log-groups", "--log-group-name-prefix", prefix, ...baseArgs],
    { timeoutMs: 15_000, env: { AWS_PAGER: "" } },
  );
  if (groupsRes.code !== 0) {
    const errLine =
      groupsRes.stderr
        .split("\n")
        .find((l) => l.trim())
        ?.trim() ?? "Could not query AWS CloudWatch Logs";
    return {
      source: "cloudwatch",
      stage: options.stage,
      events: [],
      components: [],
      note: errLine,
    };
  }

  let logGroups: string[] = [];
  try {
    const parsed = JSON.parse(groupsRes.stdout) as {
      logGroups?: Array<{ logGroupName?: string }>;
    };
    logGroups = (parsed.logGroups ?? [])
      .map((g) => g.logGroupName)
      .filter((name): name is string => typeof name === "string");
  } catch {
    return {
      source: "cloudwatch",
      stage: options.stage,
      events: [],
      components: [],
      note: "Unexpected response from AWS CloudWatch describe-log-groups.",
    };
  }

  const components = logGroups.map((g) => componentNameFromLogGroup(g, prefix)).sort();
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
    ? logGroups.filter((g) =>
        componentNameFromLogGroup(g, prefix).toLowerCase().includes(compFilter),
      )
    : logGroups;

  const sinceMs = parseSinceMs(options.since ?? "15m");
  const startTime = String((options.now ?? Date.now()) - sinceMs);
  const perGroupLimit = Math.max(
    20,
    Math.min(200, Math.ceil((options.limit ?? 300) / Math.max(1, targetGroups.length))),
  );
  const pattern = options.pattern?.trim();

  const events: LogEvent[] = [];
  await Promise.all(
    targetGroups.slice(0, 12).map(async (logGroup) => {
      const comp = componentNameFromLogGroup(logGroup, prefix);
      const argv = [
        "aws",
        "logs",
        "filter-log-events",
        "--log-group-name",
        logGroup,
        "--start-time",
        startTime,
        "--limit",
        String(perGroupLimit),
        ...baseArgs,
      ];
      if (pattern) argv.push("--filter-pattern", pattern);
      const res = await options.exec(argv, { timeoutMs: 20_000, env: { AWS_PAGER: "" } });
      if (res.code !== 0) return;
      try {
        const data = JSON.parse(res.stdout) as {
          events?: Array<{
            eventId?: string;
            timestamp?: number;
            message?: string;
            logStreamName?: string;
          }>;
        };
        for (const ev of data.events ?? []) {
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
        // Ignore malformed group chunk
      }
    }),
  );

  events.sort((a, b) => a.tsMs - b.tsMs);
  const limit = Math.max(1, Math.min(2000, options.limit ?? 300));
  return {
    source: "cloudwatch",
    stage: options.stage,
    events: events.slice(-limit),
    components,
  };
}
