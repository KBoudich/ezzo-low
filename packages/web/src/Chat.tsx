import { runAgent, type Turn } from "@ezzo-low/ai";
import type { CostDelta, RateBundle } from "@ezzo-low/finops";
import { cloudsOf, type Files, type Graph } from "@ezzo-low/graph";
import { emitConfig, emitFile, parse } from "@ezzo-low/sync";
import { useEffect, useRef, useState } from "react";
import { errorText, type Live, LiveView, pastMessages, useAgentTurn } from "./agentTurn";
import type { ChatMessage } from "./api";
import { type ConversationHandle, message, view } from "./conversation";
import { DesignReport, type LinkState, type PulumiLink } from "./DesignReport";
import { readDesignReport } from "./designSession";
import { formatUsd } from "./FinOpsPanel";
import { FileDiffPreview, MarkdownText } from "./RichText";
import { ModelPicker, SettingsForm, useAiConnection } from "./settings";
import { useWorkspaceBackend } from "./workspaceBackend";

/** A change the assistant suggests. Nothing on the canvas changes until it is accepted. */
export type Proposal = {
  graph: Graph;
  summary: string[];
  /** Operations that were refused. */
  skipped: string[];
  /** Things the change leaves unfinished, such as a database with no VPC. */
  incomplete: string[];
  request: string;
  /** The assistant message that proposed it, so the conversation can go back to before it. */
  messageId?: string;
  /** The canvas it was made from. */
  base?: Graph;
  /** Made from an imported diagram: what is said in the conversation meanwhile revises it. */
  fromImport?: boolean;
  /** Estimated monthly cost impact of accepting this proposal. */
  costDelta?: CostDelta;
};

/** The conversation about an imported diagram: while it is open, what the person writes challenges the design. */
export type Discussion = {
  open: boolean;
  busy: boolean;
  /** Live progress while a design revision is running. */
  live?: Live | undefined;
  /** Cancels an in-flight design revision, if any. */
  stop?: () => void;
  /** Revises the design; the answer and the revised proposal arrive in the conversation. */
  challenge: (message: string) => Promise<void>;
  linkState: (link: PulumiLink) => LinkState;
  approveLink: (link: PulumiLink) => void;
};

const SUGGESTIONS = ["Make it cheaper", "Why not Lambda?", "What would break at 10x?"];

export function Chat({
  stackId,
  conversation,
  graph,
  proposal,
  onPropose,
  onAccept,
  goBack,
  onUndo,
  accepting,
  discussion,
  rates,
  projectFiles,
  onAcceptFiles,
  prefill,
  prefillAutoSend,
  onPrefillConsumed,
}: {
  discussion?: Discussion | undefined;
  rates?: RateBundle;
  /** Project files snapshot (handlers, Workers, package.json, Dockerfile) so the assistant can read & fix CI errors. */
  projectFiles?: Files;
  /** Merges accepted project file edits back into the stack's userFiles and saves. */
  onAcceptFiles?: (files: Files) => Promise<void>;
  prefill?: string;
  prefillAutoSend?: boolean;
  onPrefillConsumed?: () => void;
  /** True while an accepted proposal is being kept and applied. */
  accepting: boolean;
  /** For an assistant message whose change was accepted: go back to the stack as it was before it. */
  goBack: (messageId: string) => (() => void) | undefined;
  /** Undo the newest accepted change, if any. */
  onUndo: (() => void) | undefined;
  stackId?: string;
  conversation: ConversationHandle;
  graph: Graph;
  proposal: Proposal | undefined;
  onPropose: (p: Proposal | undefined) => void;
  onAccept: () => void;
}) {
  const { api } = useWorkspaceBackend();
  const ai = useAiConnection();
  const [showSettings, setShowSettings] = useState(false);
  const { messages } = conversation;
  const [draft, setDraft] = useState("");
  const [fileProposal, setFileProposal] = useState<{ files: Files; rejected: string[] }>();
  const [acceptingFiles, setAcceptingFiles] = useState(false);
  const { live, run, stop } = useAgentTurn();
  const talking = !!discussion?.open;
  const activeLive = live ?? discussion?.live;
  const busy = activeLive !== undefined || !!discussion?.busy;
  // Only the newest design report takes answers; older ones would revise a design they are not the latest of.
  const newestReport = [...messages].reverse().find((m) => view(m).design)?.id;
  const end = useRef<HTMLDivElement>(null);
  // The last proposal, remembered by the model only if it was accepted (the canvas then matches it).
  const pending = useRef<{ turn: Turn; graph: Graph }>(undefined);

  const startNew = () => {
    pending.current = undefined;
    onPropose(undefined);
    void conversation.startNew();
  };

  // Keep the newest message in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolling follows these on purpose
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, proposal, activeLive]);

  const send = async (overrideText?: string) => {
    const request = (overrideText ?? draft).trim();
    if (!request || busy) return;
    if (!ai.connected) {
      if (overrideText !== undefined) setDraft(overrideText);
      setShowSettings(true);
      return;
    }
    if (discussion?.open) {
      setDraft("");
      await discussion.challenge(request);
      return;
    }
    const shape = (g: Graph) =>
      JSON.stringify([g.nodes.map((n) => n.id), g.edges.map((e) => e.id)]);
    const { append, addTurn } = conversation.writer();
    // What earlier requests did, so a follow-up like "make it run at 2am" can be understood.
    let history = conversation.turns;
    if (pending.current && shape(pending.current.graph) === shape(graph)) {
      addTurn(pending.current.turn);
      history = [...history, pending.current.turn];
    }
    pending.current = undefined;
    onPropose(undefined);
    setFileProposal(undefined);
    setDraft("");
    const past = pastMessages(messages);
    append(message("user", request));
    try {
      const result = await run(({ model, signal, onEvent }) =>
        runAgent({
          model,
          graph,
          focus: { kind: "canvas", ...(projectFiles ? { projectFiles } : {}) },
          request,
          turns: history,
          history: past,
          clouds: cloudsOf(graph),
          ...(rates ? { rates } : {}),
          verifyCanvas: (next) => {
            try {
              const infra = emitFile(next);
              emitConfig(next);
              const rt = parse(infra, next);
              if (rt.graph.nodes.length !== next.nodes.length) {
                return {
                  ok: false,
                  errors: [
                    `Emitted infra/app.ts parsed back ${rt.graph.nodes.length} nodes instead of ${next.nodes.length}; check component props or connections.`,
                  ],
                };
              }
              return { ok: true, errors: [] };
            } catch (e) {
              return { ok: false, errors: [e instanceof Error ? e.message : String(e)] };
            }
          },
          ...(stackId && api.getLogs
            ? {
                readLogs: async ({ level, query, limit }) => {
                  try {
                    const res = await api.getLogs!(stackId, {
                      since: "1h",
                      limit: limit ?? 40,
                      ...(level === "error"
                        ? { level: "ERROR" }
                        : level === "warn"
                          ? { level: "WARN" }
                          : {}),
                      ...(query ? { search: query } : {}),
                    });
                    if (res.events.length === 0) return "";
                    return res.events
                      .map((ev) => {
                        const base = `[${ev.ts}] ${ev.level} (${ev.source}/${ev.component}): ${ev.message}`;
                        const frames = ev.error?.frames?.length
                          ? `\n${ev.error.frames
                              .slice(0, 4)
                              .map((f) => `  at ${f.fn ? `${f.fn} ` : ""}(${f.file}:${f.line})`)
                              .join("\n")}`
                          : "";
                        return base + frames;
                      })
                      .join("\n");
                  } catch {
                    return "";
                  }
                },
              }
            : {}),
          onEvent,
          signal,
        }),
      );
      const canvas = result.canvas;
      const proposedFiles =
        result.files && Object.keys(result.files.files).length > 0 ? result.files : undefined;
      const fileList = proposedFiles
        ? Object.keys(proposedFiles.files)
            .sort()
            .map((p) => `Update ${p}`)
        : [];
      const reply = message(
        "assistant",
        result.text || (canvas || proposedFiles ? "Proposed change:" : "No answer."),
        {
          ...(canvas || fileList.length ? { list: [...(canvas?.summary ?? []), ...fileList] } : {}),
          steps: result.steps,
          usage: result.usage,
        },
      );
      if (canvas) {
        pending.current = { turn: { request, summary: canvas.summary }, graph: canvas.graph };
        onPropose({ ...canvas, request, messageId: reply.id, base: graph });
      }
      if (proposedFiles) {
        setFileProposal({ files: proposedFiles.files, rejected: proposedFiles.rejected });
      }
      append(reply);
    } catch (err) {
      append(message("assistant", errorText(err), { error: true }));
    }
  };

  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (!prefill) return;
    onPrefillConsumed?.();
    if (prefillAutoSend) {
      void sendRef.current(prefill);
    } else {
      setDraft(prefill);
    }
  }, [prefill, prefillAutoSend, onPrefillConsumed]);

  return (
    <div className="chat">
      <div className="chat-head">
        <ModelPicker />
        <button
          type="button"
          aria-expanded={showSettings}
          aria-label="Connection settings"
          title="API key and endpoint"
          onClick={() => setShowSettings((v) => !v)}
        >
          {ai.connected ? "Key & endpoint" : "Connect AI"}
        </button>
      </div>
      {showSettings && <SettingsForm />}
      <ConversationBar
        conversation={conversation}
        onNew={startNew}
        busy={busy || accepting}
        onUndo={onUndo}
      />
      <div className="chat-log">
        {messages.length === 0 && !conversation.loading && (
          <div className="sub">
            Describe a system or a change, for example "an API to upload images to a bucket, with a
            queue and a worker that makes thumbnails". The assistant proposes a change on the
            canvas; nothing is applied until you accept it.
          </div>
        )}
        {messages.map((m) => (
          <MessageView
            key={m.id}
            message={m}
            goBack={goBack(m.id)}
            {...(discussion
              ? {
                  design: {
                    linkState: discussion.linkState,
                    approveLink: discussion.approveLink,
                    busy: discussion.busy,
                    ...(talking && m.id === newestReport
                      ? { challenge: discussion.challenge }
                      : {}),
                  },
                }
              : {})}
          />
        ))}
        {activeLive && (
          <LiveView live={activeLive} idle={discussion?.live ? "Revising design…" : "Thinking…"} />
        )}
        {proposal && (
          <div className="proposal">
            {proposal.costDelta && (
              <div
                className={`cost-delta ${proposal.costDelta.diffExpected <= 0 ? "cheaper" : "pricier"}`}
              >
                Cost impact ({proposal.costDelta.preset}):{" "}
                {formatUsd(proposal.costDelta.before.expected)} →{" "}
                {formatUsd(proposal.costDelta.after.expected)}/mo (
                {proposal.costDelta.diffExpected >= 0 ? "+" : "-"}
                {formatUsd(Math.abs(proposal.costDelta.diffExpected))}
                {proposal.costDelta.diffPercent !== null
                  ? `, ${proposal.costDelta.diffPercent >= 0 ? "+" : ""}${proposal.costDelta.diffPercent}%`
                  : ""}
                )
              </div>
            )}
            {proposal.incomplete.length > 0 && (
              <div className="sub">Still needed: {proposal.incomplete.join("; ")}</div>
            )}
            {proposal.skipped.length > 0 && (
              <div className="sub">
                Left out, because it was not valid: {proposal.skipped.join("; ")}
              </div>
            )}
            <button type="button" className="primary" disabled={accepting} onClick={onAccept}>
              Accept
            </button>
            <button type="button" disabled={accepting} onClick={() => onPropose(undefined)}>
              Discard
            </button>
          </div>
        )}
        {fileProposal && onAcceptFiles && (
          <div className="proposal">
            <div>
              <b>Proposed file changes ({Object.keys(fileProposal.files).length}):</b>
            </div>
            <div className="diff-list">
              {Object.entries(fileProposal.files)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([path, nextContent], idx) => (
                  <FileDiffPreview
                    key={path}
                    path={path}
                    before={projectFiles?.[path] ?? ""}
                    after={nextContent}
                    defaultOpen={idx === 0}
                  />
                ))}
            </div>
            {fileProposal.rejected.length > 0 && (
              <div className="sub">Skipped: {fileProposal.rejected.join("; ")}</div>
            )}
            <button
              type="button"
              className="primary"
              disabled={acceptingFiles}
              onClick={() => {
                setAcceptingFiles(true);
                void onAcceptFiles(fileProposal.files)
                  .then(() => setFileProposal(undefined))
                  .finally(() => setAcceptingFiles(false));
              }}
            >
              {acceptingFiles ? "Applying…" : "Accept file changes"}
            </button>
            <button
              type="button"
              disabled={acceptingFiles}
              onClick={() => setFileProposal(undefined)}
            >
              Discard
            </button>
          </div>
        )}
        <div ref={end} />
      </div>

      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {talking && (
          <div className="import-options">
            {SUGGESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                className="import-chip"
                disabled={busy}
                onClick={() => void discussion?.challenge(q)}
              >
                {q}
              </button>
            ))}
          </div>
        )}
        <textarea
          id="chat-composer"
          name="chatMessage"
          aria-label="Message to the assistant"
          placeholder={
            !ai.connected
              ? "Add an API key first"
              : talking
                ? "Ask, push back, or change a decision in the imported design…"
                : "Describe what to build or change"
          }
          value={draft}
          rows={Math.min(7, Math.max(2, draft.split("\n").length))}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="chat-actions">
          <span className="sub">Enter to send · Shift+Enter for a new line</span>
          {busy ? (
            <button type="button" onClick={() => (discussion?.live ? discussion.stop?.() : stop())}>
              Stop
            </button>
          ) : (
            <button type="submit" className="primary" disabled={!draft.trim()}>
              Send
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

/** One message of the conversation. Workbench messages say which site they were about. */
export function MessageView({
  message: m,
  siteName,
  goBack,
  design: designUi,
}: {
  /** What an imported design's report needs to be useful: the canvas's view of its links, and the discussion. */
  design?: {
    linkState: (link: PulumiLink) => LinkState;
    approveLink: (link: PulumiLink) => void;
    busy: boolean;
    challenge?: (message: string) => Promise<void>;
  };
  message: ChatMessage;
  siteName?: (id: string) => string;
  goBack?: (() => void) | undefined;
}) {
  const { text, list, steps, design, image } = view(m);
  const report = designUi ? readDesignReport(design) : undefined;
  const challenge = designUi?.challenge;
  const focus = m.metadata?.focus;
  const isError = Boolean(m.metadata?.error);
  const roleLabel = isError ? "Error" : m.role === "user" ? "You" : "Ezzo AI";
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const lineCount = text ? text.split("\n").length : 0;
  const isLongUserMsg = m.role === "user" && (lineCount > 8 || text.length > 480);
  return (
    <div className={`msg ${isError ? "error" : m.role}`}>
      <div className="msg-head">
        <span className={`msg-role ${isError ? "err" : m.role}`}>{roleLabel}</span>
        {focus && <span className="msg-focus">{siteName ? siteName(focus) : focus}</span>}
        {m.role === "assistant" && text && (
          <button
            type="button"
            className="msg-copy-btn"
            onClick={() => {
              void navigator.clipboard?.writeText(text).then(
                () => {
                  setCopiedMsg(true);
                  setTimeout(() => setCopiedMsg(false), 1500);
                },
                () => {},
              );
            }}
          >
            {copiedMsg ? "Copied" : "Copy"}
          </button>
        )}
      </div>
      {image && <img className="msg-image" src={image.dataUrl} alt={`Picture: ${image.name}`} />}
      {steps.length > 0 && (
        <ul className="msg-steps">
          {steps.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines can repeat and never reorder
            <li key={i} className={line.endsWith(")") ? "fix" : "done"}>
              {line}
            </li>
          ))}
        </ul>
      )}
      {m.role === "assistant" ? (
        <MarkdownText text={text} />
      ) : isLongUserMsg ? (
        <>
          <div className={expanded ? "msg-user-body" : "msg-user-body clamped"}>{text}</div>
          <button
            type="button"
            className="msg-expand-btn"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded
              ? "Show less"
              : `Show full message (${lineCount > 1 ? `${lineCount} lines` : `${text.length} chars`})`}
          </button>
        </>
      ) : (
        text
      )}
      {list.length > 0 && (
        <ul>
          {list.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines can repeat and never reorder
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {report && designUi && (
        <div className="msg-design">
          <DesignReport
            design={report}
            linkState={designUi.linkState}
            onApproveLink={designUi.approveLink}
            onChallenge={challenge ? (q) => void challenge(q) : undefined}
            busy={designUi.busy}
          />
        </div>
      )}
      {m.metadata?.usage?.finishReason === "length" && (
        <div className="sub chat-problem">
          Model hit its output token limit — the response or tool call was cut off before finishing.
        </div>
      )}
      {m.metadata?.usage?.finishReason === "tool-calls" && (
        <div className="sub chat-problem">
          Reached the step limit while running tools before proposing a final change.
        </div>
      )}
      {m.metadata?.usage && <div className="msg-cost">{costLine(m.metadata.usage)}</div>}
      {goBack && (
        <button
          type="button"
          className="link msg-back"
          onClick={goBack}
          title="Put the canvas and files back as they were before this change. The current state is kept, so this can be undone too."
        >
          Go back to before this
        </button>
      )}
    </div>
  );
}

/** Which conversation is open, the others, and a fresh one. */
export function ConversationBar({
  conversation,
  onNew,
  busy,
  onUndo,
}: {
  conversation: ConversationHandle;
  onNew: () => void;
  onUndo?: (() => void) | undefined;
  /** While the assistant is answering, the conversation stays where the answer will go. */
  busy: boolean;
}) {
  const { chats, chatId, messages, problem } = conversation;
  const listed = chats.some((c) => c.id === chatId);
  // Deleting cannot be undone, so it takes a second click.
  const [confirming, setConfirming] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different conversation resets the question
  useEffect(() => setConfirming(false), [chatId]);
  return (
    <>
      <div className="chat-convo">
        <select
          aria-label="Conversation"
          value={chatId}
          disabled={busy || chats.length === 0}
          onChange={(e) => void conversation.open(e.target.value)}
        >
          {!listed && (
            <option value={chatId}>
              {messages.length ? "This conversation" : "New conversation"}
            </option>
          )}
          {chats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title || "Untitled"} · {new Date(c.updatedAt).toLocaleDateString()}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={onNew}
          disabled={busy || messages.length === 0}
          title="Start a new conversation; this one stays in the list"
        >
          New
        </button>
        {onUndo && (
          <button
            type="button"
            onClick={onUndo}
            disabled={busy}
            title="Undo the last accepted assistant change. The current state is kept, so this can be undone too."
          >
            Undo
          </button>
        )}
        {listed && (
          <span className="convo-delete">
            {confirming ? (
              <>
                <button type="button" className="danger" onClick={() => void conversation.remove()}>
                  Delete for good
                </button>
                {/* Keep takes the place Delete had, so a double click backs out instead of deleting. */}
                <button type="button" onClick={() => setConfirming(false)}>
                  Keep
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirming(true)}
                title="Delete this conversation"
              >
                Delete
              </button>
            )}
          </span>
        )}
      </div>
      {problem && <div className="sub chat-problem">{problem}</div>}
    </>
  );
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
/** "2 model calls · 3.1k tokens sent · 220 received": what an answer cost on the person's key. */
export function costLine(u: {
  calls: number;
  input?: number;
  output?: number;
  finishReason?: string;
}): string {
  const parts = [`${u.calls} model call${u.calls === 1 ? "" : "s"}`];
  if (u.input !== undefined) parts.push(`${k(u.input)} tokens sent`);
  if (u.output !== undefined) parts.push(`${k(u.output)} received`);
  if (u.finishReason) parts.push(`finish: ${u.finishReason}`);
  return parts.join(" · ");
}
