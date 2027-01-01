import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  type ChatMessage,
  type ChatPart,
  type ChatSummary,
  type ChatTurn,
  type Conversation,
} from "./api";
import { useWorkspaceBackend } from "./workspaceBackend";

/**
 * The conversation with the assistant for one stack, kept by the local server so it survives reloads, other
 * browsers and clearing site data. The canvas chat and the workbench write to the same one.
 */

/** The server's limits (see packages/server/src/chats.ts). */
const MAX_MESSAGES = 500;
const MAX_TURNS = 100;

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

/** A message with a line of text and, optionally, a list under it. */
export function message(
  role: "user" | "assistant",
  text: string,
  options: {
    list?: string[];
    steps?: string[];
    /** A picture the person added, shown above the text. */
    image?: { name: string; dataUrl: string };
    /** An imported design's report, shown as a section under the text. */
    design?: Record<string, unknown>;
    error?: boolean;
    focus?: string;
    /** Marks a page plan waiting to be confirmed; holds what the person first asked for. */
    plan?: string;
    usage?: { calls: number; input?: number; output?: number; finishReason?: string };
  } = {},
): ChatMessage {
  const parts: ChatPart[] = [];
  if (options.image) parts.push({ type: "data-image", data: options.image });
  if (options.steps?.length) parts.push({ type: "data-steps", data: { items: options.steps } });
  parts.push({ type: "text", text });
  if (options.list?.length) parts.push({ type: "data-list", data: { items: options.list } });
  if (options.design) parts.push({ type: "data-import", data: { design: options.design } });
  return {
    id: crypto.randomUUID(),
    role,
    parts,
    metadata: {
      at: new Date().toISOString(),
      ...(options.error ? { error: true } : {}),
      ...(options.focus ? { focus: options.focus } : {}),
      ...(options.plan ? { plan: options.plan } : {}),
      ...(options.usage ? { usage: options.usage } : {}),
    },
  };
}

/** What a message shows: its text and its list. */
export function view(m: ChatMessage): {
  text: string;
  list: string[];
  steps: string[];
  design?: Record<string, unknown>;
  image?: { name: string; dataUrl: string };
} {
  const design = m.parts.find((p) => p.type === "data-import");
  const image = m.parts.find((p) => p.type === "data-image");
  return {
    ...(image && image.type === "data-image" ? { image: image.data } : {}),
    ...(design && design.type === "data-import" ? { design: design.data.design } : {}),
    text: m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n"),
    list: m.parts.flatMap((p) => (p.type === "data-list" ? p.data.items : [])),
    steps: m.parts.flatMap((p) => (p.type === "data-steps" ? p.data.items : [])),
  };
}

const titleFrom = (messages: ChatMessage[]) => {
  const first = messages.find((m) => m.role === "user");
  const text = first ? view(first).text.replace(/\s+/g, " ").trim() : "";
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
};

/** Before conversations were kept by the server, the canvas chat lived in this browser's storage. */
const legacyKey = (stackId: string) => `ezzo-low.chat.${stackId}`;
function legacyChat(stackId: string): { messages: ChatMessage[]; turns: ChatTurn[] } | undefined {
  try {
    const raw = JSON.parse(localStorage.getItem(legacyKey(stackId)) ?? "null") as {
      messages?: { role?: string; text?: unknown; list?: unknown }[];
      history?: { request?: unknown; summary?: unknown }[];
    } | null;
    if (!raw || !Array.isArray(raw.messages) || raw.messages.length === 0) return undefined;
    const strings = (v: unknown) =>
      Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    const messages = raw.messages
      .filter((m) => typeof m.text === "string" && m.text !== "")
      .map((m) =>
        message(m.role === "user" ? "user" : "assistant", m.text as string, {
          list: strings(m.list),
          error: m.role === "error",
        }),
      );
    const turns = (Array.isArray(raw.history) ? raw.history : [])
      .filter((t) => typeof t.request === "string")
      .map((t) => ({ request: t.request as string, summary: strings(t.summary) }));
    return messages.length ? { messages, turns } : undefined;
  } catch {
    return undefined;
  }
}

type Current = {
  chatId: string;
  messages: ChatMessage[];
  turns: ChatTurn[];
  session?: Record<string, unknown>;
};

const withSession = (chat: Conversation): Current => ({
  chatId: chat.id,
  messages: chat.messages,
  turns: chat.turns,
  ...(chat.session ? { session: chat.session } : {}),
});

export function useConversation(stackId: string) {
  const { api } = useWorkspaceBackend();
  const [current, setCurrent] = useState<Current>({ chatId: newId(), messages: [], turns: [] });
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string>();

  // The server's revision of the open conversation, and whether this window has changes it has not saved.
  const revision = useRef(0);
  const dirty = useRef(false);
  const latest = useRef(current);
  latest.current = current;
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
  // Set after a stack switch or an open, so a save that was in flight for the old one is not taken as ours.
  const generation = useRef(0);
  // The browser-kept chat being brought over: its key is removed once that conversation is saved, not before.
  const migrating = useRef<{ key: string; chatId: string }>(undefined);

  const refreshList = useCallback(
    () =>
      api
        .listChats(stackId)
        .then(setChats)
        .catch(() => {}),
    [api, stackId],
  );

  const show = useCallback((chat: Current, rev: number) => {
    generation.current++;
    revision.current = rev;
    dirty.current = false;
    // Saves read `latest`; it must point at the new conversation now, not after the next render.
    latest.current = chat;
    setCurrent(chat);
  }, []);

  /**
   * Saves are queued one after another, each with the revision the last one returned. Resolves to whether
   * everything this window holds is on the server, so leaving a conversation can wait for it and stop if not.
   */
  const save = useCallback((): Promise<boolean> => {
    saving.current = saving.current.then(async () => {
      const chat = latest.current;
      if (!dirty.current || chat.messages.length === 0) return true;
      const gen = generation.current;
      dirty.current = false;
      try {
        const saved = await api.saveChat(stackId, chat.chatId, {
          title: titleFrom(chat.messages),
          messages: chat.messages,
          turns: chat.turns,
          ...(chat.session ? { session: chat.session } : {}),
          revision: revision.current,
        });
        if (migrating.current?.chatId === chat.chatId) {
          try {
            localStorage.removeItem(migrating.current.key);
          } catch {}
          migrating.current = undefined;
        }
        if (gen !== generation.current) return true;
        revision.current = saved.revision;
        setProblem(undefined);
        void refreshList();
        return true;
      } catch (error) {
        if (gen !== generation.current) return false;
        if (error instanceof ApiError && error.status === 409) {
          // Another window saved first: show what the server has rather than overwrite it.
          const fresh = await api.readChat(stackId, chat.chatId).catch(() => undefined);
          if (fresh) show(withSession(fresh), fresh.revision);
          setProblem("This conversation changed in another window, so it was reloaded.");
          return true;
        }
        dirty.current = true; // try again with the next change
        setProblem(
          `Not saved: ${error instanceof Error ? error.message : "the server did not answer"}`,
        );
        return false;
      }
    });
    return saving.current;
  }, [api, stackId, refreshList, show]);

  // Open the newest conversation, or bring over the one this browser kept before, or start an empty one.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setProblem(undefined);
    (async () => {
      try {
        const list = await api.listChats(stackId);
        if (cancelled) return;
        setChats(list);
        if (list[0]) {
          const chat = await api.readChat(stackId, list[0].id);
          if (cancelled) return;
          show(withSession(chat), chat.revision);
        } else {
          const legacy = legacyChat(stackId);
          const chatId = newId();
          show({ chatId, messages: legacy?.messages ?? [], turns: legacy?.turns ?? [] }, 0);
          if (legacy) {
            migrating.current = { key: legacyKey(stackId), chatId };
            dirty.current = true;
            void save();
          }
        }
      } catch (error) {
        if (!cancelled)
          setProblem(
            `Could not load the conversation: ${error instanceof Error ? error.message : "no answer"}`,
          );
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, stackId, show, save]);

  // Save shortly after the conversation changes, and once more when leaving.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change of `current` restarts the wait on purpose
  useEffect(() => {
    if (!dirty.current) return;
    const timer = window.setTimeout(() => void save(), 300);
    return () => window.clearTimeout(timer);
  }, [current, save]);
  useEffect(() => {
    const flush = () => void save();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [save]);

  // Kept within what the server accepts, oldest first out, so a long conversation never stops saving.
  const change = useCallback((fn: (c: Current) => Current) => {
    dirty.current = true;
    setCurrent((c) => {
      const next = fn(c);
      return {
        ...next,
        messages: next.messages.slice(-MAX_MESSAGES),
        turns: next.turns.slice(-MAX_TURNS),
      };
    });
  }, []);

  const failed = (what: string, error: unknown) =>
    setProblem(`${what}: ${error instanceof Error ? error.message : "the server did not answer"}`);

  return {
    chatId: current.chatId,
    messages: current.messages,
    turns: current.turns,
    session: current.session,
    chats,
    loading,
    problem,
    /**
     * Where the answer to a request goes: the conversation open when it was sent. If another one is open by the
     * time the answer arrives, it is not added to the wrong one.
     */
    writer: () => {
      const chatId = latest.current.chatId;
      const here = () => {
        if (latest.current.chatId === chatId) return true;
        setProblem("An answer arrived after you switched conversations, so it was not added.");
        return false;
      };
      return {
        append: (...added: ChatMessage[]) => {
          if (here()) change((c) => ({ ...c, messages: [...c.messages, ...added] }));
        },
        addTurn: (turn: ChatTurn) => {
          if (here()) change((c) => ({ ...c, turns: [...c.turns, turn] }));
        },
        /** Keeps the design session of an imported diagram with this conversation. */
        setSession: (session: Record<string, unknown> | undefined) => {
          if (!here()) return;
          change((c) => {
            const { session: _old, ...rest } = c;
            return session ? { ...rest, session } : rest;
          });
        },
      };
    },
    /** A fresh conversation; the current one stays in the list. Not if this one could not be saved. */
    startNew: async () => {
      if (!(await save())) return;
      show({ chatId: newId(), messages: [], turns: [] }, 0);
    },
    open: async (chatId: string) => {
      if (!(await save())) return;
      try {
        const chat = await api.readChat(stackId, chatId);
        show(withSession(chat), chat.revision);
      } catch (error) {
        failed("Could not open that conversation", error);
      }
    },
    /** Deletes the open conversation and opens the next newest, if any. */
    remove: async () => {
      const gone = latest.current.chatId;
      await saving.current;
      try {
        await api.deleteChat(stackId, gone);
      } catch (error) {
        return failed("Not deleted", error);
      }
      const list = (await api.listChats(stackId).catch(() => [])).filter((c) => c.id !== gone);
      setChats(list);
      const next = list[0] && (await api.readChat(stackId, list[0].id).catch(() => undefined));
      if (next) show(withSession(next), next.revision);
      else show({ chatId: newId(), messages: [], turns: [] }, 0);
    },
  };
}

export type ConversationHandle = ReturnType<typeof useConversation>;
