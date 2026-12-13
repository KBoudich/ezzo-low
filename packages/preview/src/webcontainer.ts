import type { Files } from "@ezzo-low/graph";
import { type FileSystemTree, WebContainer } from "@webcontainer/api";
import { DevErrorFilter } from "./dev-errors";
import type { PreviewRuntime } from "./runtime";

/** Minimal process surface used by WebContainerRuntime, kept narrow for deterministic unit tests. */
export type WebContainerProcessLike = {
  output: ReadableStream<string>;
  exit: Promise<number>;
  kill(): void;
};

/** Minimal container surface used by WebContainerRuntime, satisfied by @webcontainer/api's WebContainer. */
export type WebContainerLike = {
  fs: {
    mkdir(path: string, options: { recursive: true }): Promise<unknown>;
    readdir(path: string): Promise<string[]>;
    rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
    writeFile(path: string, data: string): Promise<void>;
  };
  mount(tree: FileSystemTree, options?: { mountPoint?: string }): Promise<void>;
  spawn(
    command: string,
    args: string[],
    options?: { cwd?: string },
  ): Promise<WebContainerProcessLike>;
  on(event: "server-ready", listener: (port: number, url: string) => void): () => void;
};

export type WebContainerRuntimeOptions = {
  boot?: () => Promise<WebContainerLike>;
  designerUrl?: () => string;
  hotReloadMs?: number;
};

function tree(files: Files): FileSystemTree {
  const root: FileSystemTree = {};
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      dir[part] ??= { directory: {} };
      dir = (dir[part] as { directory: FileSystemTree }).directory;
    }
    dir[parts.at(-1)!] = { file: { contents } };
  }
  return root;
}

/**
 * The dev server's output. A line that is an error in the site is logged as "error in preview: …", the same
 * words the bundler preview uses, which is how the assistant and the self-heal get to read it.
 */
function output(log: (line: string) => void) {
  const errors = new DevErrorFilter();
  return new WritableStream<string>({
    write(chunk) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI escape codes is the point
      const text = chunk.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
      for (const line of text.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean.length <= 1) continue;
        const shown = clean.slice(0, 160);
        log(errors.feed(clean) ? `error in preview: ${shown}` : shown);
      }
    },
  });
}

// Only one WebContainer may boot per page, and booting a second after a teardown hangs. So the container is
// booted once and kept for the life of the page; the project lives in one folder inside it, and its packages
// stay installed between starts.
let booted: Promise<WebContainerLike> | undefined;
const DIR = "site";

type ContainerState = {
  /** The package.json the folder's node_modules were installed from. */
  installedFrom?: string;
  devServer?: WebContainerProcessLike;
  activeInstall?: WebContainerProcessLike;
};

const containerStates = new WeakMap<WebContainerLike, ContainerState>();
function stateOf(wc: WebContainerLike): ContainerState {
  let state = containerStates.get(wc);
  if (!state) {
    state = {};
    containerStates.set(wc, state);
  }
  return state;
}

async function stopProcesses(state: ContainerState) {
  const procs = [state.activeInstall, state.devServer].filter(
    (p): p is WebContainerProcessLike => p !== undefined,
  );
  state.activeInstall = undefined;
  state.devServer = undefined;
  for (const p of procs) p.kill();
  if (procs.length > 0) {
    await Promise.race([
      Promise.all(procs.map((p) => p.exit.catch(() => {}))),
      new Promise((r) => setTimeout(r, 2000)),
    ]);
  }
}

async function writeChanges(wc: WebContainerLike, changed: Files, removed: string[]) {
  for (const path of removed) {
    await wc.fs.rm(`${DIR}/${path}`, { recursive: true, force: true });
  }
  for (const [path, contents] of Object.entries(changed)) {
    const full = `${DIR}/${path}`;
    const dir = full.split("/").slice(0, -1).join("/");
    await wc.fs.mkdir(dir, { recursive: true });
    await wc.fs.writeFile(full, contents);
  }
}

const INSTALL_STALL_MS = 90_000;

/**
 * Whether another tab of the designer is running a preview. Each tab's container is separate, but they share
 * this origin's storage, and two installs at once have been seen to stall. Tabs say so on a channel.
 */
const channel =
  typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("ezzo-low-preview");
const seen = new Map<string, number>();
const me = Math.random().toString(36).slice(2);
let running = false;
channel?.addEventListener(
  "message",
  (e: MessageEvent<{ from: string; running: boolean; ask?: boolean }>) => {
    if (e.data.from === me) return;
    if (e.data.running) seen.set(e.data.from, Date.now());
    else seen.delete(e.data.from);
    if (e.data.ask && running) channel.postMessage({ from: me, running: true });
  },
);
function announce() {
  running = true;
  channel?.postMessage({ from: me, running: true, ask: true });
}
const others = () => [...seen.values()].some((at) => Date.now() - at < 10 * 60_000);
if (typeof window !== "undefined")
  window.addEventListener("pagehide", () => channel?.postMessage({ from: me, running: false }));

/** npm's per-request log lines, counted, so a long install shows that it is moving. */
function installProgress(log: (line: string) => void, active: () => void) {
  let fetched = 0;
  let partial = "";
  return new WritableStream<string>({
    write(chunk) {
      active();
      // A line can arrive split over chunks: keep the unfinished end for the next one.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI escape codes is the point
      const lines = (partial + chunk).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/);
      partial = lines.pop() ?? "";
      for (const line of lines) {
        if (line.includes("http fetch")) {
          fetched++;
          if (fetched % 40 === 0) log(`downloading packages: ${fetched} so far`);
        } else if (/added \d+ package|ERR!|npm error/.test(line)) log(line.trim().slice(0, 160));
      }
    },
  });
}

/** Runs the real project: npm install and its dev server, inside the browser tab. */
export class WebContainerRuntime implements PreviewRuntime {
  readonly name = "webcontainer";
  private wc?: WebContainerLike;
  private frame?: HTMLIFrameElement;
  private log: (line: string) => void = () => {};
  private pkg = "";
  private hasOwnLockfile = false;
  private stopped = false;
  private queue: Promise<void> = Promise.resolve();
  private readonly boot: () => Promise<WebContainerLike>;
  private readonly designerUrl: () => string;
  private readonly hotReloadMs: number;

  /**
   * @param lockfileFor gives a package-lock.json for a package.json, worked out outside the browser. With it,
   * npm skips the registry metadata requests that can stall here. Without one, npm resolves on its own.
   */
  constructor(
    private readonly lockfileFor?: (packageJson: string) => Promise<string | undefined>,
    options: WebContainerRuntimeOptions = {},
  ) {
    this.boot = options.boot ?? (() => (booted ??= WebContainer.boot()));
    this.designerUrl = options.designerUrl ?? (() => window.location.href);
    this.hotReloadMs = options.hotReloadMs ?? 1500;
  }

  async start(files: Files, frame: HTMLIFrameElement, log: (line: string) => void) {
    this.stopped = false;
    this.frame = frame;
    this.log = log;
    this.pkg = files["package.json"] ?? "";
    this.hasOwnLockfile = "package-lock.json" in files;

    log("starting the in-browser runtime");
    announce();
    if (others())
      log("another ezzo-low tab is also running a preview; two at once can stall each other");
    const wc = await this.boot();
    if (this.stopped) return;
    this.wc = wc;
    const state = stateOf(wc);
    await stopProcesses(state);
    if (this.stopped) return;

    // Replace the project's files, keeping its installed packages.
    await wc.fs.mkdir(DIR, { recursive: true });
    for (const entry of await wc.fs.readdir(DIR))
      if (entry !== "node_modules")
        await wc.fs.rm(`${DIR}/${entry}`, { recursive: true, force: true });
    await wc.mount(tree(files), { mountPoint: DIR });

    if (this.pkg !== state.installedFrom) {
      await this.install(wc, state, this.pkg, this.hasOwnLockfile, log);
    } else {
      log("packages already installed");
    }
    if (this.stopped) return;

    await this.serve(wc, state, frame, log);
  }

  async update(changed: Files, removed: string[] = []) {
    const run = async () => {
      if (this.stopped || !this.wc) return;
      const wc = this.wc;
      const state = stateOf(wc);
      const nextPkg =
        "package.json" in changed
          ? changed["package.json"]!
          : removed.includes("package.json")
            ? ""
            : this.pkg;
      const nextOwnLock =
        "package-lock.json" in changed
          ? true
          : removed.includes("package-lock.json")
            ? false
            : this.hasOwnLockfile;
      const needsInstall = nextPkg !== state.installedFrom;
      const needsRestart = needsInstall || !state.devServer;

      if (needsInstall && nextPkg) {
        try {
          JSON.parse(nextPkg);
        } catch {
          throw new Error("package.json is not valid JSON");
        }
      }

      this.pkg = nextPkg;
      this.hasOwnLockfile = nextOwnLock;

      if (!needsRestart) {
        await writeChanges(wc, changed, removed);
        // The dev server's hot reload picks the change up; give it a moment to land.
        if (this.hotReloadMs > 0) await new Promise((r) => setTimeout(r, this.hotReloadMs));
        return;
      }

      // Stop the dev server before writing files that import packages not installed yet, so its file
      // watcher never sees half-updated dependencies or reports missing-module errors mid-install.
      await stopProcesses(state);
      if (this.stopped) return;
      await writeChanges(wc, changed, removed);
      if (needsInstall) {
        await this.install(wc, state, nextPkg, nextOwnLock, this.log);
      }
      if (this.stopped || !this.frame) return;
      await this.serve(wc, state, this.frame, this.log);
    };
    const next = this.queue.then(run);
    this.queue = next.catch(() => {});
    return next;
  }

  async stop() {
    this.stopped = true;
    // The container stays (see above); only the active install or dev server stops.
    if (this.wc) await stopProcesses(stateOf(this.wc));
    running = false;
    channel?.postMessage({ from: me, running: false });
    this.wc = undefined;
  }

  private async install(
    wc: WebContainerLike,
    state: ContainerState,
    pkg: string,
    hasOwnLockfile: boolean,
    log: (line: string) => void,
  ) {
    if (!hasOwnLockfile) {
      // Remove any lockfile from an earlier package.json so npm never resolves against stale deps.
      await wc.fs.rm(`${DIR}/package-lock.json`, { force: true });
      if (this.lockfileFor && pkg) {
        log("working out the exact packages");
        const lock = await this.lockfileFor(pkg).catch((err: unknown) => {
          log(
            `no lockfile (${String(err).slice(0, 120)}); npm will resolve the packages itself, which is slower`,
          );
          return undefined;
        });
        if (this.stopped) return;
        if (lock) await wc.fs.writeFile(`${DIR}/package-lock.json`, lock);
      }
    }
    if (this.stopped) return;
    log(
      "installing packages (seconds with a lockfile, minutes without; later starts in this tab skip it)",
    );
    const install = await wc.spawn(
      "npm",
      ["install", "--no-audit", "--no-fund", "--loglevel=http"],
      { cwd: DIR },
    );
    state.activeInstall = install;
    // npm can go quiet and never finish here. Give up after a stretch with no output at all, and say so,
    // rather than show "Starting…" for ever.
    let lastActive = Date.now();
    void install.output
      .pipeTo(installProgress(log, () => (lastActive = Date.now())))
      .catch(() => {});
    let stallTimer: ReturnType<typeof setInterval> | undefined;
    const stalled = new Promise<"stalled">((resolve) => {
      stallTimer = setInterval(() => {
        if (Date.now() - lastActive > INSTALL_STALL_MS) {
          clearInterval(stallTimer);
          resolve("stalled");
        }
      }, 5000);
    });
    const code = await Promise.race([install.exit, stalled]).finally(() => {
      if (stallTimer) clearInterval(stallTimer);
      if (state.activeInstall === install) state.activeInstall = undefined;
    });
    if (this.stopped) return;
    if (code === "stalled") {
      install.kill();
      throw new Error(
        `npm install made no progress for ${INSTALL_STALL_MS / 1000} s, so it was stopped. ${
          others()
            ? "Another ezzo-low tab is running a preview too, which can stall both: close it, then "
            : ""
        }Press Restart to try again.`,
      );
    }
    if (code !== 0) throw new Error(`npm install exited with ${code}`);
    state.installedFrom = pkg;
  }

  private async serve(
    wc: WebContainerLike,
    state: ContainerState,
    frame: HTMLIFrameElement,
    log: (line: string) => void,
  ) {
    log("starting the dev server");
    let stopListening: (() => void) | undefined;
    const ready = new Promise<string>((resolve) => {
      stopListening = wc.on("server-ready", (_port, url) => resolve(url));
    });
    const proc = await wc.spawn("npm", ["run", "dev"], { cwd: DIR });
    state.devServer = proc;
    void proc.output.pipeTo(output(log)).catch(() => {});
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    const url = await Promise.race([
      ready,
      proc.exit.then((code): never => {
        throw new Error(
          this.stopped
            ? "stopped"
            : `The dev server exited (${code}) before it was ready. Its output is above.`,
        );
      }),
      new Promise<never>((_, reject) => {
        startTimer = setTimeout(
          () => reject(new Error("The dev server did not start within 90 s. Its output is above.")),
          90_000,
        );
      }),
    ]).finally(() => {
      if (startTimer) clearTimeout(startTimer);
      stopListening?.();
    });
    if (this.stopped) return;
    log(`server ready at ${url}`);
    // The sandbox comes off below, so the only thing keeping this page from the designer's storage, key and API
    // is that it is served from another site. Check that instead of assuming it.
    if (!isApartFromDesigner(url, this.designerUrl()))
      throw new Error("The preview is not on its own address, so it was not opened.");
    await new Promise<void>((resolve) => {
      frame.addEventListener("load", () => resolve(), { once: true });
      // The dev server is on WebContainer's own origin, already apart from the designer's, and it needs its
      // origin (service worker, storage) to run, so the bundler's sandbox is taken off.
      frame.removeAttribute("sandbox");
      frame.removeAttribute("srcdoc");
      frame.src = url;
    });
  }
}

/**
 * Whether a page at `previewUrl` is a different site from the designer at `designerUrl`. A different site cannot
 * read the designer's storage, cookies or DOM, which is all that protects it once the iframe has no sandbox. The
 * same origin, an unparseable address, or anything that is not https or http is refused. Sites, not origins:
 * two ports on one host share cookies, so they do not count as apart.
 */
export function isApartFromDesigner(previewUrl: string, designerUrl: string): boolean {
  try {
    const preview = new URL(previewUrl);
    const designer = new URL(designerUrl);
    if (preview.protocol !== "https:" && preview.protocol !== "http:") return false;
    return preview.hostname !== designer.hostname;
  } catch {
    return false;
  }
}
