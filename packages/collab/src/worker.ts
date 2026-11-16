import * as Y from "yjs";

export interface CollabEnv {
  PROJECT_ROOMS: DurableObjectNamespace;
}

const DOC_STORAGE_KEY = "yjs:doc";

/**
 * Durable Object holding the shared Yjs document for a single project id.
 * Uses the WebSocket Hibernation API (`ctx.acceptWebSocket`) so idle rooms can be
 * evicted from memory and restored from Durable Object storage when traffic resumes.
 */
export class ProjectRoom {
  protected readonly ctx: DurableObjectState;
  protected readonly env: CollabEnv;
  private readonly doc: Y.Doc;

  constructor(ctx: DurableObjectState, env: CollabEnv) {
    this.ctx = ctx;
    this.env = env;
    this.doc = new Y.Doc();
    this.ctx.blockConcurrencyWhile(async () => {
      const stored = await this.ctx.storage.get<Uint8Array | ArrayBuffer>(DOC_STORAGE_KEY);
      if (!stored) return;
      const bytes = stored instanceof Uint8Array ? stored : new Uint8Array(stored);
      if (bytes.byteLength > 0) {
        Y.applyUpdate(this.doc, bytes);
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname.endsWith("/stats")) {
      const stored = await this.ctx.storage.get<Uint8Array | ArrayBuffer>(DOC_STORAGE_KEY);
      const storedBytes = stored ? stored.byteLength : 0;
      const encoded = Y.encodeStateAsUpdate(this.doc);
      return Response.json({
        encodedBytes: encoded.byteLength,
        storedBytes,
        connections: this.ctx.getWebSockets().length,
      });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected Upgrade: websocket", { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server);
    server.send(new Uint8Array(Y.encodeStateAsUpdate(this.doc)));

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string") return;
    const update = new Uint8Array(message);
    if (update.byteLength === 0) return;

    Y.applyUpdate(this.doc, update);
    await this.ctx.storage.put(DOC_STORAGE_KEY, Y.encodeStateAsUpdate(this.doc));

    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== ws) {
        try {
          peer.send(update);
        } catch {
          // Ignore sockets that have already closed
        }
      }
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean,
  ): Promise<void> {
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
  const match = /^\/projects\/([^/]+)(?:\/stats)?$/.exec(pathname);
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
