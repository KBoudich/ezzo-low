import {
  type ConnectionStatus,
  connectProject,
  type ProjectConnection,
} from "@ezzo-low/collab/client";
import { fileText, LOCAL_ORIGIN, loadGraph, readGraph } from "@ezzo-low/collab/doc";
import type { GovernanceEvent, PeerPresence } from "@ezzo-low/collab/protocol";
import type { Graph } from "@ezzo-low/graph";
import {
  type LiveGraphSyncBridge,
  LocalLoopbackBackend,
  type WorkspaceBackend,
  type WorkspaceSlotContext,
} from "@ezzo-low/web/workspaceBackend";
import { useEffect, useState } from "react";
import { ControlPlaneClient } from "./controlPlaneClient";
import { MultiplayerCursors, PresenceAvatars } from "./PresenceOverlay";
import { TeamSidebar } from "./TeamSidebar";
import type { GovernanceSubscription } from "./useTeamState";

export interface CloudWorkspaceOptions {
  /** Base URL of the Cloudflare Workers `ProjectRoom` edge endpoint. */
  roomBaseUrl: string;
  /** Base URL of the Cloudflare Workers Control Plane API (`ee/control-plane`). */
  controlPlaneBaseUrl?: string;
  /** Optional auth header supplier for Control Plane HTTPS requests. */
  getControlPlaneHeaders?: () => Promise<Record<string, string>> | Record<string, string>;
  /** Function that fetches a short-lived Ed25519 Room JWT from `ee/control-plane` (`POST /rpc/rooms/token`). */
  fetchRoomToken: (stackId: string, branch?: string) => Promise<{ token: string; roomId: string }>;
  /** Local user's display presence metadata. */
  localUser: { userId: string; name: string; color?: string };
  /** Optional callback when server-authoritative `0x02` governance events arrive. */
  onGovernanceEvent?: (event: GovernanceEvent) => void;
  /** Optional callback when clicking a teammate's avatar to follow their viewport. */
  onFollowPeer?: (peer: PeerPresence) => void;
}

interface RoomSnapshot {
  status: ConnectionStatus;
  peers: PeerPresence[];
}

interface SharedRoomEntry {
  refCount: number;
  snapshot: RoomSnapshot;
  listeners: Set<(snapshot: RoomSnapshot) => void>;
  governanceListeners: Set<(event: GovernanceEvent) => void>;
  graphListeners: Set<(graph: Graph) => void>;
  pendingLocalGraph: Graph | null;
  connection: ProjectConnection | null;
  cancelled: boolean;
  cleanup: () => void;
}

class SharedRoomPool {
  private readonly entries = new Map<string, SharedRoomEntry>();
  private readonly buses = new Map<string, GovernanceSubscription>();
  private readonly followListeners = new Map<
    string,
    Set<(viewport: { x: number; y: number; zoom: number }) => void>
  >();
  private readonly syncBridge: LiveGraphSyncBridge;

  constructor(private readonly options: CloudWorkspaceOptions) {
    this.syncBridge = {
      pushLocalGraph: (stackId, graph) => {
        const entry = this.entries.get(stackId);
        if (!entry) return;
        if (entry.connection) {
          loadGraph(entry.connection.doc, graph, LOCAL_ORIGIN);
        } else {
          entry.pendingLocalGraph = graph;
        }
      },
      subscribeRemoteGraph: (stackId, onGraph) => {
        const entry = this.ensureEntry(stackId);
        entry.refCount += 1;
        entry.graphListeners.add(onGraph);
        return () => {
          entry.graphListeners.delete(onGraph);
          this.release(stackId);
        };
      },
      setCursor: (stackId, cursor) => {
        const entry = this.entries.get(stackId);
        entry?.connection?.setPresence({ cursor });
      },
      setViewport: (stackId, viewport) => {
        const entry = this.entries.get(stackId);
        entry?.connection?.setPresence({ viewport });
      },
      subscribeFollowViewport: (stackId, onViewport) => {
        let set = this.followListeners.get(stackId);
        if (!set) {
          set = new Set();
          this.followListeners.set(stackId, set);
        }
        set.add(onViewport);
        return () => {
          set.delete(onViewport);
          if (set.size === 0) this.followListeners.delete(stackId);
        };
      },
      getFileText: (stackId, path) => {
        const entry = this.entries.get(stackId);
        if (!entry?.connection) return undefined;
        return fileText(entry.connection.doc, path);
      },
    };
  }

  triggerFollow(stackId: string, peer: PeerPresence): void {
    if (peer.viewport) {
      const listeners = this.followListeners.get(stackId);
      if (listeners) {
        for (const l of listeners) l(peer.viewport);
      }
    }
    this.options.onFollowPeer?.(peer);
  }

  private ensureEntry(stackId: string): SharedRoomEntry {
    let entry = this.entries.get(stackId);
    if (!entry) {
      entry = this.createEntry(stackId);
      this.entries.set(stackId, entry);
    }
    return entry;
  }

  private release(stackId: string): void {
    const current = this.entries.get(stackId);
    if (!current) return;
    current.refCount -= 1;
    if (current.refCount <= 0) {
      current.cancelled = true;
      current.cleanup();
      this.entries.delete(stackId);
    }
  }

  subscribe(stackId: string, listener: (snapshot: RoomSnapshot) => void): () => void {
    const entry = this.ensureEntry(stackId);
    entry.refCount += 1;
    entry.listeners.add(listener);
    listener(entry.snapshot);
    return () => {
      entry.listeners.delete(listener);
      this.release(stackId);
    };
  }

  governanceBus(stackId: string): GovernanceSubscription {
    let bus = this.buses.get(stackId);
    if (!bus) {
      bus = {
        subscribeGovernance: (listener) => {
          const entry = this.ensureEntry(stackId);
          entry.refCount += 1;
          entry.governanceListeners.add(listener);
          return () => {
            entry.governanceListeners.delete(listener);
            this.release(stackId);
          };
        },
      };
      this.buses.set(stackId, bus);
    }
    return bus;
  }

  liveSyncBridge(): LiveGraphSyncBridge {
    return this.syncBridge;
  }

  private createEntry(stackId: string): SharedRoomEntry {
    const entry: SharedRoomEntry = {
      refCount: 0,
      snapshot: { status: "connecting", peers: [] },
      listeners: new Set(),
      governanceListeners: new Set(),
      graphListeners: new Set(),
      pendingLocalGraph: null,
      connection: null,
      cancelled: false,
      cleanup: () => {},
    };

    const notify = (next: RoomSnapshot) => {
      entry.snapshot = next;
      for (const l of entry.listeners) l(next);
    };

    void this.options
      .fetchRoomToken(stackId, "main")
      .then(({ token, roomId }) => {
        if (entry.cancelled) return;
        const conn = connectProject(this.options.roomBaseUrl, roomId, {
          token,
          presence: {
            userId: this.options.localUser.userId,
            name: this.options.localUser.name,
            ...(this.options.localUser.color ? { color: this.options.localUser.color } : {}),
          },
        });
        entry.connection = conn;
        if (entry.pendingLocalGraph) {
          loadGraph(conn.doc, entry.pendingLocalGraph, LOCAL_ORIGIN);
          entry.pendingLocalGraph = null;
        }
        const onDocUpdate = (_update: Uint8Array, origin: unknown) => {
          if (origin === LOCAL_ORIGIN) return;
          const next = readGraph(conn.doc);
          if (next.nodes.length > 0 || next.edges.length > 0) {
            for (const listener of entry.graphListeners) listener(next);
          }
        };
        conn.doc.on("update", onDocUpdate);
        notify({ status: conn.status, peers: conn.getPeers() });
        const unsubStatus = conn.onStatusChange((status) =>
          notify({ status, peers: entry.snapshot.peers }),
        );
        const unsubPeers = conn.onPeersChange((peers) =>
          notify({ status: entry.snapshot.status, peers }),
        );
        const unsubGov = conn.onGovernanceEvent((event) => {
          this.options.onGovernanceEvent?.(event);
          for (const listener of entry.governanceListeners) listener(event);
        });
        entry.cleanup = () => {
          conn.doc.off("update", onDocUpdate);
          unsubStatus();
          unsubPeers();
          unsubGov();
          conn.disconnect();
        };
      })
      .catch(() => {
        if (!entry.cancelled) notify({ status: "disconnected", peers: [] });
      });

    return entry;
  }
}

function useSharedRoom(pool: SharedRoomPool, stackId: string): RoomSnapshot {
  const [snapshot, setSnapshot] = useState<RoomSnapshot>({ status: "connecting", peers: [] });
  useEffect(() => pool.subscribe(stackId, setSnapshot), [pool, stackId]);
  return snapshot;
}

function CloudHeaderExtras({
  ctx,
  pool,
  onFollowPeer,
}: {
  ctx: WorkspaceSlotContext;
  pool: SharedRoomPool;
  onFollowPeer?: (peer: PeerPresence) => void;
}) {
  const { peers, status } = useSharedRoom(pool, ctx.stackId);
  return <PresenceAvatars peers={peers} connectionStatus={status} onFollowPeer={onFollowPeer} />;
}

function CloudCanvasOverlay({ ctx, pool }: { ctx: WorkspaceSlotContext; pool: SharedRoomPool }) {
  const { peers } = useSharedRoom(pool, ctx.stackId);
  return <MultiplayerCursors peers={peers} />;
}

/**
 * Builds the commercial `CloudWorkspaceBackend` mounted into `@ezzo-low/web`'s
 * `<WorkspaceBackendProvider>` without modifying any MIT core components.
 * Uses a single ref-counted `SharedRoomPool` so header avatars, canvas cursors, and
 * the real-time Team sidebar all share one WebSocket per stack.
 */
export function createCloudWorkspaceBackend(options: CloudWorkspaceOptions): WorkspaceBackend {
  const pool = new SharedRoomPool(options);
  const client = new ControlPlaneClient({
    baseUrl: options.controlPlaneBaseUrl ?? options.roomBaseUrl,
    ...(options.getControlPlaneHeaders ? { getHeaders: options.getControlPlaneHeaders } : {}),
  });

  return {
    mode: "cloud",
    capabilities: {
      multiplayer: true,
      comments: true,
      proposals: true,
      challenges: true,
      voting: true,
      remotePreviews: true,
    },
    api: LocalLoopbackBackend.api,
    liveSync: pool.liveSyncBridge(),
    slots: {
      renderHeaderExtras: (ctx) => (
        <CloudHeaderExtras
          ctx={ctx}
          pool={pool}
          onFollowPeer={(peer) => pool.triggerFollow(ctx.stackId, peer)}
        />
      ),
      renderCanvasOverlay: (ctx) => <CloudCanvasOverlay ctx={ctx} pool={pool} />,
      renderRightPanelExtras: (ctx) => (
        <TeamSidebar ctx={ctx} client={client} governanceBus={pool.governanceBus(ctx.stackId)} />
      ),
    },
  };
}
