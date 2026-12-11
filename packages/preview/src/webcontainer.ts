import type { Files } from "@ezzo-low/graph";
import { type FileSystemTree, WebContainer, type WebContainerProcess } from "@webcontainer/api";
import { DevErrorFilter } from "./dev-errors";
import type { PreviewRuntime } from "./runtime";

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

/** Process output as log lines, without terminal control codes and spinner frames. */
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
let booted: Promise<WebContainer> | undefined;
const DIR = "site";
/** The package.json the folder's node_modules were installed from. */
let installedFrom: string | undefined;
let devServer: WebContainerProcess | undefined;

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
  private wc?: WebContainer;

  /**
   * @param lockfileFor gives a package-lock.json for a package.json, worked out outside the browser. With it,
   * npm skips the registry metadata requests that can stall here. Without one, npm resolves on its own.
   */
  constructor(
    private readonly lockfileFor?: (packageJson: string) => Promise<string | undefined>,
  ) {}

  async start(files: Files, frame: HTMLIFrameElement, log: (line: string) => void) {
    log("starting the in-browser runtime");
    announce();
    if (others())
      log("another ezzo-low tab is also running a preview; two at once can stall each other");
    booted ??= WebContainer.boot();
    const wc = await booted;
    this.wc = wc;
    devServer?.kill();
    devServer = undefined;

    // Replace the project's files, keeping its installed packages.
    await wc.fs.mkdir(DIR, { recursive: true });
    for (const entry of await wc.fs.readdir(DIR))
      if (entry !== "node_modules")
        await wc.fs.rm(`${DIR}/${entry}`, { recursive: true, force: true });
    await wc.mount(tree(files), { mountPoint: DIR });

    const pkg = files["package.json"] ?? "";
    if (pkg !== installedFrom) {
      if (!("package-lock.json" in files) && this.lockfileFor) {
        log("working out the exact packages");
        const lock = await this.lockfileFor(pkg).catch((err: unknown) => {
          log(
            `no lockfile (${String(err).slice(0, 120)}); npm will resolve the packages itself, which is slower`,
          );
          return undefined;
        });
        if (lock) await wc.fs.writeFile(`${DIR}/package-lock.json`, lock);
      }
      log(
        "installing packages (seconds with a lockfile, minutes without; later starts in this tab skip it)",
      );
      const install = await wc.spawn(
        "npm",
        ["install", "--no-audit", "--no-fund", "--loglevel=http"],
        {
          cwd: DIR,
        },
      );
      // npm can go quiet and never finish here. Give up after a stretch with no output at all, and say so,
      // rather than show "Starting…" for ever.
      let lastActive = Date.now();
      void install.output.pipeTo(installProgress(log, () => (lastActive = Date.now())));
      const stalled = new Promise<"stalled">((resolve) => {
        const timer = setInterval(() => {
          if (Date.now() - lastActive > INSTALL_STALL_MS) {
            clearInterval(timer);
            resolve("stalled");
          }
        }, 5000);
        void install.exit.finally(() => clearInterval(timer));
      });
      const code = await Promise.race([install.exit, stalled]);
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
      installedFrom = pkg;
    } else log("packages already installed");

    log("starting the dev server");
    let stopListening: (() => void) | undefined;
    const ready = new Promise<string>((resolve) => {
      stopListening = wc.on("server-ready", (_port, url) => resolve(url));
    });
    devServer = await wc.spawn("npm", ["run", "dev"], { cwd: DIR });
    void devServer.output.pipeTo(output(log));
    const url = await Promise.race([
      ready,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("The dev server did not start within 90 s. Its output is above.")),
          90_000,
        ),
      ),
    ]).finally(() => stopListening?.());
    log(`server ready at ${url}`);
    // The sandbox comes off below, so the only thing keeping this page from the designer's storage, key and API
    // is that it is served from another site. Check that instead of assuming it.
    if (!isApartFromDesigner(url, window.location.href))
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

  async update(changed: Files, removed: string[] = []) {
    for (const path of removed) await this.wc!.fs.rm(`${DIR}/${path}`, { force: true });
    for (const [path, contents] of Object.entries(changed)) {
      const full = `${DIR}/${path}`;
      const dir = full.split("/").slice(0, -1).join("/");
      await this.wc!.fs.mkdir(dir, { recursive: true });
      await this.wc!.fs.writeFile(full, contents);
    }
    // The dev server's hot reload picks the change up; give it a moment to land.
    await new Promise((r) => setTimeout(r, 1500));
  }

  async stop() {
    // The container stays (see above); only the dev server stops.
    devServer?.kill();
    devServer = undefined;
    running = false;
    channel?.postMessage({ from: me, running: false });
    this.wc = undefined;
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
