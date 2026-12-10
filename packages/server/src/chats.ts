import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { StackError } from "./stacks";

/**
 * Conversations with the assistant, kept by the server next to the stack:
 * `<home>/stacks/<stackId>/chats/<chatId>.json`. Messages have the shape of the AI SDK's `UIMessage`
 * (`{ id, role, parts }`) so the agent loop can use them as they are.
 */

const CHAT_ID = /^[a-z0-9]{8,32}$/;
const MAX_MESSAGES = 500;
const MAX_TEXT = 64 * 1024;
const MAX_LIST = 200;
const MAX_TURNS = 100;

const Text = z.string().max(MAX_TEXT);
/** A JSON object whose shape belongs to the web app (an import report, a design session); only its size is checked here. */
const MAX_OPAQUE = 256 * 1024;
const MAX_IMAGE = 600 * 1024;
const Opaque = z
  .record(z.string(), z.unknown())
  .refine((v) => JSON.stringify(v).length <= MAX_OPAQUE, "Too large");
const Part = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: Text }),
  /** A list under the text, such as the changes a proposal makes. */
  z.object({
    type: z.literal("data-list"),
    data: z.object({ items: z.array(Text).max(MAX_LIST) }),
  }),
  /** What the assistant did to get there: "Read src/App.tsx", "Proposed 2 file(s)". */
  z.object({
    type: z.literal("data-steps"),
    data: z.object({ items: z.array(Text).max(MAX_LIST) }),
  }),
  /** A picture the person put in the conversation, kept (shrunk) so the history shows what was asked about. */
  z.object({
    type: z.literal("data-image"),
    data: z.object({
      name: z.string().max(200),
      dataUrl: z
        .string()
        .max(MAX_IMAGE)
        .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/),
    }),
  }),
  /** An imported diagram's design report, kept as data so it renders again after a reload. */
  z.object({
    type: z.literal("data-import"),
    data: z.object({ design: Opaque }),
  }),
]);

export const ChatMessage = z.object({
  id: z.string().min(1).max(64),
  role: z.enum(["user", "assistant"]),
  parts: z.array(Part).min(1).max(20),
  metadata: z
    .object({
      at: z.string().max(40).optional(),
      /** Set when the assistant could not do what was asked. */
      error: z.boolean().optional(),
      /** The site node a workbench message was about; absent for the canvas. */
      focus: z.string().max(64).optional(),
      /** Set on a page plan waiting for the person to confirm: what they first asked for (the plan is the text). */
      plan: z.string().max(4000).optional(),
      /** What the answer cost: model calls and tokens, so spending on the person's key is visible. */
      usage: z
        .object({
          calls: z.number().int().min(0).max(100),
          input: z.number().int().min(0).optional(),
          output: z.number().int().min(0).optional(),
        })
        .strict()
        .optional(),
    })
    .strict()
    .optional(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

/** What the model remembers between requests: accepted changes only. */
const Turn = z.object({ request: Text, summary: z.array(Text).max(MAX_LIST) });

export const ChatBody = z.object({
  title: z.string().max(120).default(""),
  messages: z.array(ChatMessage).max(MAX_MESSAGES),
  turns: z.array(Turn).max(MAX_TURNS).default([]),
  /** The design session of an imported diagram (what the designer was given and decided), so the discussion can go on. */
  session: Opaque.optional(),
  /** The revision this save is based on: 0 for a new conversation. A mismatch means another tab saved first. */
  revision: z.number().int().min(0),
});
export type ChatBody = z.infer<typeof ChatBody>;

const Stored = ChatBody.extend({
  version: z.literal(1),
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Conversation = z.infer<typeof Stored>;
export type ChatSummary = {
  id: string;
  title: string;
  updatedAt: string;
  messages: number;
};

/**
 * Credentials must never be kept in a conversation, even if someone pastes one. These are the shapes of the
 * keys this app handles (model providers, AWS, GitHub); anything matching is replaced before it is written.
 */
const SECRET =
  /\b(?:sk-(?:or-|ant-|proj-)?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g;
/** An AWS secret access key has no recognisable shape of its own, so it is caught by the name written before it. */
const AWS_SECRET =
  /((?:aws_?)?secret_?access_?key|SecretAccessKey)(["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{40}/gi;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
export const redact = (text: string) =>
  text
    .replace(PRIVATE_KEY, "[removed secret]")
    .replace(AWS_SECRET, "$1$2[removed secret]")
    .replace(SECRET, "[removed secret]");

const redactJson = (v: Record<string, unknown>): Record<string, unknown> =>
  JSON.parse(redact(JSON.stringify(v))) as Record<string, unknown>;

function redactBody(body: ChatBody): ChatBody {
  return {
    ...body,
    title: redact(body.title),
    messages: body.messages.map((m) => ({
      ...m,
      parts: m.parts.map((p) =>
        p.type === "text"
          ? { ...p, text: redact(p.text) }
          : p.type === "data-image"
            ? p
            : p.type === "data-import"
              ? { ...p, data: { design: redactJson(p.data.design) } }
              : { ...p, data: { items: p.data.items.map(redact) } },
      ),
    })),
    ...(body.session ? { session: redactJson(body.session) } : {}),
    turns: body.turns.map((t) => ({ request: redact(t.request), summary: t.summary.map(redact) })),
  };
}

export const newChatId = () => randomBytes(8).toString("hex");

export function createChatStore(homeDir: string) {
  const dirOf = (stackId: string) => join(homeDir, "stacks", stackId, "chats");
  const fileOf = (stackId: string, chatId: string) => {
    if (!CHAT_ID.test(chatId)) throw new StackError("Invalid conversation id");
    return join(dirOf(stackId), `${chatId}.json`);
  };

  /** A file that does not parse is treated as absent; `write` moves it aside before saving. */
  async function load(stackId: string, chatId: string): Promise<Conversation | undefined> {
    let raw: string;
    try {
      raw = await readFile(fileOf(stackId, chatId), "utf8");
    } catch {
      return undefined;
    }
    try {
      const parsed = Stored.safeParse(JSON.parse(raw));
      return parsed.success && parsed.data.id === chatId ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  // Saves for one conversation run one at a time, so the revision check and the write cannot interleave.
  const queues = new Map<string, Promise<unknown>>();
  function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (queues.get(key) ?? Promise.resolve()).then(work, work);
    const settled = next.catch(() => {});
    queues.set(key, settled);
    void settled.then(() => {
      if (queues.get(key) === settled) queues.delete(key);
    });
    return next;
  }

  return {
    async list(stackId: string): Promise<ChatSummary[]> {
      const names = await readdir(dirOf(stackId)).catch(() => [] as string[]);
      const chats: ChatSummary[] = [];
      for (const name of names) {
        const id = name.replace(/\.json$/, "");
        if (!name.endsWith(".json") || !CHAT_ID.test(id)) continue;
        const chat = await load(stackId, id);
        if (chat)
          chats.push({
            id,
            title: chat.title,
            updatedAt: chat.updatedAt,
            messages: chat.messages.length,
          });
      }
      return chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async read(stackId: string, chatId: string): Promise<Conversation> {
      const chat = await load(stackId, chatId);
      if (!chat) throw new StackError("Conversation not found", 404);
      return chat;
    },

    /** Saves the whole conversation. Refused with 409 when it was saved elsewhere since `revision`. */
    write(
      stackId: string,
      chatId: string,
      body: ChatBody,
    ): Promise<{ revision: number; updatedAt: string }> {
      const path = fileOf(stackId, chatId);
      return serial(path, async () => {
        const current = await load(stackId, chatId);
        if (!current) {
          // A file that is there but cannot be read is moved aside, never overwritten.
          await rename(path, `${path}.damaged-${Date.now()}`).catch(() => {});
        }
        if ((current?.revision ?? 0) !== body.revision)
          throw new StackError("This conversation changed in another window. Reload it.", 409);
        const now = new Date().toISOString();
        const stored: Conversation = {
          ...redactBody(body),
          version: 1,
          id: chatId,
          revision: body.revision + 1,
          createdAt: current?.createdAt ?? now,
          updatedAt: now,
        };
        await mkdir(dirOf(stackId), { recursive: true });
        // Write then rename, so a crash never leaves half a conversation.
        const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
        await writeFile(tmp, `${JSON.stringify(stored)}\n`);
        await rename(tmp, path);
        return { revision: stored.revision, updatedAt: now };
      });
    },

    /** Queued behind any save of the same conversation, so a save in flight cannot bring it back. */
    remove(stackId: string, chatId: string): Promise<void> {
      const path = fileOf(stackId, chatId);
      return serial(path, () => rm(path, { force: true }));
    },
  };
}

export type ChatStore = ReturnType<typeof createChatStore>;
