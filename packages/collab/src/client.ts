import * as Y from "yjs";

export type ConnectionStatus = "connecting" | "connected" | "disconnected";

export interface ConnectOptions {
  /** Existing Y.Doc to bind; a fresh Y.Doc is created if omitted. */
  doc?: Y.Doc;
  /** Base reconnect delay in milliseconds (default: 100). */
  reconnectDelayMs?: number;
  /** Maximum reconnect delay in milliseconds (default: 2000). */
  maxReconnectDelayMs?: number;
}

export interface ProjectConnection {
  /** Shared Yjs document for the project. */
  readonly doc: Y.Doc;
  /** Current WebSocket connection status. */
  readonly status: ConnectionStatus;
  /** Resolves once the initial room state has been received from the Durable Object. */
  readonly synced: Promise<void>;
  /** Subscribe to connection status changes. Returns an unsubscribe function. */
  onStatusChange(listener: (status: ConnectionStatus) => void): () => void;
  /** Force an immediate reconnect. */
  reconnect(): void;
  /** Cleanly close the connection and stop automatic reconnection. */
  disconnect(): void;
  /** Alias for `disconnect()`. */
  close(): void;
}

const REMOTE_ORIGIN = Symbol("ezzo-collab-remote");

function toWebSocketUrl(baseUrl: string, projectId: string): string {
  const parsed = new URL(baseUrl);
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  if (parsed.protocol === "https:") parsed.protocol = "wss:";
  const basePath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${basePath}/projects/${encodeURIComponent(projectId)}`;
  return parsed.toString();
}

/**
 * Connects a browser (or standard WebSocket) client to a `ProjectRoom` Durable Object.
 * Uses only standard Web APIs (`WebSocket`, `Uint8Array`, `URL`, timers) so it runs in any browser.
 */
export function connectProject(
  url: string,
  projectId: string,
  options: ConnectOptions = {},
): ProjectConnection {
  const doc = options.doc ?? new Y.Doc();
  const baseDelay = options.reconnectDelayMs ?? 100;
  const maxDelay = options.maxReconnectDelayMs ?? 2000;
  const wsUrl = toWebSocketUrl(url, projectId);

  let currentStatus: ConnectionStatus = "connecting";
  let ws: WebSocket | null = null;
  let closedByUser = false;
  let reconnectAttempts = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const statusListeners = new Set<(status: ConnectionStatus) => void>();

  let resolveSynced!: () => void;
  const synced = new Promise<void>((resolve) => {
    resolveSynced = resolve;
  });

  const setStatus = (next: ConnectionStatus): void => {
    if (currentStatus === next) return;
    currentStatus = next;
    for (const listener of statusListeners) {
      listener(next);
    }
  };

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === REMOTE_ORIGIN) return;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(new Uint8Array(update));
    }
  };

  doc.on("update", onDocUpdate);

  const scheduleReconnect = (): void => {
    if (closedByUser || reconnectTimer !== null) return;
    const delay = Math.min(maxDelay, baseDelay * 2 ** reconnectAttempts);
    reconnectAttempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!closedByUser) {
        openSocket();
      }
    }, delay);
  };

  const openSocket = (): void => {
    clearReconnectTimer();
    setStatus("connecting");

    const socket = new WebSocket(wsUrl);
    socket.binaryType = "arraybuffer";
    ws = socket;

    socket.addEventListener("open", () => {
      if (ws !== socket || closedByUser) {
        socket.close();
        return;
      }
      reconnectAttempts = 0;
      setStatus("connected");
      const fullState = Y.encodeStateAsUpdate(doc);
      if (fullState.byteLength > 2) {
        socket.send(new Uint8Array(fullState));
      }
    });

    socket.addEventListener("message", (event: MessageEvent) => {
      if (ws !== socket || closedByUser) return;
      const data = event.data;
      if (data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(data);
        if (bytes.byteLength > 0) {
          Y.applyUpdate(doc, bytes, REMOTE_ORIGIN);
        }
        resolveSynced();
      } else if (ArrayBuffer.isView(data)) {
        const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if (bytes.byteLength > 0) {
          Y.applyUpdate(doc, bytes, REMOTE_ORIGIN);
        }
        resolveSynced();
      }
    });

    socket.addEventListener("close", () => {
      if (ws !== socket) return;
      ws = null;
      setStatus("disconnected");
      if (!closedByUser) {
        scheduleReconnect();
      }
    });

    socket.addEventListener("error", () => {
      if (ws !== socket) return;
      try {
        socket.close();
      } catch {
        // Ignore close errors
      }
    });
  };

  const disconnect = (): void => {
    closedByUser = true;
    clearReconnectTimer();
    doc.off("update", onDocUpdate);
    const active = ws;
    ws = null;
    if (active) {
      try {
        active.close(1000, "Client disconnected");
      } catch {
        // Ignore close errors
      }
    }
    setStatus("disconnected");
  };

  const reconnect = (): void => {
    closedByUser = false;
    clearReconnectTimer();
    const active = ws;
    ws = null;
    if (active) {
      try {
        active.close(1000, "Reconnecting");
      } catch {
        // Ignore close errors
      }
    }
    setStatus("disconnected");
    openSocket();
  };

  openSocket();

  return {
    doc,
    get status() {
      return currentStatus;
    },
    synced,
    onStatusChange(listener: (status: ConnectionStatus) => void): () => void {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    reconnect,
    disconnect,
    close: disconnect,
  };
}
