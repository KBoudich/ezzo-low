import {
  applyOps,
  askForOps,
  describeChange,
  placeNew,
  type Turn,
  userPrompt,
  WIDE,
} from "@ezzo-low/ai";
import type { Graph } from "@ezzo-low/graph";
import { useEffect, useRef, useState } from "react";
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

type Message = { role: "user" | "assistant" | "error"; text: string; list?: string[] };

/** What survives a reload: the visible log and the turns the model remembers. Kept per stack in this browser. */
type Saved = { messages: Message[]; history: Turn[] };
const MAX_SAVED_MESSAGES = 200;
const keyFor = (stackId: string) => `ezzo-low.chat.${stackId}`;

function loadChat(stackId: string): Saved {
  try {
    const raw = JSON.parse(
      localStorage.getItem(keyFor(stackId)) ?? "null",
    ) as Partial<Saved> | null;
    return {
      messages: Array.isArray(raw?.messages) ? raw.messages : [],
      history: Array.isArray(raw?.history) ? raw.history : [],
    };
  } catch {
    return { messages: [], history: [] };
  }
}

function saveChat(stackId: string, saved: Saved) {
  try {
    localStorage.setItem(
      keyFor(stackId),
      JSON.stringify({ ...saved, messages: saved.messages.slice(-MAX_SAVED_MESSAGES) }),
    );
  } catch {
    // Storage may be full or blocked; the conversation then lasts for this page only.
  }
}

export function Chat({
  stackId,
  graph,
  proposal,
  onPropose,
  onAccept,
}: {
  stackId: string;
  graph: Graph;
  proposal: Proposal | undefined;
  onPropose: (p: Proposal | undefined) => void;
  onAccept: () => void;
}) {
  const settings = useSettings();
  const [showSettings, setShowSettings] = useState(() => !settings.apiKey);
  const [messages, setMessages] = useState<Message[]>(() => loadChat(stackId).messages);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  // What earlier requests did, so a follow-up like "make it run at 2am" can be understood.
  const history = useRef<Turn[]>(loadChat(stackId).history);
  // The last proposal, kept as history only if it was accepted (the canvas then matches it).
  const pending = useRef<{ turn: Turn; graph: Graph }>(undefined);

  // Save after every change, so the conversation is back after a reload or a tab switch.
  useEffect(() => {
    saveChat(stackId, { messages, history: history.current });
  }, [stackId, messages]);

  const clear = () => {
    history.current = [];
    pending.current = undefined;
    onPropose(undefined);
    setMessages([]);
  };

  // Keep the newest message in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolling follows these on purpose
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, proposal, busy]);

  const send = async () => {
    const request = draft.trim();
    if (!request || busy) return;
    if (!settings.apiKey) {
      setShowSettings(true);
      return;
    }
    const shape = (g: Graph) =>
      JSON.stringify([g.nodes.map((n) => n.id), g.edges.map((e) => e.id)]);
    if (pending.current && shape(pending.current.graph) === shape(graph)) {
      history.current.push(pending.current.turn);
    }
    pending.current = undefined;
    onPropose(undefined);
    setDraft("");
    setMessages((m) => [...m, { role: "user", text: request }]);
    setBusy(true);
    try {
      let feedback: string | undefined;
      let result = { graph, errors: ["no answer"], applied: 0, incomplete: [] as string[] };
      // One retry with the validation errors fed back to the model.
      for (let attempt = 0; attempt < 2; attempt++) {
        const answer = await askForOps({
          ...settings,
          offered: WIDE,
          user: userPrompt(graph, request, history.current),
          feedback,
        });
        result =
          answer.operations === undefined
            ? {
                graph,
                errors: ["The model answered without using the canvas tool."],
                applied: 0,
                incomplete: [],
              }
            : applyOps(graph, answer.operations);
        const bad = [...result.errors, ...result.incomplete];
        if (bad.length === 0) break;
        feedback = bad.join("\n");
      }
      const next = placeNew(graph, result.graph);
      const summary = describeChange(graph, next);
      if (summary.length === 0) {
        setMessages((m) => [
          ...m,
          {
            role: "error",
            text: "The model did not produce a change I could apply.",
            list: result.errors,
          },
        ]);
      } else {
        pending.current = { turn: { request, summary }, graph: next };
        onPropose({
          graph: next,
          summary,
          skipped: result.errors,
          incomplete: result.incomplete,
          request,
        });
        setMessages((m) => [...m, { role: "assistant", text: "Proposed change:", list: summary }]);
      }
    } catch (err) {
      setMessages((m) => [...m, { role: "error", text: String(err).replace(/^Error: /, "") }]);
    } finally {
      setBusy(false);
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
        {messages.length > 0 && (
          <button type="button" onClick={clear} title="Forget this conversation">
            Clear
          </button>
        )}
      </div>
      {showSettings && <SettingsForm />}
      <div className="chat-log">
        {messages.length === 0 && (
          <div className="sub">
            Describe a system or a change, for example "an API to upload images to a bucket, with a
            queue and a worker that makes thumbnails". The assistant proposes a change on the
            canvas; nothing is applied until you accept it.
          </div>
        )}
        {messages.map((m, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the log is append-only
          <div key={i} className={`msg ${m.role}`}>
            {m.text}
            {m.list && (
              <ul>
                {m.list.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {busy && <div className="msg assistant">Thinking…</div>}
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
          <button type="submit" className="primary" disabled={busy || !draft.trim()}>
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
