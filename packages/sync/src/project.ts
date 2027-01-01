import { authEnvOf, frontends, hasApiUrl, sstVersion } from "@ezzo-low/catalog";
import type { Files, Graph } from "@ezzo-low/graph";
import { type StarterId, TEMPLATE_BY_ID, templateToMarkdown } from "@ezzo-low/graph/templates";
import {
  apiClientSource,
  apiContractSource,
  authClientSource,
  dealLooks,
  filesAt,
  lookSubject,
  type Template,
  templateFor,
} from "@ezzo-low/templates";
import { emitConfig, emitFile } from "./emit";

export const INFRA_FILE = "infra/app.ts";
export const GRAPH_FILE = "lowcode/app.graph.json";

/** Files the designer owns and rewrites. Everything else belongs to the user once created. */
export const isManagedFile = (path: string) =>
  path === INFRA_FILE || path === GRAPH_FILE || path === "sst.config.ts";

/** Packages the generated sign-in code needs, pinned. OpenAuth wants arctic 2 (3 is not compatible). */
export const AUTH_PACKAGES: Readonly<Record<string, string>> = {
  "@openauthjs/openauth": "0.4.3",
  arctic: "^2.2.2",
  hono: "4.13.16",
  valibot: "1.5.0",
};

/** The issuer: OpenAuth's sign-in server, run by sst.aws.Auth (which provides its DynamoDB storage). */
function issuerSource(name: string, subjectsImport: string): string {
  return `// ${name}: the sign-in server (OpenAuth). Created by the designer once; this file is yours.
// People sign in with a one-time code sent to their email. Until an email service is connected, the code is
// printed in this function's logs (CloudWatch): enough to try it on a dev stage, refused on production.
import { issuer } from "@openauthjs/openauth";
import { CodeProvider } from "@openauthjs/openauth/provider/code";
import { CodeUI } from "@openauthjs/openauth/ui/code";
import { handle } from "hono/aws-lambda";
import { Resource } from "sst";
import { subjects } from "${subjectsImport}";

// The sites allowed to send people here to sign in, by host name; localhost is always allowed.
// In non-production stages, deployed CloudFront / Workers / Pages preview hosts are also accepted so
// you can test sign-in immediately. For production, add your custom domain(s) to SITE_HOSTS.
const SITE_HOSTS: string[] = [];

const app = issuer({
  subjects,
  allow: async ({ clientID, redirectURI }) => {
    if (clientID !== "web") return false;
    const host = new URL(redirectURI).hostname;
    if (host === "localhost" || host === "127.0.0.1" || SITE_HOSTS.includes(host)) return true;
    if (Resource.App.stage !== "production") {
      return (
        host.endsWith(".cloudfront.net") ||
        host.endsWith(".workers.dev") ||
        host.endsWith(".pages.dev") ||
        host.endsWith(".lambda-url.eu-west-1.on.aws") ||
        host.endsWith(".on.aws")
      );
    }
    return false;
  },
  providers: {
    code: CodeProvider(
      CodeUI({
        sendCode: async (claims, code) => {
          if (Resource.App.stage === "production")
            throw new Error("Connect an email service before signing people in on production.");
          console.log("Sign-in code for", claims.email, "is", code);
        },
      }),
    ),
  },
  async success(ctx, value) {
    if (value.provider === "code") {
      // Look the person up or create them here; their email (in lower case) is the id for now.
      const email = value.claims.email.trim().toLowerCase();
      return ctx.subject("user", { id: email, email });
    }
    throw new Error("Unknown sign-in method");
  },
});

// Friendly status & test sign-in page at / so opening the deployed Auth URL never shows a 404.
app.get("/", (c) => {
  const origin = new URL(c.req.url).origin;
  const code = new URL(c.req.url).searchParams.get("code");
  const testUrl = \`\${origin}/authorize?client_id=web&redirect_uri=\${encodeURIComponent(origin + "/")}&response_type=code\`;
  return c.html(
    \`<!doctype html><meta charset="utf-8"><title>${name} — OpenAuth Issuer</title>
<style>body{font:14px/1.6 system-ui,sans-serif;max-width:600px;margin:48px auto;padding:0 20px;background:#151412;color:#ece9df}a.btn{display:inline-block;padding:8px 14px;border-radius:8px;background:#fb923c;color:#151412;font-weight:600;text-decoration:none}code{background:#252420;padding:2px 6px;border-radius:4px}</style>
<h1>${name} (OpenAuth)</h1>
<p>Stage: <code>\${Resource.App.stage}</code> · OIDC Discovery: <a style="color:#93c5fd" href="/.well-known/openid-configuration">/.well-known/openid-configuration</a></p>
\${code ? \`<p style="color:#4ade80"><strong>Sign-in succeeded!</strong> Authorization code received: <code>\${code.slice(0, 12)}…</code></p>\` : ""}
<p><a class="btn" href="\${testUrl}">Test email code sign-in →</a></p>
<p style="color:#9b998f;font-size:12px">In non-production stages, the 6-digit sign-in code is logged to CloudWatch Logs for this Auth Lambda.</p>\`,
  );
});

// AWS API Gateway v2 JWT authorizers require OIDC discovery at /.well-known/openid-configuration,
// whereas OpenAuth serves RFC 8414 metadata at /.well-known/oauth-authorization-server.
app.get("/.well-known/openid-configuration", (c) => {
  const url = new URL("/.well-known/oauth-authorization-server", c.req.url);
  return app.fetch(new Request(url, c.req.raw));
});

export const handler = handle(app);
`;
}

const SUBJECTS_SOURCE = `// Who a signed-in token says the person is. Shared by the sign-in server, the API and the site.
import { createSubjects } from "@openauthjs/openauth/subject";
import { object, string } from "valibot";

export const subjects = createSubjects({
  user: object({
    id: string(),
    email: string(),
  }),
});
`;

/** The Cloudflare Worker check: verifies the OpenAuth Bearer token on an edge Request. */
function requireWorkerUserSource(authName: string, subjectsImport: string): string {
  return `// Checks the OpenAuth sign-in token on a Cloudflare Worker request. Created by the designer once; this file is yours.
import { createClient } from "@openauthjs/openauth/client";
import { Resource } from "sst";
import { subjects } from "${subjectsImport}";

const client = createClient({ clientID: "api", issuer: Resource.${authName}.url });

export type User = { id: string; email: string };

/** The signed-in person, or a 401 Response to return as is. */
export async function requireWorkerUser(
  request: Request,
): Promise<{ user: User } | { response: Response }> {
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  const unauthorized = {
    response: Response.json({ error: "Sign in first" }, { status: 401 }),
  };
  if (!token) return unauthorized;
  const verified = await client.verify(subjects, token);
  if (verified.err || verified.aud !== "web" || verified.subject.type !== "user") return unauthorized;
  return { user: verified.subject.properties as User };
}
`;
}

/** The API's check: is there a valid sign-in token on this request, and whose is it. */
function requireUserSource(authName: string, subjectsImport: string): string {
  return `// Checks the sign-in token on an API request. Created by the designer once; this file is yours.
import { createClient } from "@openauthjs/openauth/client";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { Resource } from "sst";
import { subjects } from "${subjectsImport}";

const client = createClient({ clientID: "api", issuer: Resource.${authName}.url });

export type User = { id: string; email: string };

/** The signed-in person, or a 401 response to return as is. */
export async function requireUser(
  event: APIGatewayProxyEventV2,
): Promise<{ user: User } | { response: { statusCode: number; body: string } }> {
  const token = event.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  const unauthorized = { response: { statusCode: 401, body: JSON.stringify({ error: "Sign in first" }) } };
  if (!token) return unauthorized;
  const verified = await client.verify(subjects, token);
  // OpenAuth checks the signature and the issuer; whom the token was issued for is checked here: the site.
  if (verified.err || verified.aud !== "web" || verified.subject.type !== "user") return unauthorized;
  return { user: verified.subject.properties as User };
}
`;
}

/** A handler for a function that is connected to Auth: it checks who is calling before anything else. */
function signedInHandlerStub(name: string, exportName: string, authImport: string): string {
  return `// ${name}: created by the designer once. This file is yours; it is never regenerated.
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { requireUser } from "${authImport}";

export async function ${exportName}(event: APIGatewayProxyEventV2) {
  const signedIn = await requireUser(event);
  if ("response" in signedIn) return signedIn.response;
  return {
    statusCode: 200,
    body: JSON.stringify({ ok: true, fn: ${JSON.stringify(name)}, user: signedIn.user.email }),
  };
}
`;
}

/** A relative import path from one project file to another, without the extension. */
function importPath(from: string, to: string): string {
  const a = from.split("/").slice(0, -1);
  const b = to.replace(/\.ts$/, "").split("/");
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const up = a.slice(i).map(() => "..");
  const rel = [...up, ...b.slice(i)].join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

/** package.json with these dependencies added if missing; nothing it already has is changed. */
function withDependencies(packageJson: string, deps: Readonly<Record<string, string>>): string {
  try {
    const pkg = JSON.parse(packageJson) as { dependencies?: Record<string, string> };
    const have = pkg.dependencies ?? {};
    const missing = Object.entries(deps).filter(([name]) => !(name in have));
    if (missing.length === 0) return packageJson;
    pkg.dependencies = Object.fromEntries(
      [...Object.entries(have), ...missing].sort(([a], [b]) => a.localeCompare(b)),
    );
    return `${JSON.stringify(pkg, null, 2)}\n`;
  } catch {
    return packageJson; // not JSON: the person's to fix
  }
}

/** The subjects file sits next to the issuer. */
function subjectsFileOf(auth: { props: Record<string, unknown> }): string {
  const issuer = String(auth.props.issuer);
  return `${issuer.split("/").slice(0, -1).join("/")}/subjects.ts`;
}

function handlerStub(name: string, exportName: string): string {
  return `// ${name}: created by the designer once. This file is yours; it is never regenerated.
export async function ${exportName}(event: unknown) {
  console.log(${JSON.stringify(name)}, JSON.stringify(event));
  return { statusCode: 200, body: JSON.stringify({ ok: true, fn: ${JSON.stringify(name)} }) };
}
`;
}

/**
 * Whether the designer manages the site at `path`: one it would seed (no package.json yet), or one that has its
 * generated client or contract, or a src folder. A site written by hand somewhere else (a React Router app under
 * app/, say) is not: the designer neither rewrites its client nor offers its workbench.
 */
export function isManagedSite(existing: Files, template: Template, path: string): boolean {
  const prefix = `${path.replace(/^\.?\/+|\/+$/g, "")}/`;
  const client = filesAt({ ...template, files: { [template.ai.apiClient]: "" } }, path);
  const contract = filesAt({ ...template, files: { [template.ai.contract]: "" } }, path);
  return (
    !(`${prefix}package.json` in existing) ||
    Object.keys(client).some((p) => p in existing) ||
    Object.keys(contract).some((p) => p in existing) ||
    Object.keys(existing).some((p) => p.startsWith(`${prefix}src/`))
  );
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
  const template = g.app.templateId ? TEMPLATE_BY_ID.get(g.app.templateId as StarterId) : undefined;
  once(
    "README.md",
    template
      ? templateToMarkdown(template, g.app.name)
      : [
          `# ${g.app.name}`,
          "",
          `SST v4 stack in \`${g.app.region}\` (${g.nodes.length} ${g.nodes.length === 1 ? "component" : "components"}).`,
          "",
          ...(g.nodes.length > 0
            ? ["## Components", "", ...g.nodes.map((n) => `- **${n.name}** (\`${n.kind}\`)`), ""]
            : []),
          "## Deploy",
          "",
          "```bash",
          "bun install",
          "bun run deploy",
          "```",
          "",
          "---",
          "*Generated by [Ezzo Low](https://low.ezzo.app) — visual SST v4 architecture studio.*",
          "",
        ].join("\n"),
  );
  once(
    "package.json",
    `${JSON.stringify(
      {
        name: g.app.name,
        private: true,
        type: "module",
        workspaces: ["packages/*"],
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
      const workerAuth = g.edges
        .filter((e) => e.kind === "link" && e.from === n.id)
        .map((e) => g.nodes.find((m) => m.id === e.to))
        .find((m) => m?.kind === "aws.Auth" && typeof m.props.issuer === "string");
      let workerAuthImport = "";
      if (workerAuth && needsFetch) {
        const helper = `${handler.split("/").slice(0, -1).join("/")}/auth.ts`;
        once(
          helper,
          requireWorkerUserSource(workerAuth.name, importPath(helper, subjectsFileOf(workerAuth))),
        );
        workerAuthImport = `import { requireWorkerUser } from "${importPath(handler, helper)}";\n\n`;
      }
      const methods = [
        ...(needsFetch
          ? [
              workerAuth
                ? `  async fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> {\n    const who = await requireWorkerUser(request);\n    if ("response" in who) return who.response;\n    return Response.json({ ok: true, worker: ${JSON.stringify(n.name)}, user: who.user });\n  }`
                : `  async fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> {\n    return Response.json({ ok: true, worker: ${JSON.stringify(n.name)} });\n  }`,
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
      const boundDos = g.edges
        .filter((e) => e.from === n.id && e.kind === "link")
        .map((e) => g.nodes.find((m) => m.id === e.to))
        .filter((m): m is NonNullable<typeof m> => m?.kind === "cloudflare.DurableObject");
      const doClasses = boundDos
        .map((doNode) => {
          const className =
            typeof doNode.props.className === "string" && doNode.props.className.trim()
              ? doNode.props.className.trim()
              : doNode.name;
          return `export class ${className} {
  constructor(private readonly state: unknown, private readonly env: unknown) {}

  async fetch(_request: Request): Promise<Response> {
    return Response.json({ ok: true, durableObject: ${JSON.stringify(className)} });
  }
}`;
        })
        .join("\n\n");
      once(
        handler,
        `// ${n.name}: created by the designer once. This file is yours; it is never regenerated.
${workerAuthImport}${doClasses ? `${doClasses}\n\n` : ""}export default {\n${methods.join(",\n")}\n};\n`,
      );
      continue;
    }
    if (n.kind !== "aws.Function" || typeof handler !== "string" || !handler.includes("."))
      continue;
    const dot = handler.lastIndexOf(".");
    const file = `${handler.slice(0, dot)}.ts`;
    const auth = g.edges
      .filter((e) => e.kind === "link" && e.from === n.id)
      .map((e) => g.nodes.find((m) => m.id === e.to))
      .find((m) => m?.kind === "aws.Auth" && typeof m.props.issuer === "string");
    if (auth) {
      // Next to the handler, so it can be imported without knowing the project's layout.
      const helper = `${file.split("/").slice(0, -1).join("/")}/auth.ts`;
      once(helper, requireUserSource(auth.name, importPath(helper, subjectsFileOf(auth))));
      once(file, signedInHandlerStub(n.name, handler.slice(dot + 1), importPath(file, helper)));
    } else once(file, handlerStub(n.name, handler.slice(dot + 1)));
  }

  // A sign-in server gets its issuer and the shared subjects, once, and the project gets OpenAuth's packages.
  const auths = g.nodes.filter((n) => n.kind === "aws.Auth" && typeof n.props.issuer === "string");
  for (const n of auths) {
    const issuer = String(n.props.issuer);
    const dot = issuer.lastIndexOf(".");
    if (dot <= 0) continue;
    const file = `${issuer.slice(0, dot)}.ts`;
    once(subjectsFileOf(n), SUBJECTS_SOURCE);
    once(file, issuerSource(n.name, importPath(file, subjectsFileOf(n))));
  }
  if (auths.length && files["package.json"] !== undefined)
    files["package.json"] = withDependencies(files["package.json"], AUTH_PACKAGES);

  // An ECS Service or Task without a custom image builds ./Dockerfile by default in SST.
  const needsDockerfile = g.nodes.some(
    (n) => (n.kind === "aws.Service" || n.kind === "aws.Task") && !n.props.image,
  );
  if (needsDockerfile) {
    once(
      "Dockerfile",
      `# Created by ezzo-low once for aws.Service / aws.Task. This file is yours; it is never regenerated.
FROM oven/bun:1-alpine
WORKDIR /app
EXPOSE 80
CMD ["bun", "-e", "Bun.serve({ port: Number(process.env.PORT || 80), fetch: () => Response.json({ ok: true }) })"]
`,
    );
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
      // In the look dealt for its subject, not one default for every site (the average reads as AI-made).
      for (const [path, contents] of Object.entries(
        filesAt(template, n.props.path, dealLooks(lookSubject(g.app.name, n.name))[0]!.id),
      ))
        once(path, contents);
    // The API client is the exception: it follows the routes of the API the frontend is
    // connected to, so it is rewritten every time. Only on a site the designer manages: one it just
    // seeded, or one with its generated files or a src folder. A site written by hand somewhere else
    // (a React Router app under app/, say) is left alone.
    if (!isManagedSite(existing, template, n.props.path)) continue;
    // The API among the site's URL connections (its sign-in server is one too).
    const api = g.edges.find(
      (e) =>
        e.kind === "url" &&
        e.from === n.id &&
        hasApiUrl(g.nodes.find((m) => m.id === e.to)?.kind ?? ""),
    )?.to;
    const routes = g.edges
      .filter((e) => e.kind === "route" && e.from === api)
      .map((e) => String(e.props.route));
    const client = filesAt({ ...template, files: { [template.ai.apiClient]: "" } }, n.props.path);
    const apiKind = g.nodes.find((m) => m.id === api)?.kind;
    files[Object.keys(client)[0]!] = apiClientSource(routes, frontends[n.kind]!.env, {
      generic: apiKind !== undefined && apiKind !== "aws.ApiGatewayV2",
    });
    // What the site may call, for the site's assistant: also rewritten every time, and locked like the client.
    const contractFile = Object.keys(
      filesAt({ ...template, files: { [template.ai.contract]: "" } }, n.props.path),
    )[0]!;
    files[contractFile] = apiContractSource(
      g.edges
        .filter((e) => e.kind === "route" && e.from === api)
        .map((e) => ({
          route: String(e.props.route),
          // The generated handler stub checks the token when its function is linked to a sign-in server.
          signedIn: g.edges.some(
            (x) =>
              x.kind === "link" &&
              x.from === e.to &&
              g.nodes.find((m) => m.id === x.to)?.kind === "aws.Auth" &&
              typeof g.nodes.find((m) => m.id === x.to)?.props.issuer === "string",
          ),
        })),
      {
        connected: api !== undefined,
        generic: apiKind !== undefined && apiKind !== "aws.ApiGatewayV2",
      },
    );
    // Connected to a sign-in server: the site gets its sign-in module once, and OpenAuth's client.
    const signsIn = g.edges.some(
      (e) =>
        e.kind === "url" &&
        e.from === n.id &&
        g.nodes.find((m) => m.id === e.to)?.kind === "aws.Auth",
    );
    const authEnv = authEnvOf(n.kind);
    if (signsIn && authEnv) {
      once(
        `${prefix}${template.ai.auth}`,
        authClientSource(authEnv, importPath(template.ai.auth, template.ai.apiClient)),
      );
      const sitePackage = files[`${prefix}package.json`];
      if (sitePackage !== undefined)
        files[`${prefix}package.json`] = withDependencies(sitePackage, {
          "@openauthjs/openauth": AUTH_PACKAGES["@openauthjs/openauth"]!,
        });
    }
  }
  return files;
}
