/**
 * Starts the full local Ezzo Cloud multiplayer environment in one command:
 * - `@ezzo-low/server` (port 4199) — local stack persistence
 * - `@ezzo-low/ee-control-plane` in-memory dev server (port 8787) — Control Plane RPC + WS Rooms
 * - `@ezzo-low/ee-cloud-app` Vite dev server (port 5200) — Cloud frontend
 *
 * Open http://localhost:5200/?devUser=Alice and http://localhost:5200/?devUser=Bob side-by-side!
 */
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const web = join(root, "packages/web");
const cloudApp = join(root, "ee/cloud-app");

await Bun.spawn(["bun", "scripts/copy-wasm.ts"], { cwd: web, stdout: "inherit", stderr: "inherit" })
  .exited;

const processes = [
  {
    name: "server",
    color: "\u001b[36m",
    cmd: ["bun", "--watch", "src/main.ts"],
    cwd: join(root, "packages/server"),
    env: { ...process.env, EZZO_LOW_WEB_PORT: "5200" },
  },
  {
    name: "cloud ",
    color: "\u001b[33m",
    cmd: ["bun", "--watch", "src/devServer.ts"],
    cwd: join(root, "ee/control-plane"),
  },
  {
    name: "web   ",
    color: "\u001b[35m",
    cmd: [join(cloudApp, "node_modules/.bin/vite"), "--port", "5200", "--strictPort"],
    cwd: cloudApp,
  },
];

const children = processes.map(({ name, color, cmd, cwd, env }) => {
  const child = Bun.spawn(cmd, {
    cwd,
    env: env ?? process.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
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
  setTimeout(() => {
    for (const child of children) child.kill("SIGKILL");
  }, 4000).unref();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const first = await Promise.race(
  children.map((child, index) => child.exited.then((code) => ({ index, code }))),
);
if (!stopping) {
  console.log(`${processes[first.index]?.name.trim()} exited with code ${first.code}; stopping`);
}
stop();
await Promise.all(children.map((child) => child.exited));
process.exit(stopping && first.code === 130 ? 0 : first.code);
