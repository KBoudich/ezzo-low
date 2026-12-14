import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import {
  decodeFrame,
  encodeJsonFrame,
  encodeSyncFrame,
  FRAME_AWARENESS,
  FRAME_GOVERNANCE,
  type GovernanceEvent,
  SYNC_STEP_1,
  SYNC_STEP_2,
  SYNC_UPDATE,
} from "@ezzo-low/collab/protocol";
import { emptyGraph } from "@ezzo-low/graph";
import type { ServerWebSocket } from "bun";
import * as Y from "yjs";
import { createControlPlaneApp, type RoomBroadcaster } from "./app";
import { MemoryControlPlaneStore } from "./store";

interface WsData {
  roomId: string;
  clientId?: number;
}

/**
 * Zero-config local development server for Ezzo Cloud (`bun run dev:cloud`):
 * - In-memory `MemoryControlPlaneStore` (zero Neon Postgres setup required)
 * - Auto-provisions any `dev_*` user (`x-test-user`) and any opened stack ID
 * - Real multiplexed WebSocket rooms (`0x00` Yjs Sync, `0x01` Awareness, `0x02` Governance broadcasts)
 */
export async function startLocalCloudDevServer(port = Number(process.env.CLOUD_PORT ?? 8787)) {
  const keys = await generateRoomSigningKeyPair();
  const store = new MemoryControlPlaneStore();
  store.seedOrg(
    { id: "org_dev", slug: "local-dev", name: "Local Dev Org" },
    { plan: "team", status: "active", seatLimit: 50 },
  );

  // Auto-provision stacks and dev memberships on first access so any local stack works immediately
  const origGetStack = store.getStack.bind(store);
  store.getStack = async (stackId: string) => {
    const existing = await origGetStack(stackId);
    if (existing) return existing;
    const created = {
      id: stackId,
      orgId: "org_dev",
      workspaceId: "ws_dev",
      slug: stackId,
      name: stackId,
      protectedMain: false,
      headGraph: emptyGraph(stackId),
      githubPrMirrorEnabled: false,
    };
    store.seedStack(created);
    return created;
  };

  const origGetMembership = store.getMembership.bind(store);
  store.getMembership = async (orgId: string, userId: string) => {
    const existing = await origGetMembership(orgId, userId);
    if (existing) return existing;
    if (orgId === "org_dev") {
      const role = userId.includes("bob") ? "builder" : "architect";
      const created = { orgId, userId, role } as const;
      store.seedMembership(created);
      return created;
    }
    return null;
  };

  const docs = new Map<string, Y.Doc>();
  const socketsByRoom = new Map<string, Set<ServerWebSocket<WsData>>>();
  const awarenessByRoom = new Map<string, Map<number, Uint8Array>>();

  const roomAwareness = (roomId: string): Map<number, Uint8Array> => {
    let map = awarenessByRoom.get(roomId);
    if (!map) {
      map = new Map();
      awarenessByRoom.set(roomId, map);
    }
    return map;
  };

  const getDoc = (roomId: string): Y.Doc => {
    let doc = docs.get(roomId);
    if (!doc) {
      doc = new Y.Doc();
      docs.set(roomId, doc);
    }
    return doc;
  };

  const roomSockets = (roomId: string): Set<ServerWebSocket<WsData>> => {
    let set = socketsByRoom.get(roomId);
    if (!set) {
      set = new Set();
      socketsByRoom.set(roomId, set);
    }
    return set;
  };

  const broadcastToRoom = (
    roomId: string,
    frame: Uint8Array,
    exclude?: ServerWebSocket<WsData>,
  ) => {
    for (const peer of roomSockets(roomId)) {
      if (peer === exclude) continue;
      try {
        peer.send(frame);
      } catch {
        // Ignore closed sockets
      }
    }
  };

  const rooms: RoomBroadcaster = {
    async broadcast(roomId: string, event: GovernanceEvent) {
      // Broadcast to both the exact room and the base stack room so TeamSidebar always receives it
      const frame = encodeJsonFrame(FRAME_GOVERNANCE, event);
      broadcastToRoom(roomId, frame);
      const baseStackId = roomId.split(":")[0];
      if (baseStackId && baseStackId !== roomId) {
        broadcastToRoom(baseStackId, frame);
      }
    },
    async evict(roomId: string, _userId: string, reason: string) {
      for (const peer of roomSockets(roomId)) {
        peer.close(4003, reason);
      }
    },
  };

  const app = createControlPlaneApp({
    store,
    roomSigningKey: keys.privateKey,
    rooms,
    resolveActor: async (req) => {
      const devId = req.headers.get("x-test-user") ?? "dev_alice";
      const label = devId.replace(/^dev_/, "");
      const name = label.charAt(0).toUpperCase() + label.slice(1);
      return { userId: devId, name };
    },
  });

  const withCors = (req: Request, res: Response): Response => {
    const origin = req.headers.get("origin") ?? "http://localhost:5200";
    const headers = new Headers(res.headers);
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-credentials", "true");
    headers.set("access-control-allow-methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
    headers.set("access-control-allow-headers", "content-type,authorization,x-test-user");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  };

  const server = Bun.serve<WsData>({
    port,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (req.method === "OPTIONS") {
        return withCors(req, new Response(null, { status: 204 }));
      }
      const roomMatch = /^\/projects\/([^/]+)$/.exec(url.pathname);
      if (roomMatch?.[1]) {
        const roomId = decodeURIComponent(roomMatch[1]);
        if (srv.upgrade(req, { data: { roomId } })) {
          return undefined as unknown as Response;
        }
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const res = await app.fetch(req);
      return withCors(req, res);
    },
    websocket: {
      open(ws) {
        const { roomId } = ws.data;
        roomSockets(roomId).add(ws);
        const doc = getDoc(roomId);
        ws.send(encodeSyncFrame(SYNC_STEP_1, Y.encodeStateVector(doc)));
        for (const frame of roomAwareness(roomId).values()) {
          ws.send(frame);
        }
      },
      message(ws, message) {
        if (typeof message === "string") return;
        const raw = message instanceof Uint8Array ? message : new Uint8Array(message);
        const frame = decodeFrame(raw);
        const { roomId } = ws.data;
        const doc = getDoc(roomId);

        if (frame.type === "sync") {
          if (frame.syncType === SYNC_STEP_1) {
            ws.send(encodeSyncFrame(SYNC_STEP_2, Y.encodeStateAsUpdate(doc, frame.payload)));
            return;
          }
          if (
            (frame.syncType === SYNC_STEP_2 || frame.syncType === SYNC_UPDATE) &&
            frame.payload.byteLength > 0
          ) {
            Y.applyUpdate(doc, frame.payload);
            broadcastToRoom(roomId, encodeSyncFrame(SYNC_UPDATE, frame.payload), ws);
          }
          return;
        }
        if (frame.type === "awareness") {
          if (
            frame.message.kind === "update" &&
            typeof frame.message.state?.clientId === "number"
          ) {
            ws.data.clientId = frame.message.state.clientId;
            roomAwareness(roomId).set(frame.message.state.clientId, raw);
          } else if (frame.message.kind === "remove") {
            roomAwareness(roomId).delete(frame.message.clientId);
          }
          broadcastToRoom(roomId, raw, ws);
        }
      },
      close(ws) {
        const { roomId, clientId } = ws.data;
        roomSockets(roomId).delete(ws);
        if (typeof clientId === "number") {
          roomAwareness(roomId).delete(clientId);
          broadcastToRoom(
            roomId,
            encodeJsonFrame(FRAME_AWARENESS, { kind: "remove", clientId }),
            ws,
          );
        }
      },
    },
  });

  console.log(
    `[ezzo-cloud-dev] Control Plane + WS Rooms listening on http://127.0.0.1:${server.port}`,
  );
  return server;
}

if (import.meta.main) {
  await startLocalCloudDevServer();
}
