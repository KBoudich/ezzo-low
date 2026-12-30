import { Fragment, type ReactNode, useState } from "react";

function CopyBtn({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="code-copy-btn"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          },
          () => {},
        );
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

/** Renders inline `code`, **bold**, and *italic* as safe React nodes (zero HTML injection). */
function renderInline(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  const token = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
  let last = 0;
  let key = 0;
  for (const m of line.matchAll(token)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(line.slice(last, idx));
    const raw = m[0];
    if (raw.startsWith("`")) {
      out.push(
        <code key={key++} className="md-inline-code">
          {raw.slice(1, -1)}
        </code>,
      );
    } else if (raw.startsWith("**")) {
      out.push(<strong key={key++}>{raw.slice(2, -2)}</strong>);
    } else if (raw.startsWith("*")) {
      out.push(<em key={key++}>{raw.slice(1, -1)}</em>);
    }
    last = idx + raw.length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

type Block =
  | { kind: "code"; lang: string; code: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "p"; lines: string[] };

function parseMarkdown(input: string): Block[] {
  const lines = input.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const fence = line.match(/^```([\w.+-]*)\s*$/);
    if (fence) {
      const lang = fence[1] ?? "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]! });
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i] ?? "")) {
        items.push((lines[i] ?? "").replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? "")) {
        items.push((lines[i] ?? "").replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }
    const pLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() &&
      !(lines[i] ?? "").startsWith("```") &&
      !/^(#{1,3})\s+/.test(lines[i] ?? "") &&
      !/^\s*[-*]\s+/.test(lines[i] ?? "") &&
      !/^\s*\d+\.\s+/.test(lines[i] ?? "")
    ) {
      pLines.push(lines[i] ?? "");
      i++;
    }
    if (pLines.length > 0) blocks.push({ kind: "p", lines: pLines });
  }
  return blocks;
}

/** Safe Markdown renderer for AI assistant messages with fenced code copy buttons. */
export function MarkdownText({ text }: { text: string }) {
  if (!text) return null;
  const blocks = parseMarkdown(text);
  return (
    <div className="md-body">
      {blocks.map((b, idx) => {
        const blockKey = `${b.kind}-${idx}`;
        if (b.kind === "code") {
          return (
            <div key={blockKey} className="md-code-block">
              <div className="md-code-head">
                <span>{b.lang || "code"}</span>
                <CopyBtn text={b.code} />
              </div>
              <pre>
                <code>{b.code}</code>
              </pre>
            </div>
          );
        }
        if (b.kind === "heading") {
          const Tag = b.level === 1 ? "h4" : b.level === 2 ? "h5" : "h6";
          return (
            <Tag key={blockKey} className="md-heading">
              {renderInline(b.text)}
            </Tag>
          );
        }
        if (b.kind === "ul") {
          return (
            <ul key={blockKey} className="md-list">
              {b.items.map((item, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown items never reorder
                <li key={`${blockKey}-li-${j}`}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        if (b.kind === "ol") {
          return (
            <ol key={blockKey} className="md-list">
              {b.items.map((item, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown items never reorder
                <li key={`${blockKey}-li-${j}`}>{renderInline(item)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={blockKey} className="md-p">
            {b.lines.map((l, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static parsed paragraph lines never reorder
              <Fragment key={`${blockKey}-ln-${j}`}>
                {j > 0 && <br />}
                {renderInline(l)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

type DiffLine = { type: "same" | "add" | "del"; text: string };

/** Lightweight line diff for inline file-change previews before Accept. */
function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.replace(/\r\n/g, "\n").split("\n") : [];
  const b = after ? after.replace(/\r\n/g, "\n").split("\n") : [];
  // For very large files, fall back to simple prefix/suffix diff to keep UI instantaneous.
  if (a.length * b.length > 60_000) {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length - 1;
    let endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) {
      endA--;
      endB--;
    }
    const out: DiffLine[] = [];
    for (let i = Math.max(0, start - 2); i < start; i++) out.push({ type: "same", text: a[i]! });
    for (let i = start; i <= endA; i++) out.push({ type: "del", text: a[i]! });
    for (let i = start; i <= endB; i++) out.push({ type: "add", text: b[i]! });
    for (let i = endA + 1; i <= Math.min(a.length - 1, endA + 2); i++) {
      out.push({ type: "same", text: a[i]! });
    }
    return out;
  }

  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? 1 + dp[i + 1]![j + 1]! : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const full: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      full.push({ type: "same", text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      full.push({ type: "del", text: a[i]! });
      i++;
    } else {
      full.push({ type: "add", text: b[j]! });
      j++;
    }
  }
  while (i < n) full.push({ type: "del", text: a[i++]! });
  while (j < m) full.push({ type: "add", text: b[j++]! });

  // Keep 2 context lines around each changed hunk.
  const keep = new Array<boolean>(full.length).fill(false);
  for (let k = 0; k < full.length; k++) {
    if (full[k]!.type !== "same") {
      for (let c = Math.max(0, k - 2); c <= Math.min(full.length - 1, k + 2); c++) keep[c] = true;
    }
  }
  return full.filter((_, k) => keep[k]);
}

/** Expandable unified diff preview for proposed AI file edits. */
export function FileDiffPreview({
  path,
  before,
  after,
  defaultOpen = false,
}: {
  path: string;
  before: string;
  after: string;
  defaultOpen?: boolean;
}) {
  const isNew = before === "";
  const lines = computeLineDiff(before, after);
  const adds = lines.filter((l) => l.type === "add").length;
  const dels = lines.filter((l) => l.type === "del").length;
  return (
    <details className="diff-card" open={defaultOpen}>
      <summary className="diff-head">
        <span className="diff-path">{path}</span>
        <span className="diff-stats">
          {isNew ? <span className="diff-new">new</span> : null}
          {adds > 0 && <span className="diff-add">+{adds}</span>}
          {dels > 0 && <span className="diff-del">-{dels}</span>}
        </span>
      </summary>
      <pre className="diff-body">
        {lines.slice(0, 120).map((l, idx) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static diff lines never reorder
          <div key={`${l.type}-${idx}`} className={`diff-line ${l.type}`}>
            <span className="diff-sigil">
              {l.type === "add" ? "+" : l.type === "del" ? "-" : " "}
            </span>
            <span>{l.text}</span>
          </div>
        ))}
        {lines.length > 120 && (
          <div className="diff-line same">… {lines.length - 120} more diff lines</div>
        )}
      </pre>
    </details>
  );
}
