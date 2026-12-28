import type { Graph } from "@ezzo-low/graph";
import type { PreviewRuntime } from "@ezzo-low/preview";
import { createContext, type ReactNode, useContext } from "react";
import type * as Y from "yjs";
import { api, type CloudAccessInfo, watchRun } from "./api";

export type WorkspaceMode = "local" | "cloud";

export interface WorkspaceCapabilities {
  multiplayer: boolean;
  comments: boolean;
  proposals: boolean;
  challenges: boolean;
  voting: boolean;
  remotePreviews: boolean;
}

export type WorkspaceApi = typeof api & {
  watchRun: typeof watchRun;
  cloudAccess?: (
    stackId: string,
    opts?: { repoFullName?: string; branch?: string; region?: string },
  ) => Promise<CloudAccessInfo>;
  saveCloudAccess?: (
    stackId: string,
    body: {
      repoFullName: string;
      awsRoleArn?: string;
      awsAccountId?: string;
      cloudflareAccountId?: string;
    },
  ) => Promise<CloudAccessInfo>;
  getGitHubSecretPublicKey?: (
    stackId: string,
    repoFullName: string,
  ) => Promise<{ keyId: string; key: string }>;
  putGitHubEncryptedSecret?: (
    stackId: string,
    body: {
      repoFullName: string;
      name: "CLOUDFLARE_API_TOKEN" | "VERCEL_API_TOKEN";
      encryptedValue: string;
      keyId: string;
    },
  ) => Promise<{ ok: true; name: string }>;
  getDeployRunLogs?: (
    stackId: string,
    opts?: { repoFullName?: string; branch?: string },
  ) => Promise<{ runId?: string; runUrl?: string; jobName?: string; logs: string }>;
  listGitOrgs?: () => Promise<Array<{ login: string; id?: number; name?: string }>>;
};

export interface WorkspaceSlotContext {
  stackId: string;
  graph: Graph;
  selectedNodeId?: string;
  selectedEdgeId?: string;
}

/**
 * Optional UI extension slots mounted by the paid `ee/*` collaborative shell (`CloudWorkspaceBackend`).
 * Left undefined in the MIT solo `LocalLoopbackBackend` so zero login or cloud UI appears locally.
 */
export interface CollabExtensionSlots {
  /** Org/workspace switcher, presence avatar stack, Share/Invite actions inside `<header>`. */
  renderHeaderExtras?: (ctx: WorkspaceSlotContext) => ReactNode;
  /** Remote cursors, selection rings, comment pin badges, and visual diff overlays inside `<ViewportPortal>`. */
  renderCanvasOverlay?: (ctx: WorkspaceSlotContext) => ReactNode;
  /** Anchored discussions, Challenges, Proposals, and Voting panels. */
  renderRightPanelExtras?: (ctx: WorkspaceSlotContext) => ReactNode;
}

export interface LiveGraphSyncBridge {
  /** Pushes a local graph change into the shared Y.Doc room. */
  pushLocalGraph(stackId: string, graph: Graph): void;
  /** Subscribes to remote peer graph updates from the shared Y.Doc room. */
  subscribeRemoteGraph(stackId: string, onGraph: (graph: Graph) => void): () => void;
  /** Updates local pointer cursor position in flow coordinates for peer awareness. */
  setCursor?(stackId: string, cursor: { x: number; y: number } | null): void;
  /** Publishes the local camera viewport so teammates can click "Follow" to match it. */
  setViewport?(stackId: string, viewport: { x: number; y: number; zoom: number }): void;
  /** Subscribes to "Follow peer" camera jumps triggered from the header presence bar. */
  subscribeFollowViewport?(
    stackId: string,
    onViewport: (viewport: { x: number; y: number; zoom: number }) => void,
  ): () => void;
  /** Returns the collaborative `Y.Text` for a project file path when in Cloud mode. */
  getFileText?(stackId: string, path: string): Y.Text | undefined;
}

export interface WorkspaceBackend {
  readonly mode: WorkspaceMode;
  readonly capabilities: WorkspaceCapabilities;
  readonly api: WorkspaceApi;
  /** Base URL of the server-side AI BYOK proxy (HttpOnly cookie + OpenRouter OAuth PKCE). */
  readonly aiProxyBaseUrl?: string;
  /**
   * Optional incremental OAuth escalation hook (Cloud mode) to request repository/workflow
   * permissions on demand when a user signed in with identity-only scopes.
   */
  readonly authorizeGitRepo?: (provider?: "github" | "gitlab") => Promise<void>;
  readonly slots?: CollabExtensionSlots;
  readonly liveSync?: LiveGraphSyncBridge;
  /**
   * Optional Node/SSR preview runtime factory (e.g. `RemoteSandboxRuntime` in Ezzo Cloud).
   * When provided, `Workbench` uses this instead of local StackBlitz WebContainers.
   */
  readonly createNodePreviewRuntime?: (ctx: {
    stackId: string;
    siteName: string;
  }) => Promise<PreviewRuntime> | PreviewRuntime;
}

/**
 * Default MIT local-first backend talking to `@ezzo-low/server` on `127.0.0.1`.
 * Zero account, zero paywalls, full solo functionality.
 */
export const LocalLoopbackBackend: WorkspaceBackend = {
  mode: "local",
  capabilities: {
    multiplayer: false,
    comments: false,
    proposals: false,
    challenges: false,
    voting: false,
    remotePreviews: false,
  },
  api: {
    ...api,
    watchRun,
  },
  aiProxyBaseUrl: "/api/ai",
};

const WorkspaceBackendContext = createContext<WorkspaceBackend>(LocalLoopbackBackend);

export function WorkspaceBackendProvider({
  backend = LocalLoopbackBackend,
  children,
}: {
  backend?: WorkspaceBackend;
  children: ReactNode;
}) {
  return (
    <WorkspaceBackendContext.Provider value={backend}>{children}</WorkspaceBackendContext.Provider>
  );
}

export function useWorkspaceBackend(): WorkspaceBackend {
  return useContext(WorkspaceBackendContext);
}
