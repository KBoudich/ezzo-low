export type LogSource = "local" | "cloudwatch" | "cloudflare";

export type LogLifecycle = "start" | "end" | "report" | "cold_start" | "log";

export type LogLevel = "ERROR" | "WARN" | "INFO" | "DEBUG" | "LOG";

export interface LogReport {
  durationMs?: number;
  billedDurationMs?: number;
  memorySizeMb?: number;
  maxMemoryUsedMb?: number;
  initDurationMs?: number;
}

export interface SourceContextLine {
  line: number;
  text: string;
  highlight?: boolean;
}

export interface StackFrame {
  fn?: string;
  file: string;
  line: number;
  column?: number;
  mapped?: boolean;
  context?: SourceContextLine[];
}

export interface LogError {
  type?: string;
  message: string;
  frames: StackFrame[];
}

export interface LogEvent {
  app: string;
  stage: string;
  region: string;
  source: LogSource;
  /** Logical SST component / function name (e.g. "CreateOrder" or "OnSaleEdgeGate"). */
  component: string;
  logGroup: string | null;
  ts: string;
  tsMs: number;
  requestId: string | null;
  lifecycle: LogLifecycle;
  level: LogLevel | null;
  message: string;
  error: LogError | null;
  report: LogReport | null;
  dedupeKey: string;
}

export interface LogQueryResult {
  source: LogSource | "none";
  stage: string;
  events: LogEvent[];
  components: string[];
  note?: string;
}
