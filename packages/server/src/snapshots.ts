import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Graph } from "@ezzo-low/graph";
import { z } from "zod";
import { StackError } from "./stacks";

/**
 * The stack as it was just before an assistant change was accepted, so the change can be undone and the
 * person can go back to any earlier point of the conversation. Kept at
 * `<home>/stacks/<stackId>/snapshots/<id>.json`, newest 50.
 */

const SNAPSHOT_ID = /^\d{13}-[a-f0-9]{8}$/;
const KEEP = 50;

const Label = z.string().transform((label) => label.slice(0, 200));
/** The assistant message whose proposal was accepted. */
const MessageId = z.string().max(64).optional();

/** The whole stack: canvas, code and every file the person owns. What "Undo" in the assistant panel goes back to. */
const StackSnapshotBody = z.object({
  /** What was about to be applied, such as the request that led to it. */
  label: Label,
  messageId: MessageId,
  graph: Graph,
  code: z.string().max(2 * 1024 * 1024),
  userFiles: z.record(z.string().max(512 * 1024)),
});

/**
 * One site's files and nothing else, so going back on a page never touches the infrastructure, and the other way
 * round. `site` is the site's folder (`packages/web/`); every file must be inside it.
 */
const SiteSnapshotBody = z
  .object({
    label: Label,
    messageId: MessageId,
    site: z
      .string()
      .max(200)
      .regex(/^[\w.-]+(\/[\w.-]+)*\/$/)
      .refine((site) => !site.split("/").some((part) => part === "." || part === ".."), {
        message: "site must be a plain folder",
      }),
    userFiles: z.record(z.string().max(512 * 1024)),
  })
  .refine(
    (body) =>
      Object.keys(body.userFiles).every(
        (path) =>
          path.startsWith(body.site) &&
          !path.includes("\\") &&
          // `packages/web/../../x` starts with the folder and leaves it.
          !path.split("/").some((part) => part === "" || part === "." || part === ".."),
      ),
    { message: "every file must be inside the site's folder" },
  );

/** A site snapshot is tried first: it is the only one with a `site`. */
export const SnapshotBody = z.union([SiteSnapshotBody, StackSnapshotBody]);
export type SnapshotBody = z.infer<typeof SnapshotBody>;
export type SnapshotSummary = {
  id: string;
  label: string;
  messageId?: string;
  at: string;
  /** Set for a snapshot of one site's files only. */
  site?: string;
};

export function createSnapshotStore(homeDir: string) {
  const dirOf = (stackId: string) => join(homeDir, "stacks", stackId, "snapshots");
  const fileOf = (stackId: string, id: string) => {
    if (!SNAPSHOT_ID.test(id)) throw new StackError("Invalid snapshot id");
    return join(dirOf(stackId), `${id}.json`);
  };
  const ids = async (stackId: string) =>
    (await readdir(dirOf(stackId)).catch(() => [] as string[]))
      .map((name) => name.replace(/\.json$/, ""))
      .filter((id) => SNAPSHOT_ID.test(id))
      .sort();

  return {
    async save(stackId: string, body: SnapshotBody): Promise<SnapshotSummary> {
      const id = `${Date.now()}-${randomBytes(4).toString("hex")}`;
      const at = new Date().toISOString();
      await mkdir(dirOf(stackId), { recursive: true });
      const path = fileOf(stackId, id);
      const tmp = `${path}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ ...body, id, at })}\n`);
      await rename(tmp, path);
      // Keep the newest few; older points can no longer be gone back to.
      const all = await ids(stackId);
      for (const old of all.slice(0, Math.max(0, all.length - KEEP)))
        await rm(fileOf(stackId, old), { force: true });
      return {
        id,
        label: body.label,
        at,
        ...(body.messageId ? { messageId: body.messageId } : {}),
        ...("site" in body ? { site: body.site } : {}),
      };
    },

    /**
     * Newest first. Unreadable files are skipped. With `site`, only that site's snapshots; without it, only the
     * stack's, so each kind of "go back" sees its own history.
     */
    async list(stackId: string, site?: string): Promise<SnapshotSummary[]> {
      const out: SnapshotSummary[] = [];
      for (const id of (await ids(stackId)).reverse()) {
        try {
          const raw = JSON.parse(await readFile(fileOf(stackId, id), "utf8")) as {
            label?: unknown;
            messageId?: unknown;
            at?: unknown;
            site?: unknown;
          };
          if ((typeof raw.site === "string" ? raw.site : undefined) !== site) continue;
          out.push({
            id,
            label: String(raw.label ?? ""),
            at: String(raw.at ?? ""),
            ...(typeof raw.messageId === "string" ? { messageId: raw.messageId } : {}),
            ...(site ? { site } : {}),
          });
        } catch {}
      }
      return out;
    },

    async read(stackId: string, id: string): Promise<SnapshotBody & SnapshotSummary> {
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(fileOf(stackId, id), "utf8"));
      } catch (error) {
        if (error instanceof StackError) throw error;
        throw new StackError("Snapshot not found", 404);
      }
      const parsed = SnapshotBody.safeParse(raw);
      if (!parsed.success) throw new StackError("This snapshot can no longer be read", 409);
      const { at } = raw as { at: string };
      return { ...parsed.data, id, at };
    },
  };
}
