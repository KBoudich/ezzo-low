/**
 * Edge-safe barrel for Cloudflare Workers & browser runtimes (zero `node:fs` imports).
 * Note: uses WebCrypto `crypto.subtle` for SigV4 and `parseLogLine` without Node filesystem APIs.
 */
export {
  type AwsTempCredentials,
  type CloudWatchHttpOptions,
  readCloudWatchLogsHttp,
  signAwsJsonRequest,
} from "./aws-http";
export { type CloudflareLogOptions, readCloudflareWorkerLogs } from "./cloudflare";
export { parseLambdaReport, parseLogLine, parseSinceMs, parseStackFrames } from "./parser";
export { remapLogError, SourceMapLookup } from "./sourcemap";
export type {
  LogError,
  LogEvent,
  LogLevel,
  LogLifecycle,
  LogQueryResult,
  LogReport,
  LogSource,
  SourceContextLine,
  StackFrame,
} from "./types";
