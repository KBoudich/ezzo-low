import { describe, expect, test } from "bun:test";
import { collabNodeId, type Graph, normalize } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import * as Y from "yjs";
import {
  createGraphUndoManager,
  decodeFrame,
  encodeJsonFrame,
  encodeSyncFrame,
  FRAME_AWARENESS,
  FRAME_CONTROL,
  FRAME_GOVERNANCE,
  FRAME_SYNC,
  fileText,
  generateRoomSigningKeyPair,
  importRoomPrivateKey,
  importRoomPublicKey,
  LOCAL_ORIGIN,
  loadFiles,
  loadGraph,
  moveNode,
  patchYText,
  readFiles,
  readGraph,
  SYNC_STEP_1,
  SYNC_UPDATE,
  setNodeProp,
  signRoomToken,
  verifyRoomToken,
} from "../src/index";
import { ProjectRoom } from "../src/worker";

describe("collision-free collaborative node IDs", () => {
  test("collabNodeId mints unique n_<8-base36> IDs without colliding with existing nodes", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = collabNodeId(sample);
      expect(id).toMatch(/^n_[0-9a-z]{8}$/);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
  });
});

describe("full @ezzo-low/graph CRDT parity", () => {
  const richGraph: Graph = {
    ...sample,
    app: {
      name: "hybrid-orders",
      region: "us-east-1",
      home: "cloudflare",
      clouds: ["aws", "cloudflare"],
    },
    nodes: [
      ...sample.nodes,
      {
        id: "n_linkable1",
        kind: "pulumi:aws:s3/bucket:Bucket",
        name: "ReportsBucket",
        props: { bucket: "reports-bucket" },
        position: { x: 420, y: 260 },
        managed: true,
        link: {
          outputs: ["arn", "bucket"],
          include: '[{ actions: ["s3:GetObject"], resources: [reportsBucket.arn] }]',
        },
      },
    ],
    diagram: {
      title: "Orders Pipeline",
      shapes: [
        {
          id: "grp1",
          type: "group",
          label: "Ingestion",
          position: { x: 0, y: 0 },
          size: { width: 400, height: 300 },
          tone: "public",
        },
        {
          id: "note1",
          type: "note",
          label: "Review DLQ retention",
          position: { x: 450, y: 20 },
          size: { width: 180, height: 90 },
        },
      ],
      members: { n1: "grp1" },
      steps: { [sample.edges[0]!.id]: 1 },
    },
    finops: {
      preset: "growth",
      includeFreeTier: true,
      monthlyBudgetUsd: 500,
      overrides: {
        n2: { monthlyRequests: 2_500_000, avgDurationMs: 120 },
      },
    },
    security: {
      waivers: [
        {
          target: "n1",
          code: "public-route",
          about: "aws.ApiGatewayV2 OrdersApi",
          category: "webhook-signed",
          reason: "Stripe HMAC verified in handler",
        },
      ],
    },
  };

  test("losslessly round-trips app.home, app.clouds, node.link, diagram, finops, and security", () => {
    const doc = new Y.Doc();
    loadGraph(doc, richGraph);
    expect(normalize(readGraph(doc))).toEqual(normalize(richGraph));

    const replica = new Y.Doc();
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(doc));
    expect(normalize(readGraph(replica))).toEqual(normalize(richGraph));
  });

  test("concurrent diagram shape additions and finops overrides merge without clobbering", () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    loadGraph(docA, richGraph);
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

    // Peer A adds a new note shape
    const gA = readGraph(docA);
    gA.diagram = {
      ...gA.diagram!,
      shapes: [
        ...gA.diagram!.shapes,
        {
          id: "note2",
          type: "note",
          label: "Peer A note",
          position: { x: 10, y: 10 },
          size: { width: 120, height: 60 },
        },
      ],
    };
    loadGraph(docA, gA);

    // Peer B adds a FinOps override on n3
    const gB = readGraph(docB);
    gB.finops = {
      ...gB.finops!,
      overrides: {
        ...gB.finops!.overrides,
        n3: { storageGb: 250 },
      },
    };
    loadGraph(docB, gB);

    // Exchange updates
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

    expect(normalize(readGraph(docA))).toEqual(normalize(readGraph(docB)));
    const merged = readGraph(docA);
    expect(merged.diagram?.shapes.some((s) => s.id === "note2")).toBe(true);
    expect(merged.finops?.overrides.n2?.monthlyRequests).toBe(2_500_000);
    expect(merged.finops?.overrides.n3?.storageGb).toBe(250);
  });
});

describe("scoped local undo and minimal Y.Text patching", () => {
  test("createGraphUndoManager undoes only local edits, never remote peer edits", () => {
    const localDoc = new Y.Doc();
    const remoteDoc = new Y.Doc();
    loadGraph(localDoc, sample, "seed");
    Y.applyUpdate(remoteDoc, Y.encodeStateAsUpdate(localDoc), "remote");

    const undo = createGraphUndoManager(localDoc, LOCAL_ORIGIN);

    // Local user moves n1
    moveNode(localDoc, "n1", { x: 777, y: 888 }, LOCAL_ORIGIN);

    // Remote user updates n2 memory
    setNodeProp(remoteDoc, "n2", "memory", "2048 MB", LOCAL_ORIGIN);
    Y.applyUpdate(localDoc, Y.encodeStateAsUpdate(remoteDoc), "remote");

    // Local undo reverts n1 position but preserves remote user's n2 memory
    undo.undo();
    const afterUndo = readGraph(localDoc);
    const origN1 = sample.nodes.find((n) => n.id === "n1")!;
    expect(afterUndo.nodes.find((n) => n.id === "n1")?.position).toEqual(origN1.position);
    expect(afterUndo.nodes.find((n) => n.id === "n2")?.props.memory).toBe("2048 MB");
    undo.destroy();
  });

  test("patchYText preserves Y.RelativePosition anchors when lines above are edited", () => {
    const doc = new Y.Doc();
    loadFiles(doc, { "app.ts": "line1\nline2\nconst anchorTarget = 42;\nline4\n" });

    const ytext = fileText(doc, "app.ts");
    const targetOffset = ytext.toString().indexOf("anchorTarget");
    const relPos = Y.createRelativePositionFromTypeIndex(ytext, targetOffset);

    // Insert a comment at the top via loadFiles (minimal splice)
    loadFiles(doc, {
      "app.ts": "// header comment\nline1\nline2\nconst anchorTarget = 42;\nline4\n",
    });

    const absPos = Y.createAbsolutePositionFromRelativePosition(relPos, doc);
    expect(absPos).not.toBeNull();
    const updated = readFiles(doc)["app.ts"]!;
    expect(updated.slice(absPos!.index, absPos!.index + "anchorTarget".length)).toBe(
      "anchorTarget",
    );

    // Direct patchYText helper on middle edit
    patchYText(ytext, "// header comment\nline1\nline2-edited\nconst anchorTarget = 42;\nline4\n");
    const absPos2 = Y.createAbsolutePositionFromRelativePosition(relPos, doc);
    expect(ytext.toString().slice(absPos2!.index, absPos2!.index + "anchorTarget".length)).toBe(
      "anchorTarget",
    );
  });
});

describe("multiplexed wire protocol and Ed25519 Room JWT auth", () => {
  test("encodes and decodes sync, awareness, governance, and control frames", () => {
    const syncFrame = encodeSyncFrame(SYNC_STEP_1, new Uint8Array([1, 2, 3]));
    const decodedSync = decodeFrame(syncFrame);
    expect(decodedSync.type).toBe("sync");
    if (decodedSync.type === "sync") {
      expect(decodedSync.syncType).toBe(SYNC_STEP_1);
      expect(Array.from(decodedSync.payload)).toEqual([1, 2, 3]);
    }

    const updateFrame = encodeSyncFrame(SYNC_UPDATE, new Uint8Array([9, 8]));
    expect(decodeFrame(updateFrame).type).toBe("sync");

    const awFrame = encodeJsonFrame(FRAME_AWARENESS, {
      kind: "update",
      state: { clientId: 42, name: "Alice", cursor: { x: 10, y: 20 }, ts: 123 },
    });
    const decodedAw = decodeFrame(awFrame);
    expect(decodedAw.type).toBe("awareness");

    const govFrame = encodeJsonFrame(FRAME_GOVERNANCE, {
      type: "challenge.created",
      payload: { id: "ch_1", severity: "blocking" },
      ts: 456,
    });
    const decodedGov = decodeFrame(govFrame);
    expect(decodedGov.type).toBe("governance");
    if (decodedGov.type === "governance") {
      expect(decodedGov.event.type).toBe("challenge.created");
    }

    const ctrlFrame = encodeJsonFrame(FRAME_CONTROL, { type: "evicted", reason: "Role removed" });
    const decodedCtrl = decodeFrame(ctrlFrame);
    expect(decodedCtrl.type).toBe("control");
    expect(FRAME_SYNC).toBe(0);
  });

  test("signs and verifies Ed25519 Room JWTs, rejecting expired, wrong-room, or tampered tokens", async () => {
    const keys = await generateRoomSigningKeyPair();
    const pub = await importRoomPublicKey(keys.publicKeyBase64Url);
    const priv = await importRoomPrivateKey(keys.privateKeyBase64Url);

    const now = Math.floor(Date.now() / 1000);
    const token = await signRoomToken(
      {
        sub: "user_123",
        name: "Alice",
        color: "#2563eb",
        orgId: "org_1",
        roomId: "stack_abc",
        role: "editor",
        exp: now + 300,
      },
      priv,
    );

    const valid = await verifyRoomToken(token, pub, "stack_abc", now);
    expect(valid?.sub).toBe("user_123");
    expect(valid?.role).toBe("editor");

    // Wrong room rejected
    expect(await verifyRoomToken(token, pub, "stack_other", now)).toBeNull();
    // Expired token rejected
    expect(await verifyRoomToken(token, pub, "stack_abc", now + 301)).toBeNull();
    // Tampered token rejected
    const tampered = `${token.slice(0, -4)}AAAA`;
    expect(await verifyRoomToken(tampered, pub, "stack_abc", now)).toBeNull();
  });
});

describe("ProjectRoom security invariants & WAL compaction (unit harness)", () => {
  function createMockStorage() {
    const store = new Map<string, unknown>();
    let alarmAt: number | null = null;
    const storage = {
      async get<T>(key: string) {
        return store.get(key) as T | undefined;
      },
      async put(keyOrEntries: string | Record<string, unknown>, value?: unknown) {
        if (typeof keyOrEntries === "string") {
          store.set(keyOrEntries, value);
        } else {
          for (const [k, v] of Object.entries(keyOrEntries)) store.set(k, v);
        }
      },
      async delete(keyOrKeys: string | string[]) {
        if (typeof keyOrKeys === "string") return store.delete(keyOrKeys);
        let count = 0;
        for (const k of keyOrKeys) if (store.delete(k)) count++;
        return count;
      },
      async deleteAll() {
        store.clear();
      },
      async list<T>(opts?: { prefix?: string; limit?: number }) {
        const out = new Map<string, T>();
        for (const [k, v] of Array.from(store.entries()).sort(([a], [b]) => a.localeCompare(b))) {
          if (opts?.prefix && !k.startsWith(opts.prefix)) continue;
          out.set(k, v as T);
          if (opts?.limit && out.size >= opts.limit) break;
        }
        return out;
      },
      async setAlarm(time: number | Date) {
        alarmAt = typeof time === "number" ? time : time.getTime();
      },
      async getAlarm() {
        return alarmAt;
      },
      async deleteAlarm() {
        alarmAt = null;
      },
    } as DurableObjectStorage;
    return { storage, store, getAlarm: () => alarmAt };
  }

  function createMockSocket(attachment: unknown) {
    let saved = attachment;
    const sent: Uint8Array[] = [];
    let closed: { code: number; reason: string } | null = null;
    const ws = {
      send(data: Uint8Array | ArrayBuffer | string) {
        if (data instanceof Uint8Array) sent.push(data);
        else if (data instanceof ArrayBuffer) sent.push(new Uint8Array(data));
      },
      close(code = 1000, reason = "") {
        closed = { code, reason };
      },
      serializeAttachment(val: unknown) {
        saved = val;
      },
      deserializeAttachment() {
        return saved;
      },
    } as unknown as WebSocket;
    return { ws, sent, getClosed: () => closed };
  }

  test("blocks viewer writes, drops client-forged 0x02 governance frames, broadcasts server events, evicts users, and compacts WAL", async () => {
    const { storage, store } = createMockStorage();
    const sockets: WebSocket[] = [];
    const ctx: DurableObjectState = {
      id: { toString: () => "room-1", equals: () => false },
      storage,
      blockConcurrencyWhile: async (fn) => fn(),
      acceptWebSocket: (ws) => {
        sockets.push(ws);
      },
      getWebSockets: () => sockets,
    };
    const room = new ProjectRoom(ctx, {
      PROJECT_ROOMS: {} as DurableObjectNamespace,
      INTERNAL_API_SECRET: "top-secret",
    });

    const editor = createMockSocket({
      userId: "u_editor",
      name: "Alice",
      role: "editor",
      tokenExp: 0,
    });
    const viewer = createMockSocket({
      userId: "u_viewer",
      name: "Bob",
      role: "viewer",
      tokenExp: 0,
    });
    sockets.push(editor.ws, viewer.ws);

    // 1. Editor applies a valid graph update -> accepted, written to WAL, broadcast to viewer
    const seedDoc = new Y.Doc();
    loadGraph(seedDoc, sample);
    const seedUpdate = Y.encodeStateAsUpdate(seedDoc);
    await room.webSocketMessage(
      editor.ws,
      encodeSyncFrame(SYNC_UPDATE, seedUpdate).buffer as ArrayBuffer,
    );
    expect(viewer.sent.length).toBe(1);
    expect(decodeFrame(viewer.sent[0]!).type).toBe("sync");
    expect(Array.from(store.keys()).some((k) => k.startsWith("wal:"))).toBe(true);

    // 2. Viewer tries to mutate the doc -> silently dropped (no broadcast to editor, no WAL entry)
    const rogueDoc = new Y.Doc();
    Y.applyUpdate(rogueDoc, seedUpdate);
    moveNode(rogueDoc, "n1", { x: -9999, y: -9999 });
    const rogueUpdate = Y.encodeStateAsUpdate(rogueDoc, Y.encodeStateVector(seedDoc));
    const walBefore = Array.from(store.keys()).filter((k) => k.startsWith("wal:")).length;
    await room.webSocketMessage(
      viewer.ws,
      encodeSyncFrame(SYNC_UPDATE, rogueUpdate).buffer as ArrayBuffer,
    );
    expect(editor.sent.length).toBe(0);
    expect(Array.from(store.keys()).filter((k) => k.startsWith("wal:")).length).toBe(walBefore);

    // 3. Editor tries to forge a 0x02 governance vote frame -> strictly dropped
    const forgedGov = encodeJsonFrame(FRAME_GOVERNANCE, {
      type: "vote.cast",
      payload: { decision: "approve" },
      ts: Date.now(),
    });
    const viewerCountBefore = viewer.sent.length;
    await room.webSocketMessage(editor.ws, forgedGov.buffer as ArrayBuffer);
    expect(viewer.sent.length).toBe(viewerCountBefore);

    // 4. Control Plane broadcasts an authentic 0x02 governance event -> delivered to all peers
    const forbidden = await room.fetch(
      new Request("https://room/projects/demo/broadcast", {
        method: "POST",
        body: JSON.stringify({ type: "challenge.created", payload: { id: "c1" } }),
      }),
    );
    expect(forbidden.status).toBe(403);

    const ok = await room.fetch(
      new Request("https://room/projects/demo/broadcast", {
        method: "POST",
        headers: { "x-ezzo-internal-secret": "top-secret" },
        body: JSON.stringify({ type: "challenge.created", payload: { id: "c1" } }),
      }),
    );
    expect(ok.status).toBe(200);
    expect(decodeFrame(editor.sent.at(-1)!).type).toBe("governance");
    expect(decodeFrame(viewer.sent.at(-1)!).type).toBe("governance");

    // 5. Compaction clears WAL into chunked snapshot
    const compactRes = await room.fetch(
      new Request("https://room/projects/demo/compact", {
        method: "POST",
        headers: { "x-ezzo-internal-secret": "top-secret" },
      }),
    );
    const compactBody = (await compactRes.json()) as {
      ok: boolean;
      clearedWalEntries: number;
      snapshotBytes: number;
    };
    expect(compactBody.ok).toBe(true);
    expect(compactBody.clearedWalEntries).toBe(1);
    expect(compactBody.snapshotBytes).toBeGreaterThan(0);
    expect(Array.from(store.keys()).filter((k) => k.startsWith("wal:"))).toHaveLength(0);
    expect(store.has("snap:meta")).toBe(true);

    // 6. Control Plane evicts viewer -> receives 0x03 control frame and closes with 4003
    const evictRes = await room.fetch(
      new Request("https://room/projects/demo/evict", {
        method: "POST",
        headers: { "x-ezzo-internal-secret": "top-secret" },
        body: JSON.stringify({ userId: "u_viewer", reason: "Removed from org" }),
      }),
    );
    expect(((await evictRes.json()) as { evicted: number }).evicted).toBe(1);
    expect(decodeFrame(viewer.sent.at(-1)!).type).toBe("control");
    expect(viewer.getClosed()?.code).toBe(4003);
    expect(editor.getClosed()).toBeNull();
  });
});
