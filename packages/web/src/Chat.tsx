import { runAgent, type Turn } from "@ezzo-low/ai";
import type { Graph } from "@ezzo-low/graph";
import { useEffect, useRef, useState } from "react";
import { errorText, LiveView, pastMessages, useAgentTurn } from "./agentTurn";
import type { ChatMessage } from "./api";
import { type ConversationHandle, message, view } from "./conversation";
import { ModelPicker, SettingsForm, useSettings } from "./settings";

/** A change the assistant suggests. Nothing on the canvas changes until it is accepted. */
export type Proposal = {
  graph: Graph;
  summary: string[];
  /** Operations that were refused. */
  skipped: string[];
  /** Things the change leaves unfinished, such as a database with no VPC. */
  incomplete: string[];
  request: string;
};

export function Chat({
  conversation,
  graph,
  proposal,
  onPropose,
  onAccept,
}: {
  conversation: ConversationHandle;
  graph: Graph;
  proposal: Proposal | undefined;
  onPropose: (p: Proposal | undefined) => void;
  onAccept: () => void;
}) {
  const settings = useSettings();
  const [showSettings, setShowSettings] = useState(() => !settings.apiKey);
  const { messages } = conversation;
  const [draft, setDraft] = useState("");
  const { live, run, stop } = useAgentTurn();
  const busy = live !== undefined;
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
  }, [messages, proposal, live]);

  const send = async () => {
    const request = draft.trim();
    if (!request || busy) return;
    if (!settings.apiKey) {
      setShowSettings(true);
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
    setDraft("");
    const past = pastMessages(messages);
    append(message("user", request));
    try {
      const result = await run(({ model, signal, onEvent }) =>
        runAgent({
          model,
          graph,
          focus: { kind: "canvas" },
          request,
          turns: history,
          history: past,
          onEvent,
          signal,
        }),
      );
      const canvas = result.canvas;
      if (canvas) {
        pending.current = { turn: { request, summary: canvas.summary }, graph: canvas.graph };
        onPropose({ ...canvas, request });
      }
      append(
        message("assistant", result.text || (canvas ? "Proposed change:" : "No answer."), {
          ...(canvas ? { list: canvas.summary } : {}),
          steps: result.steps,
        }),
      );
    } catch (err) {
      append(message("assistant", errorText(err), { error: true }));
    }
  };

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
          {settings.apiKey ? "Key & endpoint" : "Add key"}
        </button>
      </div>
      {showSettings && <SettingsForm />}
      <ConversationBar conversation={conversation} onNew={startNew} busy={busy} />
      <div className="chat-log">
        {messages.length === 0 && !conversation.loading && (
          <div className="sub">
            Describe a system or a change, for example "an API to upload images to a bucket, with a
            queue and a worker that makes thumbnails". The assistant proposes a change on the
            canvas; nothing is applied until you accept it.
          </div>
        )}
        {messages.map((m) => (
          <MessageView key={m.id} message={m} />
        ))}
        {live && <LiveView live={live} idle="Thinking…" />}
        {proposal && (
          <div className="proposal">
            {proposal.incomplete.length > 0 && (
              <div className="sub">Still needed: {proposal.incomplete.join("; ")}</div>
            )}
            {proposal.skipped.length > 0 && (
              <div className="sub">
                Left out, because it was not valid: {proposal.skipped.join("; ")}
              </div>
            )}
            <button type="button" className="primary" onClick={onAccept}>
              Accept
            </button>
            <button type="button" onClick={() => onPropose(undefined)}>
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
        <textarea
          aria-label="Message to the assistant"
          placeholder={
            settings.apiKey ? "Describe what to build or change" : "Add an API key first"
          }
          value={draft}
          rows={2}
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
            <button type="button" onClick={stop}>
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
}: {
  message: ChatMessage;
  siteName?: (id: string) => string;
}) {
  const { text, list, steps } = view(m);
  const focus = m.metadata?.focus;
  return (
    <div className={`msg ${m.metadata?.error ? "error" : m.role}`}>
      {focus && <span className="msg-focus">{siteName ? siteName(focus) : focus}</span>}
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
      {text}
      {list.length > 0 && (
        <ul>
          {list.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines can repeat and never reorder
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Which conversation is open, the others, and a fresh one. */
export function ConversationBar({
  conversation,
  onNew,
  busy,
}: {
  conversation: ConversationHandle;
  onNew: () => void;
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
        {listed &&
          (confirming ? (
            <>
              <button type="button" className="danger" onClick={() => void conversation.remove()}>
                Delete for good
              </button>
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
          ))}
      </div>
      {problem && <div className="sub chat-problem">{problem}</div>}
    </>
  );
}
