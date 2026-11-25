import { join } from "node:path";
const root = import.meta.dir;
Bun.serve({
  port: 5481,
  hostname: "127.0.0.1",
  async fetch(req) {
    const p = new URL(req.url).pathname;
    const f = Bun.file(join(root, p === "/" ? "index.html" : p));
    if (!(await f.exists())) return new Response("nf", { status: 404 });
    return new Response(f, {
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  },
});
console.log("spike up");
await new Promise(() => {});
