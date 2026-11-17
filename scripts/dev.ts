/**
 * Starts the whole app for local use: the API server and the designer.
 * One command, one terminal; Ctrl-C stops both. Output is prefixed so you can tell them apart.
 *
 * The two programs are started directly, not through `bun run`: a package-manager wrapper does not
 * pass Ctrl-C on to the program it started, which would leave both servers running after you quit.
 */
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const web = join(root, "packages/web");

// The preview bundler needs esbuild's WebAssembly file served as a static asset.
await Bun.spawn(["bun", "scripts/copy-wasm.ts"], { cwd: web, stdout: "inherit", stderr: "inherit" })
  .exited;

const processes = [
  {
    name: "server",
    color: "\u001b[36m",
    cmd: ["bun", "--watch", "src/main.ts"],
    cwd: join(root, "packages/server"),
  },
  {
    name: "web   ",
    color: "\u001b[35m",
    cmd: [join(web, "node_modules/.bin/vite"), "--port", "5199", "--strictPort"],
    cwd: web,
  },
];

const children = processes.map(({ name, color, cmd, cwd }) => {
  const child = Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const prefix = `${color}${name}\u001b[0m │ `;
  for (const stream of [child.stdout, child.stderr]) {
    void (async () => {
      const decoder = new TextDecoder();
      let pending = "";
      for await (const chunk of stream) {
        pending += decoder.decode(chunk, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) console.log(`${prefix}${line}`);
      }
      if (pending) console.log(`${prefix}${pending}`);
    })();
  }
  return child;
});

let stopping = false;
function stop(): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGINT");
  // Backstop: a program that ignores Ctrl-C must not keep the app half alive.
  setTimeout(() => {
    for (const child of children) child.kill("SIGKILL");
  }, 4000).unref();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

// If either part exits, stop the other: a half-running app is more confusing than none.
const first = await Promise.race(
  children.map((child, index) => child.exited.then((code) => ({ index, code }))),
);
if (!stopping)
  console.log(`${processes[first.index]?.name.trim()} exited with code ${first.code}; stopping`);
stop();
await Promise.all(children.map((child) => child.exited));
process.exit(stopping && first.code === 130 ? 0 : first.code);
