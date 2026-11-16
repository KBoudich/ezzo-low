import {
  applyOps,
  askForOps,
  describeChange,
  OPENROUTER,
  placeNew,
  userPrompt,
} from "@ezzo-low/ai";
import type { Graph } from "@ezzo-low/graph";
import { useEffect, useRef, useState } from "react";

/** A change the assistant suggests. Nothing on the canvas changes until it is accepted. */
export type Proposal = { graph: Graph; summary: string[]; skipped: string[] };

type Settings = { apiKey: string; model: string; baseUrl: string };
type Message = { role: "user" | "assistant" | "error"; text: string; list?: string[] };

const STORAGE_KEY = "ezzo-low.ai";
const DEFAULTS: Settings = { apiKey: "", model: "anthropic/claude-haiku-5.5", baseUrl: OPENROUTER };
const MODELS = [
  "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-5.5",
  "openai/gpt-6-luna",
  "deepseek/deepseek-v4.1-flash",
];

// The key lives in this browser only. It is sent to the model provider and nowhere else.
function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

export function Chat({
  graph,
  proposal,
  onPropose,
  onAccept,
}: {
  graph: Graph;
  proposal: Proposal | undefined;
  onPropose: (p: Proposal | undefined) => void;
  onAccept: () => void;
}) {
  const [settings, setSettings] = useState(loadSettings);
  const [showSettings, setShowSettings] = useState(() => !loadSettings().apiKey);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  const save = (next: Settings) => {
    setSettings(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Private windows may refuse storage; the key then lasts for this page only.
    }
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
    onPropose(undefined);
    setDraft("");
    setMessages((m) => [...m, { role: "user", text: request }]);
    setBusy(true);
    try {
      let feedback: string | undefined;
      let result = { graph, errors: ["no answer"], applied: 0 };
      // One retry with the validation errors fed back to the model.
      for (let attempt = 0; attempt < 2; attempt++) {
        const answer = await askForOps({ ...settings, user: userPrompt(graph, request), feedback });
        result =
          answer.operations === undefined
            ? { graph, errors: ["The model answered without using the canvas tool."], applied: 0 }
            : applyOps(graph, answer.operations);
        if (result.errors.length === 0) break;
        feedback = result.errors.join("\n");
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
        onPropose({ graph: next, summary, skipped: result.errors });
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

      {showSettings && (
        <div className="chat-settings">
          <label className="field">
            <span>API key</span>
            <input
              type="password"
              autoComplete="off"
              placeholder="Your OpenRouter key"
              value={settings.apiKey}
              onChange={(e) => save({ ...settings, apiKey: e.target.value })}
            />
          </label>
          <label className="field">
            <span>Model</span>
            <input
              type="text"
              list="models"
              value={settings.model}
              onChange={(e) => save({ ...settings, model: e.target.value })}
            />
          </label>
          <datalist id="models">
            {MODELS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <label className="field">
            <span>Endpoint</span>
            <input
              type="text"
              value={settings.baseUrl}
              onChange={(e) => save({ ...settings, baseUrl: e.target.value })}
            />
          </label>
          <div className="sub">
            Your key is stored in this browser only and sent only to the endpoint above. Any
            OpenAI-compatible endpoint works, including a local one.
          </div>
        </div>
      )}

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
          <button type="button" onClick={() => setShowSettings((s) => !s)}>
            {showSettings ? "Hide settings" : settings.model}
          </button>
          <button type="submit" className="primary" disabled={busy || !draft.trim()}>
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
