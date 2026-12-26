import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimateStack } from "@ezzo-low/finops";
import { REFERENCE_TEMPLATES } from "@ezzo-low/graph/templates";
import { createStackStore, isSafeProjectPath, STARTERS } from "../src/stacks";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ezzo-stacks-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("creating and reading stacks", () => {
  test("creates a stack as a real SST project folder on disk", async () => {
    const store = createStackStore(home);
    const meta = await store.create("My Orders API", "sample");
    expect(meta.id).toMatch(/^my-orders-api-[0-9a-f]{4}$/);
    const dir = store.projectDir(meta.id);
    for (const file of [
      "sst.config.ts",
      "infra/app.ts",
      "lowcode/app.graph.json",
      "package.json",
    ]) {
      expect(existsSync(join(dir, file))).toBe(true);
    }
  });

  test("uses the stack id as the SST app name so two stacks never share deployed state", async () => {
    const store = createStackStore(home);
    const a = await store.create("Same name", "sample");
    const b = await store.create("Same name", "sample");
    expect(a.id).not.toBe(b.id);
    expect((await store.read(a.id)).graph.app.name).toBe(a.id);
    expect(await readFile(join(store.projectDir(b.id), "sst.config.ts"), "utf8")).toContain(
      `name: "${b.id}"`,
    );
  });

  test("starts an empty stack with no components", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Blank");
    expect((await store.read(meta.id)).graph.nodes).toEqual([]);
  });

  test("lists stacks with the most recently changed first", async () => {
    const store = createStackStore(home);
    const first = await store.create("First");
    await Bun.sleep(5);
    const second = await store.create("Second");
    expect((await store.list()).map((s) => s.id)).toEqual([second.id, first.id]);
  });

  test("lists nothing when no stack was ever created", async () => {
    expect(await createStackStore(home).list()).toEqual([]);
  });

  test("rejects an empty or overlong name", async () => {
    const store = createStackStore(home);
    await expect(store.create("   ")).rejects.toThrow("Name must be");
    await expect(store.create("x".repeat(61))).rejects.toThrow("Name must be");
  });

  test("creates stacks from all 16 reference architecture templates with full FinOps node pricing", async () => {
    expect(STARTERS).toContain("whatsapp-hybrid");
    expect(STARTERS).toContain("shopify-aws");

    const store = createStackStore(home);
    for (const tpl of REFERENCE_TEMPLATES) {
      const meta = await store.create(tpl.name, tpl.id);
      const read = await store.read(meta.id);
      expect(read.graph.app.name).toBe(meta.id);
      expect(read.graph.nodes.length).toBeGreaterThanOrEqual(7);
      expect(read.code).toContain("export const ");

      const estimate = estimateStack(read.graph);
      expect(estimate.coverage.unestimated).toBe(0);
      expect(estimate.totalMonthlyUsd.expected).toBeGreaterThan(0);
    }
  });
});

describe("saving a stack", () => {
  test("writes the infra code, handler stubs and the graph, and reads them back", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders", "sample");
    const before = await store.read(meta.id);
    const graph = structuredClone(before.graph);
    const fn = graph.nodes.find((n) => n.name === "CreateOrder");
    if (fn) fn.props.memory = "1024 MB";
    const code = before.code.replace('memory: "512 MB"', 'memory: "1024 MB"');
    await store.write(meta.id, { graph, code, userFiles: before.userFiles });
    const after = await store.read(meta.id);
    expect(after.code).toContain('memory: "1024 MB"');
    expect(after.graph.nodes.find((n) => n.name === "CreateOrder")?.props.memory).toBe("1024 MB");
    expect(after.userFiles["packages/functions/src/create-order.ts"]).toContain(
      "export async function handler",
    );
  });

  test("keeps files the user edited and never regenerates them", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders", "sample");
    const before = await store.read(meta.id);
    const stub = "packages/functions/src/create-order.ts";
    const userFiles = { ...before.userFiles, [stub]: "// my own handler\n" };
    await store.write(meta.id, { graph: before.graph, code: before.code, userFiles });
    expect(await readFile(join(store.projectDir(meta.id), stub), "utf8")).toBe(
      "// my own handler\n",
    );
  });

  test("deletes a file from disk when the designer no longer has it", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders", "sample");
    const before = await store.read(meta.id);
    const { ["packages/functions/src/cleanup.ts"]: _gone, ...userFiles } = before.userFiles;
    // The stub would be regenerated from the graph, so drop the component that owns it too.
    const graph = structuredClone(before.graph);
    graph.nodes = graph.nodes.filter((n) => n.name !== "Cleanup" && n.name !== "Nightly");
    graph.edges = graph.edges.filter(
      (e) => !["n7", "n8"].includes(e.from) && !["n7", "n8"].includes(e.to),
    );
    const code = (await store.read(meta.id)).code;
    await store.write(meta.id, { graph, code, userFiles });
    expect(existsSync(join(store.projectDir(meta.id), "packages/functions/src/cleanup.ts"))).toBe(
      false,
    );
  });

  test("refuses to change the SST app name after creation", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders", "sample");
    const before = await store.read(meta.id);
    const graph = structuredClone(before.graph);
    graph.app.name = "something-else";
    await expect(
      store.write(meta.id, { graph, code: before.code, userFiles: before.userFiles }),
    ).rejects.toThrow("app name cannot change");
  });

  test("refuses generated files sent as user files", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders", "sample");
    const before = await store.read(meta.id);
    await expect(
      store.write(meta.id, {
        graph: before.graph,
        code: before.code,
        userFiles: { "sst.config.ts": "x" },
      }),
    ).rejects.toThrow("is generated");
  });

  test("refuses an invalid graph", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders");
    await expect(
      store.write(meta.id, { graph: { nope: true }, code: "", userFiles: {} }),
    ).rejects.toThrow("graph is not valid");
  });

  test("never touches node_modules or SST's own folder when saving", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders", "sample");
    const dir = store.projectDir(meta.id);
    await mkdir(join(dir, "node_modules/pkg"), { recursive: true });
    await writeFile(join(dir, "node_modules/pkg/index.js"), "x");
    await mkdir(join(dir, ".sst"), { recursive: true });
    await writeFile(join(dir, ".sst/state"), "x");
    const before = await store.read(meta.id);
    expect(
      Object.keys(before.userFiles).some(
        (p) => p.startsWith("node_modules") || p.startsWith(".sst"),
      ),
    ).toBe(false);
    await store.write(meta.id, {
      graph: before.graph,
      code: before.code,
      userFiles: before.userFiles,
    });
    expect(existsSync(join(dir, "node_modules/pkg/index.js"))).toBe(true);
    expect(existsSync(join(dir, ".sst/state"))).toBe(true);
  });

  test("leaves a site's build output and generated folders out, but reads a source folder of the same name", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders", "sample");
    const dir = store.projectDir(meta.id);
    const put = async (path: string, text: string) => {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), text);
    };
    await put("web/package.json", "{}");
    await put("web/src/root.tsx", "export {}");
    await put("web/build/server/index.js", "x");
    await put("web/dist/index.html", "x");
    await put("web/.react-router/types/root.ts", "x");
    await put("web/.astro/types.d.ts", "x");
    await put("web/.next/server/app.js", "x");
    await put("web/.open-next/server-functions/default/index.mjs", "x");
    await put("web/.output/server/index.mjs", "x");
    await put("web/.tanstack/tmp/x.ts", "x");
    await put("web/.nitro/types/nitro.d.ts", "x");
    await put("web/.wrangler/state/v3/cache.sqlite", "x");
    await put("web/next-env.d.ts", "x");
    await put("web/src/routeTree.gen.ts", "x");
    // No package.json beside it: this is somebody's source folder, not build output.
    await put("tools/build/make.ts", "export {}");
    const paths = Object.keys((await store.read(meta.id)).userFiles);
    expect(paths).toContain("web/src/root.tsx");
    expect(paths).toContain("tools/build/make.ts");
    expect(
      paths.filter((p) =>
        /^web\/(build|dist|\.react-router|\.astro|\.next|\.open-next|\.output|\.tanstack|\.nitro|\.wrangler)\//.test(
          p,
        ),
      ),
    ).toEqual([]);
    expect(paths).not.toContain("web/next-env.d.ts");
    expect(paths).not.toContain("web/src/routeTree.gen.ts");
    // Saving what was read leaves the skipped files on disk.
    const read = await store.read(meta.id);
    await store.write(meta.id, { graph: read.graph, code: read.code, userFiles: read.userFiles });
    expect(existsSync(join(dir, "web/build/server/index.js"))).toBe(true);
    expect(existsSync(join(dir, "web/.react-router/types/root.ts"))).toBe(true);
  });
});

describe("paths", () => {
  test.each([
    ["../etc/passwd", false],
    ["/etc/passwd", false],
    ["a/../../b", false],
    ["a//b", false],
    ["C:/x", false],
    ["a\\b", false],
    ["node_modules/x/y.js", false],
    [".sst/state", false],
    [".git/config", false],
    ["bun.lock", false],
    ["", false],
    ["packages/functions/src/a.ts", true],
    ["infra/app.ts", true],
    [".github/workflows/deploy.yml", true],
  ])("treats %s as safe: %s", (path, safe) => {
    expect(isSafeProjectPath(path)).toBe(safe);
  });

  test("rejects an unsafe path in a save without writing anything outside the project", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders", "sample");
    const before = await store.read(meta.id);
    await expect(
      store.write(meta.id, {
        graph: before.graph,
        code: before.code,
        userFiles: { "../../escape.txt": "x" },
      }),
    ).rejects.toThrow("Unsafe file path");
    expect(existsSync(join(home, "escape.txt"))).toBe(false);
  });

  test("rejects a stack id that tries to leave the stacks folder", async () => {
    const store = createStackStore(home);
    await expect(store.read("../../etc")).rejects.toThrow("Invalid stack id");
    await expect(store.remove("..")).rejects.toThrow("Invalid stack id");
  });
});

describe("removing a stack", () => {
  test("deletes the stack's folder and answers not found afterwards", async () => {
    const store = createStackStore(home);
    const meta = await store.create("Orders");
    await store.remove(meta.id);
    expect(existsSync(store.projectDir(meta.id))).toBe(false);
    await expect(store.read(meta.id)).rejects.toThrow("Stack not found");
  });
});
