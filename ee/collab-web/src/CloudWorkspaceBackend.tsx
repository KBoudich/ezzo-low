import {
  type ConnectionStatus,
  connectProject,
  type ProjectConnection,
} from "@ezzo-low/collab/client";
import type { GovernanceEvent, PeerPresence } from "@ezzo-low/collab/protocol";
import {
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
  connection: ProjectConnection | null;
  cancelled: boolean;
  cleanup: () => void;
}

class SharedRoomPool {
  private readonly entries = new Map<string, SharedRoomEntry>();

  constructor(private readonly options: CloudWorkspaceOptions) {}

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
    return {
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
  }

  private createEntry(stackId: string): SharedRoomEntry {
    const entry: SharedRoomEntry = {
      refCount: 0,
      snapshot: { status: "connecting", peers: [] },
      listeners: new Set(),
      governanceListeners: new Set(),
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
    slots: {
      renderHeaderExtras: (ctx) => (
        <CloudHeaderExtras ctx={ctx} pool={pool} onFollowPeer={options.onFollowPeer} />
      ),
      renderCanvasOverlay: (ctx) => <CloudCanvasOverlay ctx={ctx} pool={pool} />,
      renderRightPanelExtras: (ctx) => (
        <TeamSidebar ctx={ctx} client={client} governanceBus={pool.governanceBus(ctx.stackId)} />
      ),
    },
  };
}
