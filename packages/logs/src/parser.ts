import { createHash } from "node:crypto";
import type {
  LogError,
  LogEvent,
  LogLevel,
  LogLifecycle,
  LogReport,
  LogSource,
  StackFrame,
} from "./types";

const DURATION_UNITS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Parses compact durations like "5m", "15m", "1h", "24h", "7d" into milliseconds. */
export function parseSinceMs(since: string, fallbackMs = 15 * 60_000): number {
  const m = /^(\d+)([smhd])$/i.exec(since.trim());
  if (!m) return fallbackMs;
  const unit = DURATION_UNITS[m[2]!.toLowerCase()];
  return unit ? Number(m[1]) * unit : fallbackMs;
}

/** Deterministic SHA-256 deduplication key matching sst-console-cli's schema. */
export function dedupeKeyFor(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join(":")).digest("hex");
}

/** Parses AWS Lambda `REPORT RequestId: ...` lines into structured performance metrics. */
export function parseLambdaReport(line: string): LogReport | null {
  if (!line.startsWith("REPORT RequestId:")) return null;
  const num = (re: RegExp): number | undefined => {
    const m = re.exec(line);
    return m ? Number(m[1]) : undefined;
  };
  const durationMs = num(/Duration:\s*([\d.]+)\s*ms/i);
  const billedDurationMs = num(/Billed Duration:\s*([\d.]+)\s*ms/i);
  const memorySizeMb = num(/Memory Size:\s*([\d.]+)\s*MB/i);
  const maxMemoryUsedMb = num(/Max Memory Used:\s*([\d.]+)\s*MB/i);
  const initDurationMs = num(/Init Duration:\s*([\d.]+)\s*ms/i);
  return {
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(billedDurationMs !== undefined ? { billedDurationMs } : {}),
    ...(memorySizeMb !== undefined ? { memorySizeMb } : {}),
    ...(maxMemoryUsedMb !== undefined ? { maxMemoryUsedMb } : {}),
    ...(initDurationMs !== undefined ? { initDurationMs } : {}),
  };
}

/** Extracts JS/TS stack frames from error output or multiline stack traces. */
export function parseStackFrames(text: string): StackFrame[] {
  const frames: StackFrame[] = [];
  const lineRe = /^\s*at\s+(?:(.+?)\s+\()?([^()\s]+?):(\d+)(?::(\d+))?\)?$/;
  for (const rawLine of text.split(/\r?\n/)) {
    const m = lineRe.exec(rawLine);
    if (!m) continue;
    const fn = m[1]?.trim();
    const file = m[2]!.replace(/^file:\/\//, "");
    const line = Number(m[3]);
    const column = m[4] ? Number(m[4]) : undefined;
    if (!Number.isFinite(line) || line <= 0) continue;
    frames.push({
      ...(fn ? { fn } : {}),
      file,
      line,
      ...(column !== undefined && Number.isFinite(column) ? { column } : {}),
    });
  }
  return frames;
}

function normalizeLevel(raw: unknown): LogLevel | null {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  if (upper === "ERROR" || upper === "FATAL" || upper === "ERR") return "ERROR";
  if (upper === "WARN" || upper === "WARNING") return "WARN";
  if (upper === "INFO") return "INFO";
  if (upper === "DEBUG" || upper === "TRACE") return "DEBUG";
  if (upper === "LOG") return "LOG";
  return null;
}

/**
 * Parses a raw Lambda / Worker log line into a normalized `LogEvent`.
 * Handles Lambda lifecycle lines (`START`, `END`, `REPORT`, `INIT_START`),
 * structured JSON logs (AWS Lambda JSON format & app JSON), and plain text errors.
 */
export function parseLogLine(
  rawMessage: string,
  meta: {
    app: string;
    stage: string;
    region: string;
    source: LogSource;
    component: string;
    logGroup: string | null;
    tsMs: number;
    requestId?: string | null;
    uniqueSeed: string;
  },
): LogEvent {
  const trimmed = rawMessage.trimEnd();
  let lifecycle: LogLifecycle = "log";
  let level: LogLevel | null = null;
  let requestId: string | null = meta.requestId ?? null;
  let report: LogReport | null = null;
  let error: LogError | null = null;
  let message = trimmed;

  const reqMatch = /RequestId:\s*([a-f0-9-]{8,})/i.exec(trimmed);
  if (reqMatch && !requestId) requestId = reqMatch[1]!;

  if (trimmed.startsWith("INIT_START")) {
    lifecycle = "cold_start";
    level = "INFO";
  } else if (trimmed.startsWith("START RequestId:")) {
    lifecycle = "start";
    level = "INFO";
  } else if (trimmed.startsWith("END RequestId:")) {
    lifecycle = "end";
    level = "INFO";
  } else if (trimmed.startsWith("REPORT RequestId:")) {
    lifecycle = "report";
    report = parseLambdaReport(trimmed);
    level = "INFO";
  } else {
    // Strip standard AWS Lambda tab-delimited prefix: "<iso>\t<requestId>\t<LEVEL>\t<msg>"
    const awsTab =
      /^(\d{4}-\d{2}-\d{2}T[^\t]+)\t([a-f0-9-]{8,})\t(ERROR|WARN|INFO|DEBUG|TRACE)\t([\s\S]*)$/i.exec(
        trimmed,
      );
    if (awsTab) {
      if (!requestId) requestId = awsTab[2]!;
      level = normalizeLevel(awsTab[3]);
      message = awsTab[4]!;
    }

    // Try structured JSON log payload (e.g. Lambda JSON error or pino/winston/console JSON)
    if (message.startsWith("{") && message.endsWith("}")) {
      try {
        const obj = JSON.parse(message) as Record<string, unknown>;
        const parsedLevel = normalizeLevel(obj.level);
        if (parsedLevel) level = parsedLevel;
        if (typeof obj.requestId === "string" && !requestId) requestId = obj.requestId;
        if (typeof obj.errorType === "string" || typeof obj.errorMessage === "string") {
          level = "ERROR";
          const stackLines = Array.isArray(obj.stackTrace)
            ? obj.stackTrace.map(String).join("\n")
            : typeof obj.stack === "string"
              ? obj.stack
              : "";
          error = {
            ...(typeof obj.errorType === "string" ? { type: obj.errorType } : {}),
            message: typeof obj.errorMessage === "string" ? obj.errorMessage : message,
            frames: parseStackFrames(stackLines),
          };
          message = `${error.type ? `${error.type}: ` : ""}${error.message}`;
        } else if (typeof obj.message === "string") {
          message = obj.message;
        }
      } catch {
        // Not valid JSON; treat as plain text.
      }
    }

    if (!error) {
      const frames = parseStackFrames(message);
      if (frames.length > 0) {
        level = "ERROR";
        const firstLine = message.split(/\r?\n/)[0] ?? message;
        const errHead = /^([A-Za-z_$][\w$]*Error):\s*(.*)$/.exec(firstLine);
        error = {
          ...(errHead ? { type: errHead[1] } : {}),
          message: errHead ? errHead[2]! : firstLine,
          frames,
        };
      }
    }

    if (!level) {
      if (/\b(ERROR|UnhandledPromiseRejection|Exception|FATAL)\b/.test(message)) level = "ERROR";
      else if (/\bWARN(ING)?\b/.test(message)) level = "WARN";
      else if (/\bINFO\b/.test(message)) level = "INFO";
      else level = "LOG";
    }
  }

  return {
    app: meta.app,
    stage: meta.stage,
    region: meta.region,
    source: meta.source,
    component: meta.component,
    logGroup: meta.logGroup,
    ts: new Date(meta.tsMs).toISOString(),
    tsMs: meta.tsMs,
    requestId,
    lifecycle,
    level,
    message,
    error,
    report,
    dedupeKey: dedupeKeyFor([meta.uniqueSeed, message]),
  };
}
