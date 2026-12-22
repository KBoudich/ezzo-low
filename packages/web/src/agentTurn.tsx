import { type AgentEvent, modelFrom, type PastMessage } from "@ezzo-low/ai";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatMessage } from "./api";
import { Busy } from "./Busy";
import { view } from "./conversation";
import { designDigest } from "./designSession";
import { useAiConnection, useSettings } from "./settings";

/** What the assistant is doing right now: the text so far and the tools it called. */
export type Live = { text: string; steps: { label: string; done: boolean; ok: boolean }[] };

/** The conversation as plain text for the model: user and assistant messages, not error notes. */
export function pastMessages(messages: ChatMessage[]): PastMessage[] {
  return messages
    .filter((m) => !m.metadata?.error)
    .map((m) => {
      const { text, list, design } = view(m);
      const digest = designDigest(design);
      const full = list.length ? `${text}\n- ${list.join("\n- ")}` : text;
      return { role: m.role, text: digest ? `${full}\n${digest}` : full };
    });
}

/**
 * Runs one request through the agent with the person's own model settings, streaming into `live`, and can be
 * stopped. The caller decides what to keep from the result.
 */
export function useAgentTurn(options: { stopOnClose?: boolean } = {}) {
  const settings = useSettings();
  const ai = useAiConnection();
  const [live, setLive] = useState<Live>();
  const controller = useRef<AbortController>(undefined);
  // Closing the workbench stops its request, so it does not keep spending the key for files nobody will see.
  // The canvas chat keeps going when its tab is hidden: its answer still lands in the conversation.
  const stopOnClose = options.stopOnClose ?? false;
  useEffect(
    () => () => {
      if (stopOnClose) controller.current?.abort();
    },
    [stopOnClose],
  );

  const run = useCallback(
    async <T,>(
      work: (ctx: {
        model: ReturnType<typeof modelFrom>;
        signal: AbortSignal;
        onEvent: (e: AgentEvent) => void;
      }) => Promise<T>,
    ): Promise<T> => {
      const abort = new AbortController();
      controller.current = abort;
      setLive({ text: "", steps: [] });
      const onEvent = (e: AgentEvent) =>
        setLive((l) => {
          const cur = l ?? { text: "", steps: [] };
          // A draft is for the workbench's editor and preview, not for the message being written.
          if (e.type === "draft") return cur;
          if (e.type === "text") return { ...cur, text: cur.text + e.text };
          if (e.type === "tool")
            return { ...cur, steps: [...cur.steps, { label: e.label, done: false, ok: true }] };
          const steps = [...cur.steps];
          const i = steps.findLastIndex((s) => !s.done && s.label === e.label);
          if (i >= 0) steps[i] = { label: e.label, done: true, ok: e.ok };
          return { ...cur, steps };
        });
      try {
        return await work({
          model: modelFrom({
            apiKey: ai.apiKey,
            model: settings.model,
            provider: settings.provider,
            baseUrl: ai.baseUrl,
            fetch: ai.fetch,
          }),
          signal: abort.signal,
          onEvent,
        });
      } finally {
        controller.current = undefined;
        setLive(undefined);
      }
    },
    [ai.apiKey, ai.baseUrl, ai.fetch, settings.model, settings.provider],
  );

  return { live, run, stop: () => controller.current?.abort() };
}

/** The assistant's message while it is being written. */
export function LiveView({ live, idle }: { live: Live; idle: string }) {
  return (
    <div className="msg assistant live" aria-live="polite">
      {live.steps.length > 0 && (
        <ul className="msg-steps">
          {live.steps.map((s, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: steps only grow
            <li key={i} className={s.done ? (s.ok ? "done" : "fix") : "running"}>
              {s.label}
            </li>
          ))}
        </ul>
      )}
      {live.text}
      <div className="live-status">
        <Busy label={idle} />
      </div>
    </div>
  );
}

/** A provider error, said plainly. */
export function errorText(err: unknown): string {
  if (err instanceof Error && err.name === "AbortError") return "Stopped.";
  const e = err as { statusCode?: number; message?: string; responseBody?: string };
  if (e.statusCode === 401 || e.statusCode === 403)
    return "The model provider refused the key. Check it under Key & endpoint.";
  if (e.statusCode === 402) return "The model provider says the account is out of credit.";
  if (e.statusCode === 429)
    return "The model provider is rate limiting. Wait a moment and try again.";
  return String(e.message ?? err)
    .replace(/^Error: /, "")
    .slice(0, 400);
}
