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
import { RemoteSandboxRuntime } from "./RemoteSandboxRuntime";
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
  /**
   * When true (production Ezzo Cloud), serves stack CRUD (`listStacks`, `createStack`, `readStack`,
   * `saveStack`, `deleteStack`) directly from `ee/control-plane` instead of local `@ezzo-low/server`.
   */
  useRemoteStacks?: boolean;
  /** Active organization ID for remote stack CRUD (auto-bootstrapped on first call if omitted). */
  orgId?: string;
  /** Opens the Organization, Cloud Pinning & Billing modal from the top header bar. */
  onOpenOrgSettings?: () => void;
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
          refreshToken: async () => (await this.options.fetchRoomToken(stackId, "main")).token,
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
  userName,
  onFollowPeer,
  onOpenOrgSettings,
}: {
  ctx: WorkspaceSlotContext;
  pool: SharedRoomPool;
  userName: string;
  onFollowPeer?: (peer: PeerPresence) => void;
  onOpenOrgSettings?: () => void;
}) {
  const { peers, status } = useSharedRoom(pool, ctx.stackId);
  const initials =
    userName
      .trim()
      .split(/\s+/)
      .map((s) => s[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "U";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
      <PresenceAvatars peers={peers} connectionStatus={status} onFollowPeer={onFollowPeer} />
      {onOpenOrgSettings && (
        <button
          type="button"
          onClick={onOpenOrgSettings}
          title="Workspace, teammates, cloud accounts, and billing"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            fontSize: "12px",
            padding: "3px 9px 3px 5px",
            borderRadius: "99px",
            border: "1px solid var(--line)",
            background: "var(--bg)",
            color: "var(--ink)",
            cursor: "pointer",
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: "18px",
              height: "18px",
              borderRadius: "99px",
              background: "color-mix(in srgb, var(--accent) 22%, var(--panel))",
              color: "var(--accent)",
              fontSize: "10px",
              fontWeight: 700,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {initials}
          </span>
          <span>{userName}</span>
        </button>
      )}
    </span>
  );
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

  let resolvedOrgIdPromise: Promise<string> | null = options.orgId
    ? Promise.resolve(options.orgId)
    : null;
  const ensureOrgId = (): Promise<string> => {
    if (!resolvedOrgIdPromise) {
      resolvedOrgIdPromise = client.bootstrapOrg().then((res) => res.orgId);
    }
    return resolvedOrgIdPromise;
  };

  const nowIso = () => new Date().toISOString();
  const stackSnapshots = new Map<
    string,
    Array<{
      id: string;
      label: string;
      messageId?: string;
      at: string;
      graph: Graph;
      code: string;
      userFiles: Record<string, string>;
    }>
  >();
  const siteSnapshots = new Map<
    string,
    Array<{
      id: string;
      label: string;
      messageId?: string;
      at: string;
      site: string;
      userFiles: Record<string, string>;
    }>
  >();

  const cpBase = (options.controlPlaneBaseUrl ?? options.roomBaseUrl).replace(/\/+$/, "");
  const cpRequest = async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
    const authHeaders = (await options.getControlPlaneHeaders?.()) ?? {};
    const res = await fetch(`${cpBase}${path}`, {
      ...init,
      credentials: "include",
      headers: {
        "content-type": "application/json",
        ...authHeaders,
        ...init.headers,
      },
    });
    if (!res.ok) {
      if (path.startsWith("/rpc/git/") && (res.status === 401 || res.status === 403)) {
        cachedGitAccounts = null;
      }
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        code?: string;
        provider?: "github" | "gitlab";
        requiredScopes?: string[];
      };
      const err = new Error(
        body.error ?? body.message ?? `Control plane request failed (${res.status})`,
      ) as Error & {
        status?: number;
        code?: string;
        provider?: "github" | "gitlab";
        requiredScopes?: string[];
      };
      err.status = res.status;
      if (body.code) err.code = body.code;
      if (body.provider) err.provider = body.provider;
      if (body.requiredScopes) err.requiredScopes = body.requiredScopes;
      throw err;
    }
    return res.json() as Promise<T>;
  };

  type GitAccountInfo = {
    provider: "github" | "gitlab";
    scopes: string[] | null;
    hasRepoAccess: boolean;
    missingScopes: string[];
    requiredScopes: string[];
  };
  type GitAccountsResponse = {
    providers: Array<"github" | "gitlab">;
    accounts?: GitAccountInfo[];
  };

  let cachedGitAccounts: {
    at: number;
    promise: Promise<GitAccountsResponse>;
  } | null = null;
  const fetchGitAccounts = () => {
    const now = Date.now();
    if (cachedGitAccounts && now - cachedGitAccounts.at < 5_000) {
      return cachedGitAccounts.promise;
    }
    const promise = cpRequest<GitAccountsResponse>("/rpc/git/accounts");
    cachedGitAccounts = { at: now, promise };
    return promise;
  };
  const pickPrimaryAccount = (data: GitAccountsResponse): GitAccountInfo | null => {
    const accounts: GitAccountInfo[] =
      data.accounts && data.accounts.length > 0
        ? data.accounts
        : data.providers.map((provider) => ({
            provider,
            scopes: null,
            hasRepoAccess: true,
            missingScopes: [],
            requiredScopes: provider === "github" ? ["repo", "workflow"] : ["api"],
          }));
    return accounts.find((a) => a.provider === "github") ?? accounts[0] ?? null;
  };
  const authorizeGitRepo = async (requestedProvider?: "github" | "gitlab") => {
    const data = await fetchGitAccounts().catch(() => ({
      providers: [] as Array<"github" | "gitlab">,
    }));
    const provider =
      requestedProvider ??
      (data.providers.includes("github") ? "github" : (data.providers[0] ?? "github"));
    // Better Auth automatically prepends the provider's base identity scopes
    // (`read:user`, `user:email` / `read_user`), so pass only the incremental repo scopes here.
    const scopes = provider === "gitlab" ? ["api"] : ["repo", "workflow"];
    const currentUrl = new URL(window.location.href);
    currentUrl.searchParams.delete("error");
    currentUrl.searchParams.delete("error_description");
    currentUrl.searchParams.delete("git_oauth_error");
    currentUrl.searchParams.delete("git_reconnected");
    currentUrl.searchParams.set("cloud", "1");
    const successUrl = new URL(currentUrl.toString());
    successUrl.searchParams.set("git_reconnected", provider);
    const errorUrl = new URL(currentUrl.toString());
    errorUrl.searchParams.set("git_oauth_error", "access_denied");
    const res = await fetch(`${cpBase}/api/auth/link-social`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider,
        scopes,
        callbackURL: successUrl.toString(),
        errorCallbackURL: errorUrl.toString(),
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { url?: string; message?: string };
    if (!res.ok || !body.url) {
      throw new Error(
        body.message ??
          `Failed to start ${provider === "github" ? "GitHub" : "GitLab"} repository authorization (${res.status})`,
      );
    }
    cachedGitAccounts = null;
    window.location.href = body.url;
  };

  type StoredChat = Awaited<ReturnType<WorkspaceBackend["api"]["readChat"]>>;
  const memoryChats = new Map<string, Map<string, StoredChat>>();
  const hydratedChats = new Set<string>();
  const chatStorageKey = (stackId: string) => `ezzo-cloud.chats.${stackId}`;
  const readStoredChats = (stackId: string): Map<string, StoredChat> => {
    try {
      const raw = globalThis.localStorage?.getItem(chatStorageKey(stackId));
      if (raw) {
        const parsed = JSON.parse(raw) as StoredChat[];
        if (Array.isArray(parsed)) {
          return new Map(parsed.map((c) => [c.id, c]));
        }
      }
    } catch {
      // Fall back to in-memory map if storage is unavailable
    }
    return new Map(memoryChats.get(stackId) ?? []);
  };
  const writeStoredChats = (stackId: string, map: Map<string, StoredChat>, syncRemote = true) => {
    memoryChats.set(stackId, new Map(map));
    const list = [...map.values()];
    try {
      globalThis.localStorage?.setItem(chatStorageKey(stackId), JSON.stringify(list));
    } catch {
      // Quota exceeded or private mode — keep in-memory copy
    }
    if (syncRemote && options.useRemoteStacks) {
      void cpRequest(`/rpc/stacks/${encodeURIComponent(stackId)}/chats`, {
        method: "PUT",
        body: JSON.stringify({ chats: list }),
      }).catch(() => {});
    }
  };
  const ensureChatsHydrated = async (stackId: string): Promise<Map<string, StoredChat>> => {
    const local = readStoredChats(stackId);
    if (!options.useRemoteStacks || hydratedChats.has(stackId)) return local;
    hydratedChats.add(stackId);
    try {
      const remote = await cpRequest<{ chats?: StoredChat[] }>(
        `/rpc/stacks/${encodeURIComponent(stackId)}/chats`,
      );
      if (Array.isArray(remote.chats) && remote.chats.length > 0) {
        const merged = new Map(local);
        for (const c of remote.chats) {
          const prev = merged.get(c.id);
          if (!prev || (c.updatedAt ?? "") > (prev.updatedAt ?? "")) {
            merged.set(c.id, c);
          }
        }
        writeStoredChats(stackId, merged, false);
        return merged;
      }
      if (local.size > 0) {
        // Backfill existing localStorage chats to R2 once so they become cloud-persisted
        writeStoredChats(stackId, local, true);
      }
    } catch {
      // Fall back to local cache if offline
    }
    return local;
  };

  const cloudApi: WorkspaceBackend["api"] = options.useRemoteStacks
    ? {
        ...LocalLoopbackBackend.api,
        health: async () => ({ ok: true, stage: "cloud", homeDir: "ezzo-cloud" }),
        listStacks: async () => {
          const orgId = await ensureOrgId();
          const { stacks } = await client.listStacks(orgId);
          return stacks.map((s) => ({
            id: s.id,
            name: s.name,
            ...(s.previewPhase ? { previewPhase: s.previewPhase } : {}),
            createdAt: s.createdAt ?? nowIso(),
            updatedAt: s.updatedAt ?? s.createdAt ?? nowIso(),
          }));
        },
        createStack: async (name, starter = "orders") => {
          const orgId = await ensureOrgId();
          const { stack } = await client.createStack(orgId, { name, starter });
          return {
            id: stack.id,
            name: stack.name,
            createdAt: stack.createdAt ?? nowIso(),
            updatedAt: stack.updatedAt ?? stack.createdAt ?? nowIso(),
          };
        },
        readStack: async (id) => {
          const { stack, userFiles } = await client.getStack(id);
          return {
            meta: {
              id: stack.id,
              name: stack.name,
              createdAt: stack.createdAt ?? nowIso(),
              updatedAt: stack.updatedAt ?? stack.createdAt ?? nowIso(),
            },
            graph: stack.headGraph,
            code: "",
            userFiles: userFiles ?? {},
          };
        },
        saveStack: async (id, saved) => {
          const { stack } = await client.saveStack(id, {
            graph: saved.graph,
            userFiles: saved.userFiles,
          });
          return {
            meta: {
              id: stack.id,
              name: stack.name,
              createdAt: stack.createdAt ?? nowIso(),
              updatedAt: stack.updatedAt ?? stack.createdAt ?? nowIso(),
            },
          };
        },
        deleteStack: async (id, force = false) => client.deleteStack(id, force),
        profiles: async () => ({ cliAvailable: false, profiles: [] }),
        listChats: async (id) => {
          const map = await ensureChatsHydrated(id);
          return [...map.values()]
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .map(({ id: cid, title, updatedAt, messages }) => ({
              id: cid,
              title,
              updatedAt,
              messages: messages.length,
            }));
        },
        readChat: async (id, chatId) => {
          const map = await ensureChatsHydrated(id);
          const found = map.get(chatId);
          if (!found) throw new Error("Conversation not found");
          return found;
        },
        saveChat: async (id, chatId, body) => {
          const map = readStoredChats(id);
          const existing = map.get(chatId);
          const revision = (existing?.revision ?? body.revision ?? 0) + 1;
          const updatedAt = nowIso();
          map.set(chatId, {
            id: chatId,
            title: body.title,
            updatedAt,
            revision,
            messages: body.messages,
            turns: body.turns,
            ...(body.session ? { session: body.session } : {}),
          });
          writeStoredChats(id, map);
          return { revision, updatedAt };
        },
        deleteChat: async (id, chatId) => {
          const map = readStoredChats(id);
          map.delete(chatId);
          writeStoredChats(id, map);
          return { ok: true };
        },
        listSnapshots: async (id, site) => {
          if (site) {
            return (siteSnapshots.get(`${id}:${site}`) ?? []).map(({ userFiles: _, ...s }) => s);
          }
          return (stackSnapshots.get(id) ?? []).map(({ id: sid, label, messageId, at }) => ({
            id: sid,
            label,
            ...(messageId ? { messageId } : {}),
            at,
          }));
        },
        saveSnapshot: async (id, body) => {
          const entry = {
            id: `snap_${crypto.randomUUID().slice(0, 8)}`,
            label: body.label,
            ...(body.messageId ? { messageId: body.messageId } : {}),
            at: nowIso(),
            graph: structuredClone(body.graph),
            code: body.code,
            userFiles: { ...body.userFiles },
          };
          const list = stackSnapshots.get(id) ?? [];
          list.unshift(entry);
          stackSnapshots.set(id, list.slice(0, 30));
          return {
            id: entry.id,
            label: entry.label,
            ...(entry.messageId ? { messageId: entry.messageId } : {}),
            at: entry.at,
          };
        },
        readSnapshot: async (id, snapshotId) => {
          const found = (stackSnapshots.get(id) ?? []).find((s) => s.id === snapshotId);
          if (!found) throw new Error("Snapshot not found");
          return found;
        },
        saveSiteSnapshot: async (id, body) => {
          const key = `${id}:${body.site}`;
          const entry = {
            id: `site_${crypto.randomUUID().slice(0, 8)}`,
            label: body.label,
            ...(body.messageId ? { messageId: body.messageId } : {}),
            at: nowIso(),
            site: body.site,
            userFiles: { ...body.userFiles },
          };
          const list = siteSnapshots.get(key) ?? [];
          list.unshift(entry);
          siteSnapshots.set(key, list.slice(0, 30));
          return {
            id: entry.id,
            label: entry.label,
            ...(entry.messageId ? { messageId: entry.messageId } : {}),
            at: entry.at,
            site: entry.site,
          };
        },
        readSiteSnapshot: async (id, snapshotId) => {
          for (const [key, list] of siteSnapshots.entries()) {
            if (!key.startsWith(`${id}:`)) continue;
            const found = list.find((s) => s.id === snapshotId);
            if (found) return found;
          }
          throw new Error("Site snapshot not found");
        },
        devView: async () => ({ deployed: false, resources: [], urls: [] }),
        listRuns: async () => [],
        cancelRun: async () => ({ cancelled: false }),
        identity: async () => {
          throw new Error(
            "Local AWS CLI profiles are only available in local mode or via `npx ezzo connect`.",
          );
        },
        startRun: async () => {
          throw new Error(
            "Use Test in cloud (GitHub Actions / GitLab CI) or run `npx ezzo connect` locally.",
          );
        },
        awsRole: async () => ({ state: "none" as const }),
        github: async () => {
          const data = await fetchGitAccounts();
          const primary = pickPrimaryAccount(data);
          if (!primary) {
            return {
              connected: false,
              source: null,
              login: null,
              needsRepoAuth: true,
            };
          }
          return {
            connected: primary.hasRepoAccess,
            source: "saved" as const,
            login: `${options.localUser.name} (${primary.provider})`,
            provider: primary.provider,
            needsRepoAuth: !primary.hasRepoAccess,
            missingScopes: primary.missingScopes,
            requiredScopes: primary.requiredScopes,
          };
        },
        connectGithub: async () => {
          await authorizeGitRepo();
          return { connected: false, source: null, login: null, needsRepoAuth: true };
        },
        disconnectGithub: async () => ({ connected: false }),
        preview: async (id) => {
          const accounts = await fetchGitAccounts().catch(() => ({
            providers: [] as Array<"github" | "gitlab">,
          }));
          const primary = pickPrimaryAccount(accounts);
          const connected = Boolean(primary?.hasRepoAccess);
          type StoredPreview = {
            provider: "github" | "gitlab";
            owner: string;
            name: string;
            defaultBranch: string;
            createdByUs?: boolean;
            phase?:
              | "ready"
              | "starting"
              | "deploying"
              | "deployed"
              | "removing"
              | "removed"
              | "failed"
              | "unconfirmed";
            runUrl?: string;
            runner?: string;
            urls?: Array<{ label: string; url: string }>;
            lastRunId?: string;
            lastAction?: "deploy" | "remove";
            previousRunId?: string;
            triggeredAt?: number;
          };
          let stored: StoredPreview | null = null;
          const readLocalPreview = (): StoredPreview | null => {
            try {
              const raw = localStorage.getItem(`ezzo-cloud.preview.${id}`);
              return raw ? (JSON.parse(raw) as StoredPreview) : null;
            } catch {
              return null;
            }
          };
          const persistPreview = (next: StoredPreview) => {
            try {
              localStorage.setItem(`ezzo-cloud.preview.${id}`, JSON.stringify(next));
            } catch {
              // ignore storage errors
            }
            void cpRequest(`/rpc/stacks/${encodeURIComponent(id)}/preview-state`, {
              method: "PUT",
              body: JSON.stringify({ state: next }),
            }).catch(() => {});
          };
          // Prefer server-persisted preview state so repo link, runner label & URLs survive across browsers/devices.
          try {
            const remote = await cpRequest<{ state: StoredPreview | null }>(
              `/rpc/stacks/${encodeURIComponent(id)}/preview-state`,
            );
            if (remote?.state?.owner && remote.state.name) {
              stored = remote.state;
              try {
                localStorage.setItem(`ezzo-cloud.preview.${id}`, JSON.stringify(stored));
              } catch {}
            } else {
              stored = readLocalPreview();
              if (stored) {
                void cpRequest(`/rpc/stacks/${encodeURIComponent(id)}/preview-state`, {
                  method: "PUT",
                  body: JSON.stringify({ state: stored }),
                }).catch(() => {});
              }
            }
          } catch {
            stored = readLocalPreview();
          }
          if (stored && connected) {
            try {
              const qs = new URLSearchParams({
                repoFullName: `${stored.owner}/${stored.name}`,
                branch: stored.defaultBranch || "main",
              });
              const live = await cpRequest<{
                run: {
                  id: string;
                  status: string;
                  conclusion: string | null;
                  url: string;
                  updatedAt: string;
                  action?: "deploy" | "remove";
                  urls?: Array<{ label: string; url: string }>;
                } | null;
              }>(
                `/rpc/git/${stored.provider}/stacks/${encodeURIComponent(id)}/runs?${qs.toString()}`,
              );
              if (live?.run) {
                const { id: runId, status, conclusion, url, updatedAt, action, urls } = live.run;
                const recentlyTriggered =
                  (stored.phase === "starting" || stored.phase === "removing") &&
                  typeof stored.triggeredAt === "number" &&
                  Date.now() - stored.triggeredAt < 60_000;
                const updatedMs = Date.parse(updatedAt);
                const isStalePreviousRun =
                  recentlyTriggered &&
                  ((stored.previousRunId && runId === stored.previousRunId) ||
                    (Number.isFinite(updatedMs) &&
                      typeof stored.triggeredAt === "number" &&
                      updatedMs < stored.triggeredAt - 5_000));

                if (!isStalePreviousRun) {
                  const effectiveAction =
                    action ??
                    (stored.phase === "removing" ||
                    (stored.phase === "removed" && runId === stored.lastRunId)
                      ? "remove"
                      : stored.lastAction);
                  const isRemoving = effectiveAction === "remove";
                  let nextPhase = stored.phase ?? ("ready" as const);
                  if (status === "completed" || conclusion !== null) {
                    if (conclusion === "success") {
                      nextPhase = isRemoving ? "removed" : "deployed";
                    } else {
                      nextPhase = "failed";
                    }
                  } else if (status === "in_progress" || status === "running") {
                    nextPhase = isRemoving ? "removing" : "deploying";
                  } else if (
                    status === "queued" ||
                    status === "waiting" ||
                    status === "requested" ||
                    status === "pending" ||
                    status === "created"
                  ) {
                    nextPhase = isRemoving ? "removing" : "starting";
                  }
                  const {
                    previousRunId: _prev,
                    triggeredAt: _trig,
                    urls: existingUrls,
                    ...rest
                  } = stored;
                  stored = {
                    ...rest,
                    phase: nextPhase,
                    runUrl: url,
                    lastRunId: runId,
                    ...(effectiveAction ? { lastAction: effectiveAction } : {}),
                    ...(nextPhase === "removed"
                      ? {}
                      : urls && urls.length > 0
                        ? { urls }
                        : existingUrls
                          ? { urls: existingUrls }
                          : {}),
                  };
                  persistPreview(stored);
                }
              }
            } catch {
              // keep last known local state if GitHub run check fails transiently
            }
          }
          return {
            connected,
            preview: stored
              ? {
                  repo: {
                    owner: stored.owner,
                    name: stored.name,
                    defaultBranch: stored.defaultBranch || "main",
                  },
                  stage: "preview",
                  phase: stored.phase ?? "ready",
                  ...(stored.createdByUs ? { createdByUs: true } : {}),
                  ...(stored.runner ? { runner: stored.runner } : {}),
                  ...(stored.runUrl ? { runUrl: stored.runUrl } : {}),
                }
              : null,
            view:
              stored?.urls && stored.urls.length > 0
                ? { deployed: true, urls: stored.urls, resources: [] }
                : null,
            warnings: [],
          };
        },
        createRepo: async (id, repoName, opts) => {
          const accounts = await fetchGitAccounts();
          const provider = accounts.providers.includes("github") ? "github" : accounts.providers[0];
          if (!provider) {
            throw new Error(
              "No GitHub or GitLab OAuth account is linked. Sign in with GitHub or GitLab first.",
            );
          }
          const created = await cpRequest<{
            repo: { fullName: string; name: string; defaultBranch?: string; url?: string };
          }>(`/rpc/git/${provider}/repos`, {
            method: "POST",
            body: JSON.stringify({
              name: (repoName || id).trim(),
              isPrivate: true,
              ...(opts?.org ? { org: opts.org } : {}),
              ...(opts?.namespaceId ? { namespaceId: opts.namespaceId } : {}),
            }),
          });
          const fullName = created.repo.fullName;
          const [owner = options.localUser.name, name = created.repo.name] = fullName.split("/");
          const defaultBranch = created.repo.defaultBranch || "main";
          const runner = opts?.runner?.trim() || undefined;
          const pushed = await cpRequest<{ filesWritten?: number; commitSha?: string }>(
            `/rpc/git/${provider}/stacks/${encodeURIComponent(id)}/push`,
            {
              method: "POST",
              body: JSON.stringify({
                repoFullName: fullName,
                branch: defaultBranch,
                ...(runner ? { runner } : {}),
              }),
            },
          );
          const stored = {
            provider,
            owner,
            name,
            defaultBranch,
            createdByUs: true,
            phase: "ready" as const,
            ...(runner ? { runner } : {}),
          };
          try {
            localStorage.setItem(`ezzo-cloud.preview.${id}`, JSON.stringify(stored));
          } catch {
            // ignore storage errors
          }
          void cpRequest(`/rpc/stacks/${encodeURIComponent(id)}/preview-state`, {
            method: "PUT",
            body: JSON.stringify({ state: stored }),
          }).catch(() => {});
          return {
            preview: {
              repo: { owner, name, defaultBranch },
              stage: "preview",
              phase: "ready" as const,
              createdByUs: true,
            },
            files: pushed.filesWritten ?? 0,
          };
        },
        linkPreview: async (id, owner, name) => {
          const accounts = await fetchGitAccounts();
          const provider = accounts.providers.includes("github") ? "github" : accounts.providers[0];
          if (!provider) {
            throw new Error(
              "No GitHub or GitLab OAuth account is linked. Sign in with GitHub or GitLab first.",
            );
          }
          const stored = {
            provider,
            owner,
            name,
            defaultBranch: "main",
            createdByUs: false,
            phase: "ready" as const,
          };
          try {
            localStorage.setItem(`ezzo-cloud.preview.${id}`, JSON.stringify(stored));
          } catch {
            // ignore storage errors
          }
          void cpRequest(`/rpc/stacks/${encodeURIComponent(id)}/preview-state`, {
            method: "PUT",
            body: JSON.stringify({ state: stored }),
          }).catch(() => {});
          return {
            preview: {
              repo: { owner, name, defaultBranch: "main" },
              stage: "preview",
              phase: "ready" as const,
            },
          };
        },
        pushRepo: async (id, opts) => {
          const raw = localStorage.getItem(`ezzo-cloud.preview.${id}`);
          const stored = raw
            ? (JSON.parse(raw) as {
                provider: "github" | "gitlab";
                owner: string;
                name: string;
                defaultBranch: string;
                createdByUs?: boolean;
                phase?: string;
                runUrl?: string;
                lastRunId?: string;
                runner?: string;
              })
            : null;
          if (!stored) throw new Error("Create or link a repository first.");
          const nextRunner =
            opts && "runner" in opts ? opts.runner?.trim() || undefined : stored.runner;
          if (opts && "runner" in opts) {
            const { runner: _old, ...rest } = stored;
            const updated = { ...rest, ...(nextRunner ? { runner: nextRunner } : {}) };
            try {
              localStorage.setItem(`ezzo-cloud.preview.${id}`, JSON.stringify(updated));
            } catch {
              // ignore storage errors
            }
            void cpRequest(`/rpc/stacks/${encodeURIComponent(id)}/preview-state`, {
              method: "PUT",
              body: JSON.stringify({ state: updated }),
            }).catch(() => {});
          }
          const pushed = await cpRequest<{ filesWritten?: number }>(
            `/rpc/git/${stored.provider}/stacks/${encodeURIComponent(id)}/push`,
            {
              method: "POST",
              body: JSON.stringify({
                repoFullName: `${stored.owner}/${stored.name}`,
                branch: stored.defaultBranch || "main",
                ...(nextRunner ? { runner: nextRunner } : {}),
              }),
            },
          );
          return { files: pushed.filesWritten ?? 0 };
        },
        runPreview: async (id, action) => {
          const raw = localStorage.getItem(`ezzo-cloud.preview.${id}`);
          const stored = raw
            ? (JSON.parse(raw) as {
                provider: "github" | "gitlab";
                owner: string;
                name: string;
                defaultBranch: string;
                createdByUs?: boolean;
                lastRunId?: string;
              })
            : null;
          if (!stored) throw new Error("Create or link a repository first.");
          const triggered = await cpRequest<{ url?: string; runUrl?: string }>(
            `/rpc/git/${stored.provider}/stacks/${encodeURIComponent(id)}/deploy`,
            {
              method: "POST",
              body: JSON.stringify({
                repoFullName: `${stored.owner}/${stored.name}`,
                ref: stored.defaultBranch || "main",
                stage: "preview",
                action,
              }),
            },
          );
          const phase = action === "remove" ? ("removing" as const) : ("starting" as const);
          const runUrl = triggered.runUrl ?? triggered.url;
          const next = {
            ...stored,
            phase,
            lastAction: action,
            triggeredAt: Date.now(),
            ...(stored.lastRunId ? { previousRunId: stored.lastRunId } : {}),
            ...(runUrl ? { runUrl } : {}),
          };
          try {
            localStorage.setItem(`ezzo-cloud.preview.${id}`, JSON.stringify(next));
          } catch {
            // ignore storage errors
          }
          void cpRequest(`/rpc/stacks/${encodeURIComponent(id)}/preview-state`, {
            method: "PUT",
            body: JSON.stringify({ state: next }),
          }).catch(() => {});
          return {
            preview: {
              repo: {
                owner: stored.owner,
                name: stored.name,
                defaultBranch: stored.defaultBranch || "main",
              },
              stage: "preview",
              phase,
              ...(stored.createdByUs ? { createdByUs: true } : {}),
              ...(runUrl ? { runUrl } : {}),
            },
          };
        },
        cloudAccess: async (id, opts) => {
          const raw = localStorage.getItem(`ezzo-cloud.preview.${id}`);
          const stored = raw
            ? (JSON.parse(raw) as {
                provider?: "github" | "gitlab";
                owner?: string;
                name?: string;
                defaultBranch?: string;
              })
            : null;
          const provider = stored?.provider ?? "github";
          const repoFullName =
            opts?.repoFullName ??
            (stored?.owner && stored?.name ? `${stored.owner}/${stored.name}` : "");
          const branch = opts?.branch ?? stored?.defaultBranch ?? "main";
          const qs = new URLSearchParams();
          if (repoFullName) qs.set("repoFullName", repoFullName);
          if (branch) qs.set("branch", branch);
          if (opts?.region) qs.set("region", opts.region);
          return cpRequest(
            `/rpc/git/${provider}/stacks/${encodeURIComponent(id)}/cloud-access?${qs.toString()}`,
          );
        },
        saveCloudAccess: async (id, body) => {
          const raw = localStorage.getItem(`ezzo-cloud.preview.${id}`);
          const stored = raw ? (JSON.parse(raw) as { provider?: "github" | "gitlab" }) : null;
          const provider = stored?.provider ?? "github";
          return cpRequest(`/rpc/git/${provider}/stacks/${encodeURIComponent(id)}/cloud-access`, {
            method: "PUT",
            body: JSON.stringify(body),
          });
        },
        getGitHubSecretPublicKey: async (id, repoFullName) =>
          cpRequest(
            `/rpc/git/github/stacks/${encodeURIComponent(id)}/secret-key?repoFullName=${encodeURIComponent(repoFullName)}`,
          ),
        putGitHubEncryptedSecret: async (id, body) =>
          cpRequest(`/rpc/git/github/stacks/${encodeURIComponent(id)}/secret`, {
            method: "PUT",
            body: JSON.stringify(body),
          }),
        getDeployRunLogs: async (id, opts) => {
          const raw = localStorage.getItem(`ezzo-cloud.preview.${id}`);
          const stored = raw
            ? (JSON.parse(raw) as {
                provider?: "github" | "gitlab";
                owner?: string;
                name?: string;
                defaultBranch?: string;
              })
            : null;
          const provider = stored?.provider ?? "github";
          const repoFullName =
            opts?.repoFullName ??
            (stored?.owner && stored?.name ? `${stored.owner}/${stored.name}` : "");
          const branch = opts?.branch ?? stored?.defaultBranch ?? "main";
          const qs = new URLSearchParams();
          if (repoFullName) qs.set("repoFullName", repoFullName);
          if (branch) qs.set("branch", branch);
          return cpRequest(
            `/rpc/git/${provider}/stacks/${encodeURIComponent(id)}/run-logs?${qs.toString()}`,
          );
        },
        listGitOrgs: async () => {
          const accounts = await fetchGitAccounts().catch(() => ({
            providers: [] as Array<"github" | "gitlab">,
          }));
          const provider = accounts.providers.includes("github")
            ? "github"
            : (accounts.providers[0] ?? "github");
          const res = await cpRequest<{
            orgs?: Array<{ login: string; id?: number; name?: string }>;
          }>(`/rpc/git/${provider}/orgs`);
          return res.orgs ?? [];
        },
        getLogs: async (id, opts = {}) =>
          cpRequest(`/rpc/stacks/${encodeURIComponent(id)}/logs`, {
            method: "POST",
            body: JSON.stringify(opts),
          }),
      }
    : LocalLoopbackBackend.api;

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
    api: cloudApi,
    aiProxyBaseUrl: `${cpBase}/rpc/ai`,
    authorizeGitRepo,
    liveSync: pool.liveSyncBridge(),
    createNodePreviewRuntime: ({ stackId, siteName }) =>
      new RemoteSandboxRuntime({
        apiBaseUrl: options.controlPlaneBaseUrl ?? options.roomBaseUrl,
        workspaceKey: `${stackId}:${siteName}`,
        ...(options.getControlPlaneHeaders
          ? { getAuthHeaders: options.getControlPlaneHeaders }
          : {}),
      }),
    slots: {
      renderHeaderExtras: (ctx) => (
        <CloudHeaderExtras
          ctx={ctx}
          pool={pool}
          userName={options.localUser.name}
          onFollowPeer={(peer) => pool.triggerFollow(ctx.stackId, peer)}
          {...(options.onOpenOrgSettings ? { onOpenOrgSettings: options.onOpenOrgSettings } : {})}
        />
      ),
      renderCanvasOverlay: (ctx) => <CloudCanvasOverlay ctx={ctx} pool={pool} />,
      renderRightPanelExtras: (ctx) => (
        <TeamSidebar ctx={ctx} client={client} governanceBus={pool.governanceBus(ctx.stackId)} />
      ),
    },
  };
}
