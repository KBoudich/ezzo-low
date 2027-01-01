import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { parseLogLine, parseSinceMs } from "./parser";
import type { LogEvent, LogLevel, LogQueryResult } from "./types";

interface FileCursor {
  offset: number;
  ino: number;
  text: string;
  line: number;
  decoder: StringDecoder;
}

export interface LocalLogOptions {
  projectDir: string;
  app?: string;
  stage?: string;
  region?: string;
  since?: string;
  component?: string;
  level?: LogLevel;
  pattern?: string;
  now?: number;
}

/**
 * Incremental reader for SST v3/v4 local `sst dev` Lambda invocation logs
 * under `<projectDir>/.sst/log/lambda/<fn>/<ts>-<requestId>.log`.
 * Ported directly from `sst-console-cli/local-logs.cjs` into zero-dep TypeScript.
 */
export function createLocalLogReader(
  options: LocalLogOptions,
  emit: (event: LogEvent) => void,
): { scan: () => void; stage: string; available: boolean; reason?: string } {
  const project = path.resolve(options.projectDir);
  const stageFile = path.join(project, ".sst/stage");
  let stage = options.stage ?? "dev";
  if (fs.existsSync(stageFile)) {
    const diskStage = fs.readFileSync(stageFile, "utf8").trim();
    if (diskStage) stage = diskStage;
  }
  const root = path.join(project, ".sst/log/lambda");
  if (!fs.existsSync(root)) {
    return {
      scan: () => {},
      stage,
      available: false,
      reason: `No local invocation logs found at ${root}. Run \`sst dev\` to generate local Lambda logs.`,
    };
  }

  const sinceMs = parseSinceMs(options.since ?? "15m");
  const cutoff = (options.now ?? Date.now()) - sinceMs;
  const app = options.app ?? path.basename(project);
  const region = options.region ?? "eu-west-1";
  const patternLower = options.pattern?.trim().toLowerCase() || "";
  const compFilter = options.component?.trim().toLowerCase() || "";
  const files = new Map<string, FileCursor>();

  const scan = () => {
    if (!fs.existsSync(root)) return;
    const pending: Array<{ file: string; fn: string; tsMs: number; requestId: string }> = [];
    for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      if (compFilter && !dir.name.toLowerCase().includes(compFilter)) continue;
      const dirPath = path.join(root, dir.name);
      for (const name of fs.readdirSync(dirPath)) {
        const parsed = /^(\d+)-(.+)\.log$/.exec(name);
        if (!parsed) continue;
        const tsMs = Number(parsed[1]) * 1000;
        if (tsMs < cutoff) continue;
        pending.push({
          file: path.join(dirPath, name),
          fn: dir.name,
          tsMs,
          requestId: parsed[2]!,
        });
      }
    }
    pending.sort((a, b) => a.tsMs - b.tsMs || a.file.localeCompare(b.file));

    for (const item of pending) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(item.file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw err;
      }
      let state = files.get(item.file);
      if (!state || stat.size < state.offset || stat.ino !== state.ino) {
        state = {
          offset: 0,
          ino: stat.ino,
          text: "",
          line: 0,
          decoder: new StringDecoder("utf8"),
        };
        files.set(item.file, state);
      }
      if (stat.size === state.offset) continue;
      const fd = fs.openSync(item.file, "r");
      const buf = new Uint8Array(64 * 1024);
      try {
        while (state.offset < stat.size) {
          const count = fs.readSync(
            fd,
            buf,
            0,
            Math.min(buf.length, stat.size - state.offset),
            state.offset,
          );
          if (!count) break;
          state.offset += count;
          state.text += state.decoder.write(Buffer.from(buf.subarray(0, count)));
          let end = state.text.indexOf("\n");
          while (end !== -1) {
            const rawLine = state.text.slice(0, end).replace(/\r$/, "");
            state.text = state.text.slice(end + 1);
            const lineNum = state.line++;
            end = state.text.indexOf("\n");
            if (!rawLine) continue;
            if (patternLower && !rawLine.toLowerCase().includes(patternLower)) continue;
            const event = parseLogLine(rawLine, {
              app,
              stage,
              region,
              source: "local",
              component: item.fn,
              logGroup: null,
              tsMs: item.tsMs,
              requestId: item.requestId,
              uniqueSeed: `${item.file}:${lineNum}`,
            });
            if (options.level && event.level !== options.level) continue;
            emit(event);
          }
        }
      } finally {
        fs.closeSync(fd);
      }
    }
  };

  return { scan, stage, available: true };
}

/** One-shot read of local `.sst/log/lambda/` logs with optional limit (most recent N). */
export function readLocalLogs(options: LocalLogOptions & { limit?: number }): LogQueryResult {
  const events: LogEvent[] = [];
  const components = new Set<string>();
  const reader = createLocalLogReader(options, (ev) => {
    components.add(ev.component);
    events.push(ev);
  });
  if (!reader.available) {
    return {
      source: "none",
      stage: reader.stage,
      events: [],
      components: [],
      ...(reader.reason ? { note: reader.reason } : {}),
    };
  }
  reader.scan();
  const limit = Math.max(1, Math.min(2000, options.limit ?? 300));
  return {
    source: "local",
    stage: reader.stage,
    events: events.slice(-limit),
    components: [...components].sort(),
  };
}
