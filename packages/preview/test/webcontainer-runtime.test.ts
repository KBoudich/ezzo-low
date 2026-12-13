import { describe, expect, test } from "bun:test";
import { applyLook, astro } from "@ezzo-low/templates";
import {
  type WebContainerLike,
  type WebContainerProcessLike,
  WebContainerRuntime,
} from "../src/webcontainer";

const PREVIEW_URL = "https://abc--4321--1.local-corp.webcontainer-api.io";
const DESIGNER_URL = "http://localhost:5199/#/stack/url-shortening";

function fakeFrame() {
  const attrs = new Map<string, string>();
  let loadHandler: (() => void) | undefined;
  let currentSrc = "";
  const frame = {
    get src() {
      return currentSrc;
    },
    set src(url: string) {
      currentSrc = url;
      queueMicrotask(() => loadHandler?.());
    },
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
    },
    removeAttribute(name: string) {
      attrs.delete(name);
    },
    addEventListener(event: string, cb: () => void) {
      if (event === "load") loadHandler = cb;
    },
  };
  return { frame: frame as unknown as HTMLIFrameElement, attrs };
}

function fakeContainer(options?: { failInstall?: boolean }) {
  const events: string[] = [];
  const files = new Map<string, string>();
  let serverReady: ((port: number, url: string) => void) | undefined;
  let devRunning = false;
  let activeInstallKilled = false;
  let holdInstall = false;
  let releaseInstall: ((code: number) => void) | undefined;

  const wc: WebContainerLike = {
    fs: {
      async mkdir(path) {
        events.push(`mkdir:${path}`);
      },
      async readdir(path) {
        const prefix = `${path}/`;
        const top = new Set<string>();
        for (const k of files.keys()) {
          if (k.startsWith(prefix)) top.add(k.slice(prefix.length).split("/")[0]!);
        }
        return [...top];
      },
      async rm(path) {
        events.push(`rm:${path}`);
        for (const k of [...files.keys()]) {
          if (k === path || k.startsWith(`${path}/`)) files.delete(k);
        }
      },
      async writeFile(path, data) {
        events.push(`write:${path}${devRunning ? ":while-dev-running" : ":dev-stopped"}`);
        files.set(path, data);
      },
    },
    async mount(tree, opts) {
      const root = opts?.mountPoint ?? "";
      const walk = (node: Record<string, unknown>, prefix: string) => {
        for (const [name, entry] of Object.entries(node)) {
          const full = prefix ? `${prefix}/${name}` : name;
          const dir = (entry as { directory?: Record<string, unknown> }).directory;
          const file = (entry as { file?: { contents: string } }).file;
          if (dir) walk(dir, full);
          else if (file) files.set(full, file.contents);
        }
      };
      walk(tree as unknown as Record<string, unknown>, root);
      events.push(`mount:${root}`);
    },
    async spawn(command, args) {
      const cmd = `${command} ${args.join(" ")}`;
      events.push(`spawn:${cmd}`);
      if (args[0] === "install") {
        let resolveExit!: (code: number) => void;
        const exit = new Promise<number>((r) => {
          resolveExit = r;
        });
        if (holdInstall) {
          releaseInstall = resolveExit;
        } else {
          queueMicrotask(() => resolveExit(options?.failInstall ? 1 : 0));
        }
        const proc: WebContainerProcessLike = {
          output: new ReadableStream<string>({
            start(c) {
              c.enqueue("added 1 package in 1s\n");
              c.close();
            },
          }),
          exit,
          kill() {
            activeInstallKilled = true;
            events.push("kill:install");
            resolveExit(143);
          },
        };
        return proc;
      }
      devRunning = true;
      let resolveExit!: (code: number) => void;
      const exit = new Promise<number>((r) => {
        resolveExit = r;
      });
      queueMicrotask(() => serverReady?.(4321, PREVIEW_URL));
      const proc: WebContainerProcessLike = {
        output: new ReadableStream<string>({
          start(c) {
            c.enqueue("astro dev ready\n");
          },
        }),
        exit,
        kill() {
          devRunning = false;
          events.push("kill:dev");
          resolveExit(0);
        },
      };
      return proc;
    },
    on(event, listener) {
      if (event === "server-ready") serverReady = listener;
      return () => {
        if (serverReady === listener) serverReady = undefined;
      };
    },
  };

  return {
    wc,
    events,
    files,
    isDevRunning: () => devRunning,
    wasInstallKilled: () => activeInstallKilled,
    setHoldInstall: (v: boolean) => {
      holdInstall = v;
    },
    finishHeldInstall: (code = 0) => releaseInstall?.(code),
  };
}

describe("WebContainerRuntime package updates on look changes", () => {
  test("plain source edits hot-reload without reinstalling or restarting the dev server", async () => {
    const sim = fakeContainer();
    const locks: string[] = [];
    const rt = new WebContainerRuntime(
      async (pkg) => {
        locks.push(pkg);
        return '{"lockfileVersion":3,"look":"studio"}';
      },
      { boot: async () => sim.wc, designerUrl: () => DESIGNER_URL, hotReloadMs: 0 },
    );
    const { frame } = fakeFrame();
    const logs: string[] = [];

    await rt.start(astro.files, frame, (l) => logs.push(l));
    expect(locks).toHaveLength(1);
    expect(sim.isDevRunning()).toBe(true);

    sim.events.length = 0;
    await rt.update({ "src/pages/index.astro": "<p>Updated</p>" });

    expect(sim.events).toEqual([
      "mkdir:site/src/pages",
      "write:site/src/pages/index.astro:while-dev-running",
    ]);
    expect(locks).toHaveLength(1);
  });

  test("switching look (Studio -> Fresh -> Studio) stops dev before writing, installs new font packages, and restarts", async () => {
    const sim = fakeContainer();
    const lockCalls: string[] = [];
    const rt = new WebContainerRuntime(
      async (pkg) => {
        lockCalls.push(pkg);
        return JSON.stringify({ lockFor: JSON.parse(pkg).dependencies });
      },
      { boot: async () => sim.wc, designerUrl: () => DESIGNER_URL, hotReloadMs: 0 },
    );
    const { frame } = fakeFrame();
    const logs: string[] = [];

    await rt.start(astro.files, frame, (l) => logs.push(l));
    expect(lockCalls).toHaveLength(1);

    // Switch Look from Studio to Fresh (replaces font package with @fontsource-variable/figtree).
    const freshChanges = applyLook(astro.kit, astro.files, "fresh");
    expect(freshChanges["package.json"]).toContain("@fontsource-variable/figtree");
    expect(freshChanges["src/layouts/Layout.astro"]).toContain("@fontsource-variable/figtree");

    sim.events.length = 0;
    await rt.update(freshChanges);

    // The running dev server MUST stop before Layout.astro is written, so it never tries to resolve
    // @fontsource-variable/figtree before npm install has unpacked it.
    const killIdx = sim.events.indexOf("kill:dev");
    const layoutWriteIdx = sim.events.findIndex((e) =>
      e.startsWith("write:site/src/layouts/Layout.astro:"),
    );
    const installIdx = sim.events.findIndex((e) => e.startsWith("spawn:npm install"));
    const devStartIdx = sim.events.indexOf("spawn:npm run dev");

    expect(killIdx).toBeGreaterThanOrEqual(0);
    expect(layoutWriteIdx).toBeGreaterThan(killIdx);
    expect(sim.events[layoutWriteIdx]).toEndWith(":dev-stopped");
    expect(sim.events).toContain("rm:site/package-lock.json");
    expect(installIdx).toBeGreaterThan(layoutWriteIdx);
    expect(devStartIdx).toBeGreaterThan(installIdx);
    expect(lockCalls).toHaveLength(2);
    expect(sim.files.get("site/package-lock.json")).toContain("@fontsource-variable/figtree");
    expect(sim.isDevRunning()).toBe(true);

    // Reverting back to Studio (e.g. Discard or picking Studio again) reinstalls Studio's font package.
    const freshFiles = { ...astro.files, ...freshChanges };
    const backToStudio = applyLook(astro.kit, freshFiles, "studio");
    await rt.update(backToStudio);
    expect(lockCalls).toHaveLength(3);
    expect(sim.files.get("site/package-lock.json")).not.toContain("@fontsource-variable/figtree");
  });

  test("half-typed invalid package.json rejects without killing the running dev server", async () => {
    const sim = fakeContainer();
    const rt = new WebContainerRuntime(async () => '{"lockfileVersion":3}', {
      boot: async () => sim.wc,
      designerUrl: () => DESIGNER_URL,
      hotReloadMs: 0,
    });
    const { frame } = fakeFrame();
    await rt.start(astro.files, frame, () => {});

    sim.events.length = 0;
    await expect(rt.update({ "package.json": "{ broken json" })).rejects.toThrow(
      "package.json is not valid JSON",
    );
    expect(sim.isDevRunning()).toBe(true);
    expect(sim.events).not.toContain("kill:dev");
  });

  test("stop() kills an in-flight npm install", async () => {
    const sim = fakeContainer();
    sim.setHoldInstall(true);
    const rt = new WebContainerRuntime(undefined, {
      boot: async () => sim.wc,
      designerUrl: () => DESIGNER_URL,
      hotReloadMs: 0,
    });
    const { frame } = fakeFrame();

    const starting = rt.start(astro.files, frame, () => {});
    // Let start() reach spawn("npm", ["install", ...]).
    await new Promise((r) => setTimeout(r, 10));
    await rt.stop();
    await starting;

    expect(sim.wasInstallKilled()).toBe(true);
  });
});
