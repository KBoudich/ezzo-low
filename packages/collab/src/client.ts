import * as Y from "yjs";
import {
  decodeFrame,
  encodeJsonFrame,
  encodeSyncFrame,
  FRAME_AWARENESS,
  type GovernanceEvent,
  type PeerPresence,
  type RoomControlEvent,
  SYNC_STEP_1,
  SYNC_STEP_2,
  SYNC_UPDATE,
} from "./protocol";

export type ConnectionStatus = "connecting" | "connected" | "disconnected";

export interface ConnectOptions {
  /** Existing Y.Doc to bind; a fresh Y.Doc is created if omitted. */
  doc?: Y.Doc;
  /** Optional Ed25519 Room JWT issued by the Control Plane. */
  token?: string;
  /** Optional callback to mint a fresh Room JWT before reconnecting (prevents expired-JWT loops). */
  refreshToken?: () => Promise<string | undefined>;
  /** Initial local awareness presence (userId, name, color, cursor, selection). */
  presence?: Omit<PeerPresence, "clientId" | "ts">;
  /** Base reconnect delay in milliseconds (default: 100). */
  reconnectDelayMs?: number;
  /** Maximum reconnect delay in milliseconds (default: 30000). */
  maxReconnectDelayMs?: number;
  /** Maximum consecutive reconnect attempts before staying disconnected (default: 10). */
  maxReconnectAttempts?: number;
}

export interface ProjectConnection {
  /** Shared Yjs document for the project. */
  readonly doc: Y.Doc;
  /** Current WebSocket connection status. */
  readonly status: ConnectionStatus;
  /** Resolves once the initial state-vector handshake completes with the Durable Object. */
  readonly synced: Promise<void>;
  /** Subscribe to connection status changes. Returns an unsubscribe function. */
  onStatusChange(listener: (status: ConnectionStatus) => void): () => void;
  /** Returns currently known remote peers' presence state. */
  getPeers(): PeerPresence[];
  /** Update local ephemeral presence (cursor, selection, activeFile, viewport) and broadcast it. */
  setPresence(patch: Partial<Omit<PeerPresence, "clientId" | "ts">>): void;
  /** Subscribe to remote peer presence changes. */
  onPeersChange(listener: (peers: PeerPresence[]) => void): () => void;
  /** Subscribe to server-authoritative `0x02` Governance Events (comments, challenges, votes). */
  onGovernanceEvent(listener: (event: GovernanceEvent) => void): () => void;
  /** Subscribe to `0x03` Room Control Events (role changes, eviction). */
  onControlEvent(listener: (event: RoomControlEvent) => void): () => void;
  /** Force an immediate reconnect. */
  reconnect(): void;
  /** Cleanly close the connection and stop automatic reconnection. */
  disconnect(): void;
  /** Alias for `disconnect()`. */
  close(): void;
}

const REMOTE_ORIGIN = Symbol("ezzo-collab-remote");

function toWebSocketUrl(baseUrl: string, projectId: string, token?: string): string {
  const parsed = new URL(baseUrl);
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  if (parsed.protocol === "https:") parsed.protocol = "wss:";
  const basePath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${basePath}/projects/${encodeURIComponent(projectId)}`;
  if (token) parsed.searchParams.set("token", token);
  return parsed.toString();
}

/**
 * Connects a browser (or standard WebSocket) client to a `ProjectRoom` Durable Object.
 * Uses multiplexed `0x00` Yjs state-vector sync, `0x01` awareness presence, `0x02` governance
 * events, and `0x03` room control frames over standard Web APIs.
 */
export function connectProject(
  url: string,
  projectId: string,
  options: ConnectOptions = {},
): ProjectConnection {
  const doc = options.doc ?? new Y.Doc();
  const baseDelay = options.reconnectDelayMs ?? 100;
  const maxDelay = options.maxReconnectDelayMs ?? 30_000;
  const maxAttempts = options.maxReconnectAttempts ?? 10;

  let currentToken = options.token;
  let currentStatus: ConnectionStatus = "connecting";
  let ws: WebSocket | null = null;
  let closedByUser = false;
  let evicted = false;
  let reconnectAttempts = 0;
  let openSeq = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  let localPresence: PeerPresence = {
    clientId: doc.clientID,
    ...options.presence,
    ts: Date.now(),
  };
  const peers = new Map<number, PeerPresence>();

  const statusListeners = new Set<(status: ConnectionStatus) => void>();
  const peerListeners = new Set<(peers: PeerPresence[]) => void>();
  const governanceListeners = new Set<(event: GovernanceEvent) => void>();
  const controlListeners = new Set<(event: RoomControlEvent) => void>();

  let resolveSynced!: () => void;
  const synced = new Promise<void>((resolve) => {
    resolveSynced = resolve;
  });

  const emitPeers = (): void => {
    const snapshot = Array.from(peers.values());
    for (const listener of peerListeners) listener(snapshot);
  };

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

  const sendPresence = (): void => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(encodeJsonFrame(FRAME_AWARENESS, { kind: "update", state: localPresence }));
  };

  const onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === REMOTE_ORIGIN) return;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(encodeSyncFrame(SYNC_UPDATE, update));
    }
  };

  doc.on("update", onDocUpdate);

  const scheduleReconnect = (): void => {
    if (closedByUser || evicted || reconnectTimer !== null) return;
    if (reconnectAttempts >= maxAttempts) {
      setStatus("disconnected");
      return;
    }
    const delay = Math.min(maxDelay, baseDelay * 2 ** reconnectAttempts);
    reconnectAttempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!closedByUser && !evicted) {
        void openSocket(true);
      }
    }, delay);
  };

  const handleBinaryMessage = (bytes: Uint8Array): void => {
    const frame = decodeFrame(bytes);

    if (frame.type === "sync") {
      if (frame.syncType === SYNC_STEP_1) {
        const diff = Y.encodeStateAsUpdate(doc, frame.payload);
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(encodeSyncFrame(SYNC_STEP_2, diff));
        }
        return;
      }
      if (frame.syncType === SYNC_STEP_2) {
        if (frame.payload.byteLength > 0) {
          Y.applyUpdate(doc, frame.payload, REMOTE_ORIGIN);
        }
        resolveSynced();
        return;
      }
      if (frame.syncType === SYNC_UPDATE) {
        if (frame.payload.byteLength > 0) {
          Y.applyUpdate(doc, frame.payload, REMOTE_ORIGIN);
        }
        return;
      }
      return;
    }

    if (frame.type === "awareness") {
      if (frame.message.kind === "update") {
        if (frame.message.state.clientId !== doc.clientID) {
          peers.set(frame.message.state.clientId, frame.message.state);
          emitPeers();
        }
      } else if (frame.message.kind === "remove") {
        if (peers.delete(frame.message.clientId)) {
          emitPeers();
        }
      }
      return;
    }

    if (frame.type === "governance") {
      for (const listener of governanceListeners) listener(frame.event);
      return;
    }

    if (frame.type === "control") {
      if (frame.event.type === "evicted") {
        evicted = true;
      }
      for (const listener of controlListeners) listener(frame.event);
    }
  };

  const openSocket = async (shouldRefresh = false): Promise<void> => {
    clearReconnectTimer();
    const seq = ++openSeq;
    setStatus("connecting");

    if (shouldRefresh && options.refreshToken) {
      try {
        const nextToken = await options.refreshToken();
        if (seq !== openSeq || closedByUser || evicted) return;
        currentToken = nextToken;
      } catch (err) {
        if (seq !== openSeq || closedByUser || evicted) return;
        const status = (err as { status?: number } | null)?.status;
        if (status === 401 || status === 403) {
          evicted = true;
          setStatus("disconnected");
          return;
        }
        setStatus("disconnected");
        scheduleReconnect();
        return;
      }
    }

    if (seq !== openSeq || closedByUser || evicted) return;

    const wsUrl = toWebSocketUrl(url, projectId, currentToken);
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
      // Request only what we are missing from the room
      socket.send(encodeSyncFrame(SYNC_STEP_1, Y.encodeStateVector(doc)));
      sendPresence();
    });

    socket.addEventListener("message", (event: MessageEvent) => {
      if (ws !== socket || closedByUser) return;
      const data = event.data;
      if (data instanceof ArrayBuffer) {
        handleBinaryMessage(new Uint8Array(data));
      } else if (ArrayBuffer.isView(data)) {
        handleBinaryMessage(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      }
    });

    socket.addEventListener("close", (event: CloseEvent) => {
      if (ws !== socket) return;
      ws = null;
      if (event.code === 4003) evicted = true;
      setStatus("disconnected");
      if (!closedByUser && !evicted) {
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
    openSeq += 1;
    clearReconnectTimer();
    doc.off("update", onDocUpdate);
    const active = ws;
    ws = null;
    if (active) {
      try {
        if (active.readyState === WebSocket.OPEN) {
          active.send(encodeJsonFrame(FRAME_AWARENESS, { kind: "remove", clientId: doc.clientID }));
        }
        active.close(1000, "Client disconnected");
      } catch {
        // Ignore close errors
      }
    }
    peers.clear();
    setStatus("disconnected");
  };

  const reconnect = (): void => {
    closedByUser = false;
    evicted = false;
    reconnectAttempts = 0;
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
    void openSocket(Boolean(options.refreshToken));
  };

  void openSocket(false);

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
    getPeers(): PeerPresence[] {
      return Array.from(peers.values());
    },
    setPresence(patch: Partial<Omit<PeerPresence, "clientId" | "ts">>): void {
      localPresence = {
        ...localPresence,
        ...patch,
        clientId: doc.clientID,
        ts: Date.now(),
      };
      sendPresence();
    },
    onPeersChange(listener: (nextPeers: PeerPresence[]) => void): () => void {
      peerListeners.add(listener);
      return () => {
        peerListeners.delete(listener);
      };
    },
    onGovernanceEvent(listener: (event: GovernanceEvent) => void): () => void {
      governanceListeners.add(listener);
      return () => {
        governanceListeners.delete(listener);
      };
    },
    onControlEvent(listener: (event: RoomControlEvent) => void): () => void {
      controlListeners.add(listener);
      return () => {
        controlListeners.delete(listener);
      };
    },
    reconnect,
    disconnect,
    close: disconnect,
  };
}
