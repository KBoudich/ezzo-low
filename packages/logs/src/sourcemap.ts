import type { LogError, SourceContextLine, StackFrame } from "./types";

const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VLQ_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < VLQ_CHARS.length; i++) VLQ_LOOKUP[VLQ_CHARS.charCodeAt(i)] = i;

interface RawSourceMap {
  version: number;
  sources: string[];
  sourcesContent?: Array<string | null>;
  names?: string[];
  mappings: string;
}

interface Segment {
  genCol: number;
  sourceIdx: number;
  origLine: number; // 1-based
  origCol: number; // 1-based
  nameIdx?: number;
}

function decodeVlq(str: string, pos: { i: number }): number {
  let result = 0;
  let shift = 0;
  let continuation = true;
  while (continuation && pos.i < str.length) {
    const code = str.charCodeAt(pos.i++);
    const digit = code < 128 ? VLQ_LOOKUP[code]! : -1;
    if (digit < 0) break;
    continuation = (digit & 32) !== 0;
    result += (digit & 31) << shift;
    shift += 5;
  }
  const neg = (result & 1) === 1;
  const val = result >> 1;
  return neg ? -val : val;
}

/**
 * Pure-TypeScript Source Map v3 decoder (zero WASM / external dependencies;
 * runs identically in Bun, Node, and Cloudflare Workers).
 */
export class SourceMapLookup {
  private readonly sources: string[];
  private readonly sourcesContent: Array<string | null>;
  private readonly names: string[];
  private readonly lines: Segment[][];

  constructor(raw: RawSourceMap) {
    this.sources = raw.sources ?? [];
    this.sourcesContent = raw.sourcesContent ?? [];
    this.names = raw.names ?? [];
    this.lines = [];

    let sourceIdx = 0;
    let origLine = 0;
    let origCol = 0;
    let nameIdx = 0;

    for (const lineStr of (raw.mappings ?? "").split(";")) {
      const segs: Segment[] = [];
      let genCol = 0;
      if (lineStr.length > 0) {
        for (const segStr of lineStr.split(",")) {
          if (!segStr) continue;
          const pos = { i: 0 };
          genCol += decodeVlq(segStr, pos);
          if (pos.i >= segStr.length) continue;
          sourceIdx += decodeVlq(segStr, pos);
          origLine += decodeVlq(segStr, pos);
          origCol += decodeVlq(segStr, pos);
          let segName: number | undefined;
          if (pos.i < segStr.length) {
            nameIdx += decodeVlq(segStr, pos);
            segName = nameIdx;
          }
          segs.push({
            genCol,
            sourceIdx,
            origLine: origLine + 1,
            origCol: origCol + 1,
            ...(segName !== undefined ? { nameIdx: segName } : {}),
          });
        }
      }
      this.lines.push(segs);
    }
  }

  /** Maps a 1-based generated line & 1-based column back to original TypeScript source + ±contextRadius lines. */
  originalPositionFor(
    generatedLine: number,
    generatedColumn = 1,
    contextRadius = 4,
  ): {
    source: string;
    line: number;
    column: number;
    name?: string;
    context?: SourceContextLine[];
  } | null {
    const segs = this.lines[generatedLine - 1];
    if (!segs || segs.length === 0) return null;
    const targetCol = Math.max(0, generatedColumn - 1);
    // Binary search for greatest segment with genCol <= targetCol
    let lo = 0;
    let hi = segs.length - 1;
    let best = segs[0]!;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = segs[mid]!;
      if (s.genCol <= targetCol) {
        best = s;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const source = this.sources[best.sourceIdx];
    if (!source) return null;
    const content = this.sourcesContent[best.sourceIdx];
    let context: SourceContextLine[] | undefined;
    if (typeof content === "string") {
      const all = content.split(/\r?\n/);
      const start = Math.max(1, best.origLine - contextRadius);
      const end = Math.min(all.length, best.origLine + contextRadius);
      context = [];
      for (let ln = start; ln <= end; ln++) {
        context.push({
          line: ln,
          text: all[ln - 1] ?? "",
          ...(ln === best.origLine ? { highlight: true } : {}),
        });
      }
    }
    const name = best.nameIdx !== undefined ? this.names[best.nameIdx] : undefined;
    return {
      source,
      line: best.origLine,
      column: best.origCol,
      ...(name ? { name } : {}),
      ...(context ? { context } : {}),
    };
  }
}

/** Remaps compiled JS stack frames in a `LogError` to original TypeScript locations with source context. */
export function remapLogError(error: LogError, lookup: SourceMapLookup): LogError {
  const frames: StackFrame[] = error.frames.map((frame) => {
    if (frame.file.startsWith("node:") || frame.file.includes("node_modules")) return frame;
    const mapped = lookup.originalPositionFor(frame.line, frame.column ?? 1);
    if (!mapped) return frame;
    return {
      ...(mapped.name ? { fn: mapped.name } : frame.fn ? { fn: frame.fn } : {}),
      file: mapped.source,
      line: mapped.line,
      column: mapped.column,
      mapped: true,
      ...(mapped.context ? { context: mapped.context } : {}),
    };
  });
  return { ...error, frames };
}
