import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalize } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { projectFiles } from "@ezzo-low/sync";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import * as Y from "yjs";
import {
  type ConnectionStatus,
  connectProject,
  fileText,
  loadFiles,
  loadGraph,
  moveNode,
  readFiles,
  readGraph,
  setNodeProp,
} from "../src/index";

let cachedWorkerScript: string | null = null;

async function bundleWorker(): Promise<string> {
  if (cachedWorkerScript) return cachedWorkerScript;
  const result = await build({
    entryPoints: [join(import.meta.dir, "../src/worker.ts")],
    bundle: true,
    format: "esm",
    target: "es2022",
    write: false,
  });
  const code = result.outputFiles[0]?.text;
  if (!code) throw new Error("Failed to bundle collab worker");
  cachedWorkerScript = code;
  return code;
}

async function startRuntime(persistDir: string): Promise<{ mf: Miniflare; url: string }> {
  const script = await bundleWorker();
  const mf = new Miniflare({
    modules: true,
    script,
    compatibilityDate: "2025-01-01",
    durableObjects: {
      PROJECT_ROOMS: "ProjectRoom",
    },
    durableObjectsPersist: persistDir,
  });
  const readyUrl = await mf.ready;
  return { mf, url: readyUrl.toString() };
}

async function waitFor<T>(
  fn: () => T | Promise<T>,
  predicate: (val: T) => boolean,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastVal = await fn();
  while (!predicate(lastVal)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
    }
    await new Promise((r) => setTimeout(r, 15));
    lastVal = await fn();
  }
  return lastVal;
}

describe("shared document layout (src/doc.ts)", () => {
  test("lossless round-trip for the sample graph and its project files", () => {
    const doc = new Y.Doc();
    loadGraph(doc, sample);
    expect(readGraph(doc)).toEqual(sample);

    const initialFiles = projectFiles(sample);
    loadFiles(doc, initialFiles);
    expect(readFiles(doc)).toEqual(initialFiles);

    // Syncing into a second Y.Doc preserves the graph and files losslessly
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    expect(readGraph(copy)).toEqual(sample);
    expect(readFiles(copy)).toEqual(initialFiles);
  });

  test("preserves optional node fields (varName and custom source)", () => {
    const doc = new Y.Doc();
    const withCustom = {
      ...sample,
      nodes: [
        ...sample.nodes,
        {
          id: "n9",
          kind: "custom",
          name: "CustomBlock",
          varName: "customBlockVar",
          props: {},
          position: { x: 100, y: 400 },
          managed: false,
          source: "const customBlockVar = 42;",
        },
      ],
    };
    loadGraph(doc, withCustom);
    expect(readGraph(doc)).toEqual(withCustom);
  });

  test("concurrent full-graph loadGraph edits to different components merge without clobbering", () => {
    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();
    loadGraph(doc1, sample);
    Y.applyUpdate(doc2, Y.encodeStateAsUpdate(doc1));

    // Client 1 moves n1 via loadGraph
    const g1 = readGraph(doc1);
    g1.nodes = g1.nodes.map((n) => (n.id === "n1" ? { ...n, position: { x: 50, y: 60 } } : n));
    loadGraph(doc1, g1);

    // Client 2 updates n2's timeout prop via loadGraph before seeing Client 1's update
    const g2 = readGraph(doc2);
    g2.nodes = g2.nodes.map((n) =>
      n.id === "n2" ? { ...n, props: { ...n.props, timeout: "30 seconds" } } : n,
    );
    loadGraph(doc2, g2);

    // Exchange updates
    const u1 = Y.encodeStateAsUpdate(doc1);
    const u2 = Y.encodeStateAsUpdate(doc2);
    Y.applyUpdate(doc1, u2);
    Y.applyUpdate(doc2, u1);

    expect(normalize(readGraph(doc1))).toEqual(normalize(readGraph(doc2)));
    const merged = readGraph(doc1);
    expect(merged.nodes.find((n) => n.id === "n1")?.position).toEqual({ x: 50, y: 60 });
    expect(merged.nodes.find((n) => n.id === "n2")?.props.timeout).toBe("30 seconds");
  });
});

describe("ProjectRoom Durable Object collaboration", () => {
  test("two clients converge after concurrent edits, a late joiner gets full state, and state survives DO eviction and restart", async () => {
    const persistDir = await mkdtemp(join(tmpdir(), "ezzo-collab-test-"));
    let mf: Miniflare | null = null;

    try {
      const started = await startRuntime(persistDir);
      mf = started.mf;
      const url = started.url;
      const projectId = "orders-demo";

      const client1 = connectProject(url, projectId);
      const client2 = connectProject(url, projectId);

      await Promise.all([client1.synced, client2.synced]);
      expect(client1.status).toBe("connected");
      expect(client2.status).toBe("connected");

      // Seed the room from client1 with the sample graph and generated project files
      const initialFiles = projectFiles(sample);
      const targetFile = "packages/functions/src/create-order.ts";
      loadGraph(client1.doc, sample);
      loadFiles(client1.doc, initialFiles);

      // Wait for client2 to receive the seeded project
      await waitFor(
        () => ({
          nodes: readGraph(client2.doc).nodes.length,
          files: Object.keys(readFiles(client2.doc)).length,
        }),
        (s) => s.nodes === sample.nodes.length && s.files === Object.keys(initialFiles).length,
      );
      expect(readGraph(client2.doc)).toEqual(sample);
      expect(readFiles(client2.doc)).toEqual(initialFiles);

      // Verify persisted document size in DO storage for the seeded sample project
      const initialStatsRes = await fetch(new URL(`/projects/${projectId}/stats`, url));
      const initialStats = (await initialStatsRes.json()) as {
        encodedBytes: number;
        storedBytes: number;
        connections: number;
      };
      expect(initialStats.storedBytes).toBeGreaterThan(8000);
      expect(initialStats.storedBytes).toBeLessThan(12000);
      expect(initialStats.connections).toBe(2);

      // Concurrent edits:
      // - client1 moves node n1 and prepends a header comment to create-order.ts
      // - client2 changes a prop on node n2 and appends a footer comment to create-order.ts
      const headerEdit = "// header added by client 1\n";
      const footerEdit = "// footer added by client 2\n";

      moveNode(client1.doc, "n1", { x: 120, y: -40 });
      fileText(client1.doc, targetFile).insert(0, headerEdit);

      setNodeProp(client2.doc, "n2", "memory", "1024 MB");
      const text2 = fileText(client2.doc, targetFile);
      text2.insert(text2.length, footerEdit);

      const expectedFileContent = `${headerEdit}${initialFiles[targetFile]}${footerEdit}`;

      await waitFor(
        () => ({
          g1: readGraph(client1.doc),
          g2: readGraph(client2.doc),
          f1: readFiles(client1.doc)[targetFile],
          f2: readFiles(client2.doc)[targetFile],
        }),
        ({ g1, g2, f1, f2 }) => {
          const n1On2 = g2.nodes.find((n) => n.id === "n1");
          const n2On1 = g1.nodes.find((n) => n.id === "n2");
          return (
            n1On2?.position.x === 120 &&
            n1On2?.position.y === -40 &&
            n2On1?.props.memory === "1024 MB" &&
            f1 === expectedFileContent &&
            f2 === expectedFileContent
          );
        },
      );

      expect(normalize(readGraph(client1.doc))).toEqual(normalize(readGraph(client2.doc)));
      expect(readFiles(client1.doc)).toEqual(readFiles(client2.doc));

      // A late joiner connects and receives the full converged state
      const client3 = connectProject(url, projectId);
      await client3.synced;
      await waitFor(
        () => readFiles(client3.doc)[targetFile],
        (content) => content === expectedFileContent,
      );

      const convergedGraph = readGraph(client1.doc);
      const convergedFiles = readFiles(client1.doc);
      expect(normalize(readGraph(client3.doc))).toEqual(normalize(convergedGraph));
      expect(readFiles(client3.doc)).toEqual(convergedFiles);

      // Cleanly disconnect existing clients before shutting down the runtime (evicting the DO)
      client1.disconnect();
      client2.disconnect();
      client3.disconnect();
      expect(client1.status).toBe("disconnected");

      // Evict the Durable Object by disposing the runtime completely and starting a fresh
      // Miniflare instance against the same persisted Durable Object storage directory
      await mf.dispose();
      mf = null;

      const restarted = await startRuntime(persistDir);
      mf = restarted.mf;

      const afterRestart = connectProject(restarted.url, projectId);
      await afterRestart.synced;
      await waitFor(
        () => readFiles(afterRestart.doc)[targetFile],
        (content) => content === expectedFileContent,
      );

      expect(normalize(readGraph(afterRestart.doc))).toEqual(normalize(convergedGraph));
      expect(readFiles(afterRestart.doc)).toEqual(convergedFiles);

      afterRestart.disconnect();
    } finally {
      if (mf) await mf.dispose();
      await rm(persistDir, { recursive: true, force: true });
    }
  });

  test("client automatically reconnects and syncs after connection drop / DO reload, and rooms are isolated by projectId", async () => {
    const persistDir = await mkdtemp(join(tmpdir(), "ezzo-collab-reconnect-"));
    let mf: Miniflare | null = null;

    try {
      const started = await startRuntime(persistDir);
      mf = started.mf;
      const url = started.url;
      const projectId = "reconnect-room";

      const statuses: ConnectionStatus[] = [];
      const client = connectProject(url, projectId, { reconnectDelayMs: 30 });
      client.onStatusChange((s) => statuses.push(s));

      await client.synced;
      loadGraph(client.doc, sample);

      // Wait for DO storage to persist the sample graph
      await waitFor(
        async () => {
          const res = await fetch(new URL(`/projects/${projectId}/stats`, url));
          const stats = (await res.json()) as { storedBytes: number };
          return stats.storedBytes;
        },
        (storedBytes) => storedBytes > 0,
      );

      // Verify another room on the same Worker is isolated
      const otherRoom = connectProject(url, "other-project");
      await otherRoom.synced;
      expect(readGraph(otherRoom.doc).nodes).toHaveLength(0);
      otherRoom.disconnect();

      // Force a reconnect cycle and verify status transitions and state survival
      client.reconnect();
      await waitFor(
        () => client.status,
        (s) => s === "connected",
      );
      expect(statuses).toContain("disconnected");
      expect(statuses).toContain("connecting");
      expect(statuses).toContain("connected");

      // Edit after reconnecting and verify a peer sees the update
      moveNode(client.doc, "n3", { x: 999, y: 888 });
      const peer = connectProject(url, projectId);
      await peer.synced;
      await waitFor(
        () => readGraph(peer.doc).nodes.find((n) => n.id === "n3")?.position.x,
        (x) => x === 999,
      );

      client.disconnect();
      peer.disconnect();
    } finally {
      if (mf) await mf.dispose();
      await rm(persistDir, { recursive: true, force: true });
    }
  });
});
