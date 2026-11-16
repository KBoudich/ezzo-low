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
    install.output.pipeTo(
      new WritableStream({
        write: (chunk) => void (chunk.trim() && log(chunk.trim().slice(0, 160))),
      }),
    );
    const code = await install.exit;
    if (code !== 0) throw new Error(`npm install exited with ${code}`);
    log("npm run dev");
    const ready = new Promise<string>((resolve) =>
      this.wc!.on("server-ready", (_port, url) => resolve(url)),
    );
    const dev = await this.wc.spawn("npm", ["run", "dev"]);
    dev.output.pipeTo(
      new WritableStream({
        write: (chunk) => void (chunk.trim() && log(chunk.trim().slice(0, 160))),
      }),
    );
    const url = await ready;
    log(`server ready at ${url}`);
    await new Promise<void>((resolve) => {
      frame.addEventListener("load", () => resolve(), { once: true });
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
}
