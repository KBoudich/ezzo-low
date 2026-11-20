import type { Files } from "@ezzo-low/graph";
import { type FileSystemTree, WebContainer } from "@webcontainer/api";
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
function output(log: (line: string) => void) {
  return new WritableStream<string>({
    write(chunk) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI escape codes is the point
      const text = chunk.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
      for (const line of text.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean.length > 1) log(clean.slice(0, 160));
      }
    },
  });
}

// Only one WebContainer may boot per page.
let booted: Promise<WebContainer> | undefined;

/** Runs the real project: npm install and the Vite dev server, inside the browser tab. */
export class WebContainerRuntime implements PreviewRuntime {
  readonly name = "webcontainer";
  private wc?: WebContainer;

  async start(files: Files, frame: HTMLIFrameElement, log: (line: string) => void) {
    log("booting");
    booted ??= WebContainer.boot();
    this.wc = await booted;
    await this.wc.mount(tree(files));
    log("npm install");
    const install = await this.wc.spawn("npm", ["install", "--no-audit", "--no-fund"]);
    install.output.pipeTo(output(log));
    const code = await install.exit;
    if (code !== 0) throw new Error(`npm install exited with ${code}`);
    log("npm run dev");
    const ready = new Promise<string>((resolve) =>
      this.wc!.on("server-ready", (_port, url) => resolve(url)),
    );
    const dev = await this.wc.spawn("npm", ["run", "dev"]);
    dev.output.pipeTo(output(log));
    const url = await ready;
    log(`server ready at ${url}`);
    await new Promise<void>((resolve) => {
      frame.addEventListener("load", () => resolve(), { once: true });
      // The dev server is on WebContainer's own origin, already apart from the designer's, and it needs its
      // origin (service worker, storage) to run, so the bundler's sandbox is taken off.
      frame.removeAttribute("sandbox");
      frame.removeAttribute("srcdoc");
      frame.src = url;
    });
  }

  async update(changed: Files) {
    for (const [path, contents] of Object.entries(changed)) {
      const dir = path.split("/").slice(0, -1).join("/");
      if (dir) await this.wc!.fs.mkdir(dir, { recursive: true });
      await this.wc!.fs.writeFile(path, contents);
    }
    // Vite's hot reload picks the change up; give it a moment to land.
    await new Promise((r) => setTimeout(r, 1500));
  }

  async stop() {
    // Only one WebContainer can exist per page, so the next start has to boot a fresh one.
    this.wc?.teardown();
    this.wc = undefined;
    booted = undefined;
  }
}
