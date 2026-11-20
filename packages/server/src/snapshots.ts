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

export const SnapshotBody = z.object({
  /** What was about to be applied, such as the request that led to it. */
  label: z.string().transform((label) => label.slice(0, 200)),
  /** The assistant message whose proposal was accepted. */
  messageId: z.string().max(64).optional(),
  graph: Graph,
  code: z.string().max(2 * 1024 * 1024),
  userFiles: z.record(z.string().max(512 * 1024)),
});
export type SnapshotBody = z.infer<typeof SnapshotBody>;
export type SnapshotSummary = { id: string; label: string; messageId?: string; at: string };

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
      };
    },

    /** Newest first. Unreadable files are skipped. */
    async list(stackId: string): Promise<SnapshotSummary[]> {
      const out: SnapshotSummary[] = [];
      for (const id of (await ids(stackId)).reverse()) {
        try {
          const raw = JSON.parse(await readFile(fileOf(stackId, id), "utf8")) as {
            label?: unknown;
            messageId?: unknown;
            at?: unknown;
          };
          out.push({
            id,
            label: String(raw.label ?? ""),
            at: String(raw.at ?? ""),
            ...(typeof raw.messageId === "string" ? { messageId: raw.messageId } : {}),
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
