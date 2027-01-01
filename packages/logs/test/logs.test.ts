import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createLocalLogReader,
  parseLambdaReport,
  parseLogLine,
  parseSinceMs,
  readCloudflareWorkerLogs,
  readCloudWatchLogs,
  readCloudWatchLogsHttp,
  readLocalLogs,
  remapLogError,
  SourceMapLookup,
} from "../src";

describe("@ezzo-low/logs", () => {
  test("parses duration strings", () => {
    expect(parseSinceMs("5m")).toBe(5 * 60_000);
    expect(parseSinceMs("2h")).toBe(2 * 3_600_000);
    expect(parseSinceMs("1d")).toBe(86_400_000);
    expect(parseSinceMs("invalid", 1234)).toBe(1234);
  });

  test("parses Lambda REPORT metrics including Init Duration cold starts", () => {
    const line =
      "REPORT RequestId: 12345678-abcd-ef00-1234-567890abcdef\tDuration: 42.15 ms\tBilled Duration: 43 ms\tMemory Size: 1024 MB\tMax Memory Used: 78 MB\tInit Duration: 215.40 ms";
    const rep = parseLambdaReport(line);
    expect(rep).toEqual({
      durationMs: 42.15,
      billedDurationMs: 43,
      memorySizeMb: 1024,
      maxMemoryUsedMb: 78,
      initDurationMs: 215.4,
    });
  });

  test("parses structured Lambda JSON errors with stack frames", () => {
    const raw = JSON.stringify({
      errorType: "TypeError",
      errorMessage: "Cannot read properties of undefined (reading 'id')",
      stackTrace: [
        "TypeError: Cannot read properties of undefined (reading 'id')",
        "    at handler (index.mjs:2:10)",
      ],
    });
    const ev = parseLogLine(raw, {
      app: "orders",
      stage: "dev",
      region: "eu-west-1",
      source: "cloudwatch",
      component: "CreateOrder",
      logGroup: "/aws/lambda/orders-dev-CreateOrder",
      tsMs: 1_700_000_000_000,
      uniqueSeed: "ev-1",
    });
    expect(ev.level).toBe("ERROR");
    expect(ev.error?.type).toBe("TypeError");
    expect(ev.error?.frames[0]).toEqual({ fn: "handler", file: "index.mjs", line: 2, column: 10 });
  });

  test("remaps compiled JS stack frames to original TypeScript with ±4 lines context", () => {
    // Minimal v3 source map mapping generated line 2 col 1 -> source 0 line 3 col 1
    const map = new SourceMapLookup({
      version: 3,
      sources: ["packages/functions/src/create.ts"],
      sourcesContent: [
        [
          "export async function handler(event: any) {",
          "  const body = JSON.parse(event.body);",
          "  return { id: body.order.id };",
          "}",
        ].join("\n"),
      ],
      mappings: ";AAEA",
    });
    const remapped = remapLogError(
      {
        type: "TypeError",
        message: "Cannot read properties of undefined",
        frames: [{ fn: "handler", file: "index.mjs", line: 2, column: 1 }],
      },
      map,
    );
    expect(remapped.frames[0]?.mapped).toBe(true);
    expect(remapped.frames[0]?.file).toBe("packages/functions/src/create.ts");
    expect(remapped.frames[0]?.line).toBe(3);
    expect(remapped.frames[0]?.context?.find((c) => c.highlight)?.text).toContain("body.order.id");
  });

  test("reads and incrementally follows local .sst/log/lambda invocation files", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ezzo-logs-test-"));
    try {
      fs.mkdirSync(path.join(tmp, ".sst/log/lambda/CreateOrder"), { recursive: true });
      fs.writeFileSync(path.join(tmp, ".sst/stage"), "kboudich\n");
      const nowSec = Math.floor(Date.now() / 1000);
      const logFile = path.join(tmp, `.sst/log/lambda/CreateOrder/${nowSec}-req-abc12345.log`);
      fs.writeFileSync(logFile, `{"level":"info","message":"order received"}\n`);

      const snap = readLocalLogs({ projectDir: tmp, since: "5m" });
      expect(snap.source).toBe("local");
      expect(snap.stage).toBe("kboudich");
      expect(snap.components).toEqual(["CreateOrder"]);
      expect(snap.events).toHaveLength(1);
      expect(snap.events[0]?.message).toBe("order received");

      // Incremental follow picks up appended lines without re-emitting earlier lines
      const streamed: string[] = [];
      const reader = createLocalLogReader({ projectDir: tmp, since: "5m" }, (ev) =>
        streamed.push(ev.message),
      );
      reader.scan();
      expect(streamed).toEqual(["order received"]);
      fs.appendFileSync(logFile, "ERROR failed to lock seat\n");
      reader.scan();
      expect(streamed).toEqual(["order received", "ERROR failed to lock seat"]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("queries CloudWatch log groups and filters events via injected AWS CLI runner", async () => {
    const calls: string[][] = [];
    const res = await readCloudWatchLogs({
      app: "orders",
      stage: "preview",
      region: "eu-west-1",
      since: "15m",
      exec: async (argv) => {
        calls.push(argv);
        if (argv.includes("describe-log-groups")) {
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              logGroups: [
                { logGroupName: "/aws/lambda/orders-preview-CreateOrderFunction-ab12cd" },
              ],
            }),
          };
        }
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            events: [
              {
                eventId: "1",
                timestamp: 1_700_000_000_000,
                message:
                  "REPORT RequestId: 12345678-aaaa-bbbb-cccc-1234567890ab\tDuration: 12.5 ms\tBilled Duration: 13 ms\tMemory Size: 512 MB\tMax Memory Used: 64 MB",
              },
            ],
          }),
        };
      },
    });
    expect(calls).toHaveLength(2);
    expect(res.components).toEqual(["CreateOrder"]);
    expect(res.events).toHaveLength(1);
    expect(res.events[0]?.lifecycle).toBe("report");
    expect(res.events[0]?.report?.durationMs).toBe(12.5);
  });

  test("queries Cloudflare Workers Observability telemetry API and normalizes events", async () => {
    const res = await readCloudflareWorkerLogs({
      accountId: "acc123",
      apiToken: "tok_test",
      app: "ticketmaster",
      stage: "preview",
      since: "15m",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            result: {
              events: {
                events: [
                  {
                    timestamp: 1_700_000_001_000,
                    $metadata: {
                      id: "cf-1",
                      service: "ticketmaster-preview-OnSaleEdgeGateWorker",
                      level: "error",
                      message: "Turnstile verification failed",
                      requestId: "req-cf-1",
                    },
                    $workers: {
                      scriptName: "ticketmaster-preview-OnSaleEdgeGateWorker",
                      wallTimeMs: 14.2,
                      outcome: "exception",
                    },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch,
    });
    expect(res.source).toBe("cloudflare");
    expect(res.components).toEqual(["OnSaleEdgeGate"]);
    expect(res.events).toHaveLength(1);
    expect(res.events[0]?.level).toBe("ERROR");
    expect(res.events[0]?.report?.durationMs).toBe(14.2);
  });

  test("signs and queries AWS CloudWatch Logs over HTTP using WebCrypto SigV4", async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const res = await readCloudWatchLogsHttp({
      app: "ticketmaster",
      stage: "preview",
      region: "eu-west-1",
      credentials: {
        accessKeyId: "ASIATEST1234567890",
        secretAccessKey: "secret-test-key",
        sessionToken: "session-tok",
      },
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        seenHeaders.push(hdrs);
        if (hdrs["x-amz-target"]?.includes("DescribeLogGroups")) {
          return new Response(
            JSON.stringify({
              logGroups: [
                { logGroupName: "/aws/lambda/ticketmaster-preview-LockSeat5MinFunction-xyz123" },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            events: [{ eventId: "e1", timestamp: 1_700_000_002_000, message: "INFO seat locked" }],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });
    expect(seenHeaders[0]?.authorization).toContain("AWS4-HMAC-SHA256");
    expect(seenHeaders[0]?.["x-amz-security-token"]).toBe("session-tok");
    expect(res.components).toEqual(["LockSeat5Min"]);
    expect(res.events[0]?.message).toBe("INFO seat locked");
  });
});
