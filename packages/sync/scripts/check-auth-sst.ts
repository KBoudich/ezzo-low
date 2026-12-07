/**
 * Typecheck the code the designer writes for route authorisation (IAM routes, a JWT authorizer from aws.Auth, a function
 * URL with IAM) against SST's extracted platform types; this never deploys. It is kept apart from check-sst.ts so it
 * says what it checks: the emitted `addAuthorizer` and `{ auth: ... }` arguments, and that SST's types reject a wrong one.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixAllSecurityFindings, securityFindings } from "@ezzo-low/catalog";
import { type Graph, makeEdge } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { projectFiles } from "../src";

const sstProject = join(import.meta.dir, "../../catalog/sst-project");
if (!existsSync(join(sstProject, ".sst/platform"))) {
  console.error("SST platform sources are missing. Run `bun run catalog:extract` first.");
  process.exit(1);
}
const position = { x: 0, y: 0 };
const node = (id: string, kind: string, name: string, props: Record<string, unknown> = {}) => ({
  id,
  kind,
  name,
  props,
  position,
  managed: true,
});
const fn = (id: string, name: string, props: Record<string, unknown> = {}) =>
  node(id, "aws.Function", name, { handler: `packages/functions/src/${id}.handler`, ...props });

// The starter with every open route signed in: an aws.Auth, one JWT authorizer, every route pointing at it.
const jwt = fixAllSecurityFindings(sample, securityFindings(sample));
const iam: Graph = {
  version: 1,
  app: { name: "auth-iam", region: "eu-west-1", home: "aws" },
  nodes: [
    node("api", "aws.ApiGatewayV2", "Api"),
    fn("a", "Reader"),
    node("ws", "aws.ApiGatewayWebSocket", "Socket"),
    fn("b", "OnConnect"),
    fn("c", "Internal", { url: { authorization: "iam" } }),
  ],
  edges: [
    makeEdge({ kind: "route", from: "api", to: "a", props: { route: "GET /x", auth: "iam" } }),
    makeEdge({ kind: "route", from: "ws", to: "b", props: { route: "$connect", auth: "iam" } }),
  ],
};
const twoApis: Graph = {
  version: 1,
  app: { name: "auth-two", region: "eu-west-1", home: "aws" },
  nodes: [
    node("auth", "aws.Auth", "Login", { issuer: "packages/functions/src/auth.handler" }),
    node("one", "aws.ApiGatewayV2", "Public"),
    node("two", "aws.ApiGatewayV2", "Admin"),
    fn("a", "A"),
    fn("b", "B"),
  ],
  edges: [
    makeEdge({ kind: "route", from: "one", to: "a", props: { route: "GET /a", auth: "jwt" } }),
    makeEdge({ kind: "route", from: "two", to: "b", props: { route: "GET /b", auth: "jwt" } }),
  ],
};

const compilerOptions = {
  target: "ESNext",
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  noEmit: true,
  skipLibCheck: true,
};
const providerTypes = `import "../../../.sst/platform/src/global.d.ts";
import "../../../.sst/platform/types.generated";
import { AppInput, App, Config } from "../../../.sst/platform/src/config";
import * as _aws from "@pulumi/aws";
declare global {
  interface Providers {
    providers?: { aws?: (_aws.ProviderArgs & { package?: string; version?: string }) | string };
  }
  export const $config: (input: Omit<Config, "app"> & {
    app(input: AppInput): Promise<Omit<App, "providers"> & Providers> | (Omit<App, "providers"> & Providers);
  }) => Config;
}`;

const generated = new Map<string, Graph>([
  ["auth-check-jwt", jwt],
  ["auth-check-iam", iam],
  ["auth-check-two", twoApis],
]);

function typecheck(name: string, graph: Graph, edit?: (infra: string) => string): string {
  const dir = join(sstProject, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, ".sst/platform"), { recursive: true });
  writeFileSync(join(dir, ".sst/platform/config.d.ts"), providerTypes);
  for (const [path, contents] of Object.entries(projectFiles(graph))) {
    if (path !== "sst.config.ts" && !path.startsWith("infra/") && !path.startsWith("packages/"))
      continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), path === "infra/app.ts" && edit ? edit(contents) : contents);
  }
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions, include: ["sst.config.ts", "infra", "packages"] }),
  );
  try {
    execFileSync("bunx", ["tsc", "-p", dir], { cwd: sstProject, encoding: "utf8", stdio: "pipe" });
    return "";
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    return `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
}

const clean = () => {
  for (const name of [...generated.keys(), "auth-check-negative"])
    rmSync(join(sstProject, name), { recursive: true, force: true });
};

const failures: string[] = [];
// Only what the designer writes about routes: the infra file and the config. The generated sign-in server's own
// imports (OpenAuth, hono) are not installed in this scratch project, so errors in packages/ are not this check's concern.
const ours = (name: string, line: string) =>
  line.startsWith(`${name}/infra/`) || line.startsWith(`${name}/sst.config.ts`);
for (const [name, graph] of generated)
  failures.push(
    ...typecheck(name, graph)
      .split("\n")
      .filter((l) => ours(name, l)),
  );
if (failures.length) {
  console.error(failures.join("\n"));
  clean();
  process.exit(1);
}

// The check must be able to fail: SST's types reject a JWT authorizer whose audiences are not a list of strings, and a
// route that names something that is not an authorizer.
const negative = typecheck("auth-check-negative", jwt, (infra) =>
  infra.replace('audiences: ["web"]', "audiences: 42"),
);
const negativeRoute = typecheck("auth-check-negative", jwt, (infra) =>
  infra.replace(/auth: \{ jwt: \{ authorizer: [^}]+\} \}/, "auth: { jwt: { authorizer: 42 } }"),
);
clean();
const routeRejected = negativeRoute
  .split("\n")
  .filter((l) => l.startsWith("auth-check-negative/infra/app.ts") && l.includes("not assignable"));
if (routeRejected.length === 0) {
  console.error("Negative typecheck did not reject a bad route authorizer:\n", negativeRoute);
  process.exit(1);
}
const rejected = negative
  .split("\n")
  .filter((l) => l.startsWith("auth-check-negative/infra/app.ts") && l.includes("not assignable"));
if (rejected.length === 0) {
  console.error("Negative typecheck did not reject a bad authorizer:\n", negative);
  process.exit(1);
}
console.log("route auth (IAM, JWT authorizer, function URL IAM) typechecks against SST");
console.log(
  `negative check: a JWT authorizer with audiences: 42 was rejected\n${rejected.join("\n")}`,
);
console.log(
  `negative check: a route with authorizer: 42 was rejected\n${routeRejected.join("\n")}`,
);
