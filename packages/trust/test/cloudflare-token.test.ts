import { describe, expect, test } from "bun:test";
import { emptyGraph } from "@ezzo-low/graph";
import { sampleCloudflare } from "@ezzo-low/graph/sample";
import { createStarterGraph } from "@ezzo-low/graph/templates";
import { cloudflareTokenPlan } from "../src/cloudflare-token";

describe("cloudflareTokenPlan (graph-derived least-privilege permissions)", () => {
  test("derives exact permissions for Cloudflare-home Links starter including R2 state", () => {
    const plan = cloudflareTokenPlan(sampleCloudflare, { stackName: "Links App" });
    const keys = plan.permissions.map((p) => `${p.key}:${p.type}`);
    expect(keys).toContain("workers_r2:edit");
    expect(keys).toContain("workers_scripts:edit");
    expect(keys).toContain("workers_kv_storage:edit");
    expect(keys).toContain("account_settings:read");
    expect(keys).not.toContain("d1:edit");
    expect(keys).not.toContain("queues:edit");
    expect(keys).not.toContain("dns:edit");

    expect(plan.userTokenUrl).toStartWith(
      "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=",
    );
    expect(plan.accountTokenUrl).toStartWith("https://dash.cloudflare.com/?to=");
    const parsed = JSON.parse(
      new URL(plan.userTokenUrl).searchParams.get("permissionGroupKeys") ?? "[]",
    ) as Array<{ key: string; type: string }>;
    expect(parsed.map((p) => `${p.key}:${p.type}`)).toEqual(keys);

    const scoped = cloudflareTokenPlan(sampleCloudflare, {
      stackName: "Links App",
      accountId: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
    });
    expect(scoped.userTokenUrl).toContain("accountId=a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4");
    expect(scoped.accountTokenUrl).toStartWith(
      "https://dash.cloudflare.com/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4/api-tokens?permissionGroupKeys=",
    );
  });

  test("derives exact permissions for Hybrid WhatsApp template without requesting unused D1/KV/DNS", () => {
    const graph = createStarterGraph("whatsapp-hybrid", "wa-hybrid");
    const plan = cloudflareTokenPlan(graph, { stackName: "WhatsApp Hybrid" });
    const keys = plan.permissions.map((p) => `${p.key}:${p.type}`);
    expect(keys).toContain("workers_scripts:edit");
    expect(keys).toContain("workers_r2:edit");
    expect(keys).toContain("queues:edit");
    expect(keys).toContain("account_settings:read");
    expect(keys).not.toContain("workers_kv_storage:edit");
    expect(keys).not.toContain("d1:edit");
    expect(keys).not.toContain("dns:edit");
  });

  test("adds DNS, Zone Read, and Workers Routes only when a custom domain is configured", () => {
    const graph = emptyGraph("custom-domain");
    graph.nodes.push({
      id: "w1",
      kind: "cloudflare.Worker",
      name: "EdgeApi",
      props: { handler: "src/edge.ts", domain: "api.example.com" },
      position: { x: 0, y: 0 },
      managed: true,
    });
    const plan = cloudflareTokenPlan(graph);
    const keys = plan.permissions.map((p) => `${p.key}:${p.type}`);
    expect(keys).toContain("workers_routes:edit");
    expect(keys).toContain("dns:edit");
    expect(keys).toContain("zone:read");
  });
});
