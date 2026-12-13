/// <reference path="./cloudflare.d.ts" />
import * as Y from "yjs";
import { importRoomPublicKey, type RoomRole, verifyRoomToken } from "./auth";
import {
  decodeFrame,
  encodeJsonFrame,
  encodeSyncFrame,
  FRAME_AWARENESS,
  FRAME_CONTROL,
  FRAME_GOVERNANCE,
  type GovernanceEvent,
  SYNC_STEP_1,
  SYNC_STEP_2,
  SYNC_UPDATE,
} from "./protocol";

export interface CollabEnv {
  PROJECT_ROOMS: DurableObjectNamespace;
  /** Optional base64url SPKI Ed25519 public key. When set, WSS connections require a valid Room JWT. */
  ROOM_JWT_PUBLIC_KEY?: string;
  /** Optional shared secret guarding `/broadcast`, `/evict`, and `/compact`. */
  INTERNAL_API_SECRET?: string;
  /** Optional R2 bucket receiving compacted room snapshots. */
  SNAPSHOTS?: R2BucketLike;
}

interface SocketAttachment {
  userId: string;
  name: string;
  role: RoomRole;
  tokenExp: number;
  clientId?: number;
}

const COMPACT_ALARM_DELAY_MS = 30_000;
const AUTO_COMPACT_WAL_THRESHOLD = 128;
const KV_CHUNK_SIZE = 96 * 1024; // Keep well under Cloudflare DO KV's 128 KiB per-value limit
const KV_SNAP_META_KEY = "snap:meta";
const KV_SNAP_CHUNK_PREFIX = "snap:chunk:";
const KV_WAL_PREFIX = "wal:";
const LEGACY_DOC_KEY = "yjs:doc";

function toUint8Array(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(0);
}

/**
 * Durable Object holding the shared Yjs document for a single project or proposal room.
 *
 * - Uses WebSocket Hibernation (`ctx.acceptWebSocket` + `serializeAttachment`).
 * - Persists incremental updates to an append-only WAL (SQLite when available, chunked KV fallback)
 *   and compacts to a snapshot via `alarm()`, avoiding the 128 KiB KV limit and per-keystroke rewrites.
 * - Enforces Ed25519 Room JWT auth + read-only `viewer` roles and blocks client-forged `0x02`
 *   governance frames.
 */
export class ProjectRoom {
  protected readonly ctx: DurableObjectState;
  protected readonly env: CollabEnv;
  private readonly doc: Y.Doc;
  private useSql = false;
  private readonly ready: Promise<void>;
  private cachedPublicKey: CryptoKey | null = null;
  private walCount = 0;
  private walBytes = 0;
  private snapshotBytes = 0;
  private walSeq = 0;
  private roomId = "unknown";

  constructor(ctx: DurableObjectState, env: CollabEnv) {
    this.ctx = ctx;
    this.env = env;
    this.doc = new Y.Doc();

    this.ready = this.ctx.blockConcurrencyWhile(async () => {
      await this.restoreFromStorage();
    });
  }

  private async restoreFromStorage(): Promise<void> {
    const sql = this.ctx.storage.sql;
    if (sql) {
      try {
        sql.exec(
          "CREATE TABLE IF NOT EXISTS yjs_snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), data BLOB NOT NULL)",
        );
        sql.exec(
          "CREATE TABLE IF NOT EXISTS yjs_wal (seq INTEGER PRIMARY KEY AUTOINCREMENT, update_blob BLOB NOT NULL, actor_id TEXT, ts INTEGER NOT NULL)",
        );
        this.useSql = true;

        const snapRows = sql
          .exec<{ data: ArrayBuffer | Uint8Array }>("SELECT data FROM yjs_snapshot WHERE id = 1")
          .toArray();
        if (snapRows[0]?.data) {
          const bytes = toUint8Array(snapRows[0].data);
          this.snapshotBytes = bytes.byteLength;
          if (bytes.byteLength > 0) Y.applyUpdate(this.doc, bytes);
        }

        const walRows = sql
          .exec<{ seq: number; update_blob: ArrayBuffer | Uint8Array }>(
            "SELECT seq, update_blob FROM yjs_wal ORDER BY seq ASC",
          )
          .toArray();
        for (const row of walRows) {
          const bytes = toUint8Array(row.update_blob);
          if (bytes.byteLength > 0) Y.applyUpdate(this.doc, bytes);
          this.walCount += 1;
          this.walBytes += bytes.byteLength;
          this.walSeq = row.seq;
        }
        return;
      } catch {
        // Non-SQLite DO class (e.g. legacy KV or Miniflare without useSQLite): fall back to chunked KV
        this.useSql = false;
      }
    }

    // KV fallback (with automatic migration from legacy single-key `yjs:doc` and 96 KiB chunking)
    const legacy = await this.ctx.storage.get<Uint8Array | ArrayBuffer>(LEGACY_DOC_KEY);
    if (legacy) {
      const bytes = toUint8Array(legacy);
      if (bytes.byteLength > 0) {
        Y.applyUpdate(this.doc, bytes);
        this.snapshotBytes = bytes.byteLength;
      }
    }

    const meta = await this.ctx.storage.get<{ chunks: number; totalBytes: number }>(
      KV_SNAP_META_KEY,
    );
    if (meta && meta.chunks > 0) {
      const combined = new Uint8Array(meta.totalBytes);
      let offset = 0;
      for (let i = 0; i < meta.chunks; i++) {
        const chunk = await this.ctx.storage.get<Uint8Array | ArrayBuffer>(
          `${KV_SNAP_CHUNK_PREFIX}${i}`,
        );
        if (!chunk) continue;
        const bytes = toUint8Array(chunk);
        combined.set(bytes, offset);
        offset += bytes.byteLength;
      }
      if (offset > 0) {
        Y.applyUpdate(this.doc, combined.subarray(0, offset));
        this.snapshotBytes = offset;
      }
    }

    const walEntries = await this.ctx.storage.list<Uint8Array | ArrayBuffer>({
      prefix: KV_WAL_PREFIX,
    });
    for (const [key, value] of walEntries.entries()) {
      const bytes = toUint8Array(value);
      if (bytes.byteLength > 0) Y.applyUpdate(this.doc, bytes);
      this.walCount += 1;
      this.walBytes += bytes.byteLength;
      const seq = Number(key.slice(KV_WAL_PREFIX.length));
      if (Number.isFinite(seq) && seq > this.walSeq) this.walSeq = seq;
    }
  }

  private async appendWal(update: Uint8Array, actorId: string): Promise<void> {
    if (this.useSql && this.ctx.storage.sql) {
      this.ctx.storage.sql.exec(
        "INSERT INTO yjs_wal (update_blob, actor_id, ts) VALUES (?, ?, ?)",
        update,
        actorId,
        Date.now(),
      );
      this.walCount += 1;
      this.walBytes += update.byteLength;
    } else {
      this.walSeq += 1;
      const key = `${KV_WAL_PREFIX}${String(this.walSeq).padStart(12, "0")}`;
      await this.ctx.storage.put(key, update);
      this.walCount += 1;
      this.walBytes += update.byteLength;
    }

    if (this.walCount >= AUTO_COMPACT_WAL_THRESHOLD) {
      await this.compact();
    } else if (this.ctx.storage.setAlarm) {
      const existingAlarm = this.ctx.storage.getAlarm ? await this.ctx.storage.getAlarm() : null;
      if (!existingAlarm) {
        await this.ctx.storage.setAlarm(Date.now() + COMPACT_ALARM_DELAY_MS);
      }
    }
  }

  async compact(): Promise<{ snapshotBytes: number; clearedWalEntries: number }> {
    const encoded = Y.encodeStateAsUpdate(this.doc);
    const cleared = this.walCount;

    if (this.useSql && this.ctx.storage.sql) {
      const sql = this.ctx.storage.sql;
      sql.exec(
        "INSERT INTO yjs_snapshot (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
        encoded,
      );
      sql.exec("DELETE FROM yjs_wal");
    } else {
      const prevMeta = await this.ctx.storage.get<{ chunks: number }>(KV_SNAP_META_KEY);
      const chunks = Math.max(1, Math.ceil(encoded.byteLength / KV_CHUNK_SIZE));
      const entries: Record<string, unknown> = {
        [KV_SNAP_META_KEY]: { chunks, totalBytes: encoded.byteLength },
      };
      for (let i = 0; i < chunks; i++) {
        entries[`${KV_SNAP_CHUNK_PREFIX}${i}`] = encoded.slice(
          i * KV_CHUNK_SIZE,
          (i + 1) * KV_CHUNK_SIZE,
        );
      }
      await this.ctx.storage.put(entries);

      const keysToDelete: string[] = [LEGACY_DOC_KEY];
      if (prevMeta && prevMeta.chunks > chunks) {
        for (let i = chunks; i < prevMeta.chunks; i++) {
          keysToDelete.push(`${KV_SNAP_CHUNK_PREFIX}${i}`);
        }
      }
      const walEntries = await this.ctx.storage.list({ prefix: KV_WAL_PREFIX });
      for (const key of walEntries.keys()) keysToDelete.push(key);
      if (keysToDelete.length > 0) {
        await this.ctx.storage.delete(keysToDelete);
      }
    }

    this.snapshotBytes = encoded.byteLength;
    this.walCount = 0;
    this.walBytes = 0;

    if (this.env.SNAPSHOTS) {
      await this.env.SNAPSHOTS.put(`rooms/${this.roomId}/latest.yjs`, encoded);
    }

    return { snapshotBytes: this.snapshotBytes, clearedWalEntries: cleared };
  }

  async alarm(): Promise<void> {
    await this.ready;
    if (this.walCount > 0) {
      await this.compact();
    }
  }

  private async getPublicKey(): Promise<CryptoKey | null> {
    if (!this.env.ROOM_JWT_PUBLIC_KEY) return null;
    if (!this.cachedPublicKey) {
      this.cachedPublicKey = await importRoomPublicKey(this.env.ROOM_JWT_PUBLIC_KEY);
    }
    return this.cachedPublicKey;
  }

  private checkInternalAuth(request: Request): boolean {
    if (!this.env.INTERNAL_API_SECRET) return true;
    return request.headers.get("x-ezzo-internal-secret") === this.env.INTERNAL_API_SECRET;
  }

  private getAttachment(ws: WebSocket): SocketAttachment {
    const raw = ws.deserializeAttachment?.() as Partial<SocketAttachment> | undefined;
    return {
      userId: typeof raw?.userId === "string" ? raw.userId : "anonymous",
      name: typeof raw?.name === "string" ? raw.name : "Anonymous",
      role: raw?.role === "viewer" ? "viewer" : "editor",
      tokenExp: typeof raw?.tokenExp === "number" ? raw.tokenExp : 0,
      ...(typeof raw?.clientId === "number" ? { clientId: raw.clientId } : {}),
    };
  }

  private broadcastFrame(frame: Uint8Array<ArrayBuffer>, exclude?: WebSocket): void {
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === exclude) continue;
      try {
        peer.send(frame);
      } catch {
        // Ignore sockets that have already closed
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    const url = new URL(request.url);
    const parsedId = parseProjectPath(url.pathname);
    if (parsedId) this.roomId = parsedId;

    if (request.method === "GET" && url.pathname.endsWith("/stats")) {
      const encoded = Y.encodeStateAsUpdate(this.doc);
      return Response.json({
        encodedBytes: encoded.byteLength,
        storedBytes: this.snapshotBytes + this.walBytes,
        snapshotBytes: this.snapshotBytes,
        walBytes: this.walBytes,
        walCount: this.walCount,
        storageMode: this.useSql ? "sqlite" : "kv-chunked",
        connections: this.ctx.getWebSockets().length,
      });
    }

    if (request.method === "POST" && url.pathname.endsWith("/broadcast")) {
      if (!this.checkInternalAuth(request)) {
        return new Response("Forbidden", { status: 403 });
      }
      const event = (await request.json()) as Partial<GovernanceEvent>;
      if (typeof event.type !== "string") {
        return new Response("Missing event.type", { status: 400 });
      }
      const frame = encodeJsonFrame(FRAME_GOVERNANCE, {
        type: event.type,
        payload: event.payload ?? {},
        ts: typeof event.ts === "number" ? event.ts : Date.now(),
      } satisfies GovernanceEvent);
      this.broadcastFrame(frame);
      return Response.json({ ok: true, delivered: this.ctx.getWebSockets().length });
    }

    if (request.method === "POST" && url.pathname.endsWith("/evict")) {
      if (!this.checkInternalAuth(request)) {
        return new Response("Forbidden", { status: 403 });
      }
      const body = (await request.json()) as { userId?: string; reason?: string };
      if (!body.userId) return new Response("Missing userId", { status: 400 });
      const reason = body.reason ?? "Access revoked";
      const controlFrame = encodeJsonFrame(FRAME_CONTROL, { type: "evicted", reason });
      let evicted = 0;
      for (const peer of this.ctx.getWebSockets()) {
        const meta = this.getAttachment(peer);
        if (meta.userId === body.userId) {
          evicted += 1;
          try {
            peer.send(controlFrame);
            peer.close(4003, reason);
          } catch {
            // Ignore closed sockets
          }
        }
      }
      return Response.json({ ok: true, evicted });
    }

    if (request.method === "POST" && url.pathname.endsWith("/compact")) {
      if (!this.checkInternalAuth(request)) {
        return new Response("Forbidden", { status: 403 });
      }
      const result = await this.compact();
      return Response.json({ ok: true, ...result });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected Upgrade: websocket", { status: 426 });
    }

    let attachment: SocketAttachment = {
      userId: "anonymous",
      name: "Anonymous",
      role: "editor",
      tokenExp: 0,
    };

    const publicKey = await this.getPublicKey();
    if (publicKey) {
      const authHeader = request.headers.get("Authorization");
      const token = authHeader?.startsWith("Bearer ")
        ? authHeader.slice("Bearer ".length).trim()
        : (url.searchParams.get("token") ?? "");
      if (!token) {
        return new Response("Missing room token", { status: 401 });
      }
      const verified = await verifyRoomToken(token, publicKey, this.roomId);
      if (!verified) {
        return new Response("Invalid or expired room token", { status: 401 });
      }
      attachment = {
        userId: verified.sub,
        name: verified.name,
        role: verified.role,
        tokenExp: verified.exp,
      };
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment?.(attachment);

    // Initiate Yjs state-vector handshake so only missing deltas are exchanged
    server.send(encodeSyncFrame(SYNC_STEP_1, Y.encodeStateVector(this.doc)));

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.ready;
    if (typeof message === "string") return;
    const raw = new Uint8Array(message);
    if (raw.byteLength === 0) return;

    const frame = decodeFrame(raw);
    const meta = this.getAttachment(ws);

    if (frame.type === "sync") {
      if (frame.syncType === SYNC_STEP_1) {
        const diff = Y.encodeStateAsUpdate(this.doc, frame.payload);
        ws.send(encodeSyncFrame(SYNC_STEP_2, diff));
        return;
      }

      if (frame.syncType === SYNC_STEP_2 || frame.syncType === SYNC_UPDATE) {
        // Enforce server-side read-only mode for `viewer` connections
        if (meta.role !== "editor") return;
        if (frame.payload.byteLength === 0) return;

        Y.applyUpdate(this.doc, frame.payload);
        await this.appendWal(frame.payload, meta.userId);
        this.broadcastFrame(encodeSyncFrame(SYNC_UPDATE, frame.payload), ws);
        return;
      }
      return;
    }

    if (frame.type === "awareness") {
      if (frame.message.kind === "update" && typeof frame.message.state?.clientId === "number") {
        if (meta.clientId !== frame.message.state.clientId) {
          ws.serializeAttachment?.({ ...meta, clientId: frame.message.state.clientId });
        }
      }
      this.broadcastFrame(raw, ws);
      return;
    }

    // Strictly drop client-sent governance (0x02) or control (0x03) frames to prevent forgery
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    const meta = this.getAttachment(ws);
    if (typeof meta.clientId === "number") {
      this.broadcastFrame(
        encodeJsonFrame(FRAME_AWARENESS, { kind: "remove", clientId: meta.clientId }),
        ws,
      );
    }
    try {
      ws.close(code, reason || "Closed");
    } catch {
      // Ignore if already closed
    }
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Ignore if already closed
    }
  }
}

function parseProjectPath(pathname: string): string | null {
  const match = /^\/projects\/([^/]+)(?:\/(?:stats|broadcast|evict|compact))?$/.exec(pathname);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export default {
  async fetch(request: Request, env: CollabEnv): Promise<Response> {
    const url = new URL(request.url);
    const projectId = parseProjectPath(url.pathname);
    if (!projectId) {
      return new Response("Not found", { status: 404 });
    }
    const id = env.PROJECT_ROOMS.idFromName(projectId);
    return env.PROJECT_ROOMS.get(id).fetch(request);
  },
};
