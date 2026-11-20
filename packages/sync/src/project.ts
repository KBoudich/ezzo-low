import { frontends, sstVersion } from "@ezzo-low/catalog";
import type { Files, Graph } from "@ezzo-low/graph";
import { apiClientSource, filesAt, templateFor } from "@ezzo-low/templates";
import { emitConfig, emitFile } from "./emit";

export const INFRA_FILE = "infra/app.ts";
export const GRAPH_FILE = "lowcode/app.graph.json";

/** Files the designer owns and rewrites. Everything else belongs to the user once created. */
export const isManagedFile = (path: string) =>
  path === INFRA_FILE || path === GRAPH_FILE || path === "sst.config.ts";

function handlerStub(name: string, exportName: string): string {
  return `// ${name}: created by the designer once. This file is yours; it is never regenerated.
export async function ${exportName}(event: unknown) {
  console.log(${JSON.stringify(name)}, JSON.stringify(event));
  return { statusCode: 200, body: JSON.stringify({ ok: true, fn: ${JSON.stringify(name)} }) };
}
`;
}

/**
 * The deployable SST project for a graph.
 * `existing` is what the project already contains: user-owned files in it are never overwritten,
 * and the infra file is passed through as-is because patching it is the sync engine's job.
 */
export function projectFiles(g: Graph, existing: Files = {}): Files {
  const files: Files = { ...existing };
  const once = (path: string, contents: string) => {
    if (!(path in files)) files[path] = contents;
  };

  files["sst.config.ts"] = emitConfig(g);
  files[GRAPH_FILE] = `${JSON.stringify(g, null, 2)}\n`;
  once(INFRA_FILE, emitFile(g));
  once(
    "package.json",
    `${JSON.stringify(
      {
        name: g.app.name,
        private: true,
        type: "module",
        scripts: { deploy: "sst deploy", remove: "sst remove" },
        dependencies: { sst: sstVersion },
        devDependencies: {
          typescript: "^5.6.0",
          "@types/aws-lambda": "^8.10.145",
          // SST's own type definitions (installed by `sst install`) refer to Node types; without this
          // package `tsc --noEmit` fails inside SST's files on a fresh checkout.
          "@types/node": "^22.0.0",
        },
      },
      null,
      2,
    )}\n`,
  );
  once(
    "tsconfig.json",
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
        },
        include: ["sst.config.ts", "infra", "packages"],
      },
      null,
      2,
    )}\n`,
  );
  once(".gitignore", "node_modules\n.sst\n");

  for (const n of g.nodes) {
    const handler = n.props.handler;
    if (n.kind === "cloudflare.Worker") {
      if (typeof handler !== "string") continue;
      const incoming = g.edges.filter((e) => e.to === n.id);
      const hasQueue = incoming.some((e) => e.kind === "subscribe");
      const hasCron = incoming.some((e) => e.kind === "schedule");
      const needsFetch =
        (!hasQueue && !hasCron) || incoming.some((e) => e.kind === "link" || e.kind === "url");
      const methods = [
        ...(needsFetch
          ? [
              `  async fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> {\n    return Response.json({ ok: true, worker: ${JSON.stringify(n.name)} });\n  }`,
            ]
          : []),
        ...(hasQueue
          ? [
              `  async queue(batch: { messages: unknown[] }, env: unknown, ctx: unknown): Promise<void> {\n    console.log(${JSON.stringify(n.name)}, batch.messages.length);\n  }`,
            ]
          : []),
        ...(hasCron
          ? [
              `  async scheduled(controller: { cron: string }, env: unknown, ctx: unknown): Promise<void> {\n    console.log(${JSON.stringify(n.name)}, controller.cron);\n  }`,
            ]
          : []),
      ];
      once(
        handler,
        `// ${n.name}: created by the designer once. This file is yours; it is never regenerated.
export default {\n${methods.join(",\n")}\n};\n`,
      );
      continue;
    }
    if (n.kind !== "aws.Function" || typeof handler !== "string" || !handler.includes("."))
      continue;
    const dot = handler.lastIndexOf(".");
    once(`${handler.slice(0, dot)}.ts`, handlerStub(n.name, handler.slice(dot + 1)));
  }
  // A frontend with a starter gets its project folder, once. After that it belongs to the user.
  for (const n of g.nodes) {
    const template = templateFor(n.kind);
    if (!template || typeof n.props.path !== "string") continue;
    // A site is seeded while it has no package.json, which every template has and nobody deletes: then
    // each missing starter file is added (edited ones are kept). An existing site is not given files a
    // newer template adds, one by one (they would sit there unused); the designer offers those as a change.
    const prefix = `${n.props.path.replace(/^\.?\/+|\/+$/g, "")}/`;
    if (!(`${prefix}package.json` in existing))
      for (const [path, contents] of Object.entries(filesAt(template, n.props.path)))
        once(path, contents);
    // The API client is the exception: it follows the routes of the API the frontend is
    // connected to, so it is rewritten every time.
    const api = g.edges.find((e) => e.kind === "url" && e.from === n.id)?.to;
    const routes = g.edges
      .filter((e) => e.kind === "route" && e.from === api)
      .map((e) => String(e.props.route));
    const client = filesAt({ ...template, files: { [template.ai.apiClient]: "" } }, n.props.path);
    files[Object.keys(client)[0]!] = apiClientSource(routes, frontends[n.kind]!.env);
  }
  return files;
}
