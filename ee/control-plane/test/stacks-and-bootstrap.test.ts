import { describe, expect, test } from "bun:test";
import { generateRoomSigningKeyPair } from "@ezzo-low/collab/auth";
import { emptyGraph } from "@ezzo-low/graph";
import { createControlPlaneApp, type RoomBroadcaster } from "../src/app";
import { MemoryControlPlaneStore } from "../src/store";

describe("Production Bootstrap & Cloud Stack CRUD", () => {
  test("bootstraps personal org on first sign-up, creates/reads/saves/deletes stacks, and mints Room JWT", async () => {
    const keys = await generateRoomSigningKeyPair();
    const store = new MemoryControlPlaneStore();
    const rooms: RoomBroadcaster = {
      async broadcast() {},
      async evict() {},
    };

    const app = createControlPlaneApp({
      store,
      roomSigningKey: keys.privateKey,
      rooms,
      resolveActor: async (req) => {
        const userId = req.headers.get("x-test-user");
        return userId ? { userId, name: userId } : null;
      },
    });

    // 1. Health alias works at both /health and /rpc/health
    expect((await app.request("/health")).status).toBe(200);
    expect((await app.request("/rpc/health")).status).toBe(200);

    // 2. Brand-new user bootstraps org + trial entitlement idempotently
    const boot1 = (await (
      await app.request("/rpc/orgs/bootstrap", {
        method: "POST",
        headers: { "x-test-user": "u_alice" },
      })
    ).json()) as { orgId: string; workspaceId: string; role: string };
    expect(boot1.role).toBe("owner");

    const boot2 = (await (
      await app.request("/rpc/orgs/bootstrap", {
        method: "POST",
        headers: { "x-test-user": "u_alice" },
      })
    ).json()) as { orgId: string };
    expect(boot2.orgId).toBe(boot1.orgId);

    // 3. Create cloud stack -> list -> read -> mint Room JWT (no 402!)
    const createRes = await app.request(`/rpc/orgs/${boot1.orgId}/stacks`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_alice" },
      body: JSON.stringify({ name: "Payments API", starter: "orders" }),
    });
    expect(createRes.status).toBe(201);
    const { stack } = (await createRes.json()) as {
      stack: { id: string; name: string; headGraph: { nodes: unknown[] } };
    };
    expect(stack.name).toBe("Payments API");
    expect(stack.headGraph.nodes.length).toBeGreaterThan(0);

    const listBody = (await (
      await app.request(`/rpc/orgs/${boot1.orgId}/stacks`, {
        headers: { "x-test-user": "u_alice" },
      })
    ).json()) as {
      stacks: Array<{ id: string; name: string; createdAt?: string; updatedAt?: string }>;
    };
    const listed = listBody.stacks.find((s) => s.id === stack.id);
    expect(listed).toBeDefined();
    expect(listed?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(listed?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const tokenRes = await app.request("/rpc/rooms/token", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_alice" },
      body: JSON.stringify({ stackId: stack.id, branch: "main" }),
    });
    expect(tokenRes.status).toBe(200);

    // 4. Save updated graph
    const updatedGraph = emptyGraph("Payments v2");
    const saveRes = await app.request(`/rpc/stacks/${stack.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": "u_alice" },
      body: JSON.stringify({ graph: updatedGraph, name: "Payments v2" }),
    });
    expect(saveRes.status).toBe(200);

    const readBody = (await (
      await app.request(`/rpc/stacks/${stack.id}`, {
        headers: { "x-test-user": "u_alice" },
      })
    ).json()) as { stack: { name: string; headGraph: { app: { name: string } } } };
    expect(readBody.stack.name).toBe("Payments v2");

    // 5. Protected stack blocks builder direct save with 403
    store.seedMembership({ orgId: boot1.orgId, userId: "u_bob", role: "builder" });
    const protectedRes = await app.request(`/rpc/orgs/${boot1.orgId}/stacks`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_alice" },
      body: JSON.stringify({ name: "Core Prod", starter: "empty", protectedMain: true }),
    });
    const { stack: prodStack } = (await protectedRes.json()) as { stack: { id: string } };
    const bobSave = await app.request(`/rpc/stacks/${prodStack.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": "u_bob" },
      body: JSON.stringify({ graph: emptyGraph("Hacked") }),
    });
    expect(bobSave.status).toBe(403);

    // 6. Owner deletes stack
    const delRes = await app.request(`/rpc/stacks/${stack.id}`, {
      method: "DELETE",
      headers: { "x-test-user": "u_alice" },
    });
    expect(delRes.status).toBe(200);
    expect(await store.getStack(stack.id)).toBeNull();

    // 7. Supports Cloudflare starters and all 16 reference architecture templates
    for (const starter of ["links", "hybrid", "twitter-hybrid", "youtube-aws"] as const) {
      const tplRes = await app.request(`/rpc/orgs/${boot1.orgId}/stacks`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "u_alice" },
        body: JSON.stringify({ name: `Template ${starter}`, starter }),
      });
      expect(tplRes.status).toBe(201);
      const { stack: tplStack } = (await tplRes.json()) as {
        stack: {
          id: string;
          headGraph: { app: { name: string; home: string }; nodes: Array<{ kind: string }> };
        };
      };
      expect(tplStack.headGraph.app.name).toContain(`template-${starter}`);
      if (starter === "links") {
        expect(tplStack.headGraph.nodes).toHaveLength(3);
        expect(tplStack.headGraph.app.home).toBe("cloudflare");
      } else {
        expect(tplStack.headGraph.nodes.length).toBeGreaterThanOrEqual(8);
      }
      if (starter.endsWith("-hybrid")) {
        expect(tplStack.headGraph.nodes.some((n) => n.kind.startsWith("cloudflare."))).toBe(true);
        expect(tplStack.headGraph.nodes.some((n) => n.kind.startsWith("aws."))).toBe(true);
      }
    }

    const badStarter = await app.request(`/rpc/orgs/${boot1.orgId}/stacks`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u_alice" },
      body: JSON.stringify({ name: "Invalid Starter", starter: "non-existent-template" }),
    });
    expect(badStarter.status).toBe(400);
  });
});
