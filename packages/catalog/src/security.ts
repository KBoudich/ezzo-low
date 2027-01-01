import type { Edge, Graph, Node } from "@ezzo-low/graph";

/**
 * Zero trust for a stack: nothing reachable from the internet answers without proving who is asking.
 * The default addresses AWS hands out (`*.execute-api.amazonaws.com`, `*.lambda-url.on.aws`, a CloudFront
 * domain) are public internet, so being on an AWS domain earns no trust.
 *
 * Pure and shared: the server refuses a deploy on it, the designer shows it, and the assistant reads it.
 */
export type SecuritySeverity = "block" | "warn";

export type SecurityFinding = {
  /** Stable name of the rule, also what a waiver names. */
  code: string;
  /** The node id, or the edge id for a single route. */
  target: string;
  /** The component's name, for messages. */
  name: string;
  severity: SecuritySeverity;
  /** What is wrong, in plain words. */
  message: string;
  /** The cheapest way to put it right. */
  fix: string;
  /** What this finding is about, as a waiver records it (see `fingerprint`). */
  about: string;
  /** A person accepted this one on purpose, for this very target (see `SecurityWaiver`). */
  waived: boolean;
};

const AUTHED = new Set(["iam", "jwt", "custom"]);
const API_KINDS = new Set(["aws.ApiGatewayV2", "aws.ApiGatewayV1", "aws.ApiGatewayWebSocket"]);
/** Variable names that hold a secret: the word itself, or a key/token of a kind that authenticates. */
const SECRET_KEY =
  /(secret|password|passwd|credential|database_url|\bdsn\b|(api|access|private|signing|auth|master|encryption|secret)[_-]?key|(^|[_-])(auth|access|refresh|bearer|api|id)?[_-]?token$)/i;
/** A name like TOKEN_TTL or PASSWORD_MIN_LENGTH holds a number, a flag or an algorithm, not a secret. Nothing else is excused. */
const BENIGN_SUFFIX =
  /[_-](ttl|expiry|expires?|lifetime|min|max|length|days|seconds|ms|enabled|alg|algorithm)$/i;
/** What a secret looks like, whatever the variable is called. */
const SECRET_VALUE =
  /(^|[^\w])(sk_(live|test)_|rk_live_|ghp_|github_pat_|xox[bap]-|AKIA[0-9A-Z]{12,}|eyJ[\w-]{10,}\.)|:\/\/[^/\s:@]+:[^/\s@]+@/;
/**
 * Hand-written infrastructure the designer cannot read: anything that builds a resource or wires a route, authorizer or
 * subscription. A regex over arbitrary TypeScript cannot tell safe from exposed (`{ url }`, `access: "public"`, a helper),
 * so any such code is unverifiable until a person accepts it. Plain expressions and imports are not infrastructure.
 */
const INFRASTRUCTURE =
  /\bsst\b|\bnew\s+(aws|cloudflare|pulumi|random|tls|vercel)\b|\.(route\w*|addAuthorizer|subscribe\w*|notify)\s*\(/;
/**
 * Code the designer does not read: a dynamic import, require, eval or Function constructor, or an import of anything but
 * a sibling file (a parent directory, an absolute path or a package, which can build infrastructure too). Sibling files
 * under infra/ are scanned themselves (see `files`), so \`./x\` is not an escape.
 */
const ESCAPE =
  /\bimport\s*\(|\brequire\s*\(|\beval\s*\(|\bFunction\s*\(|\bglobalThis\b|\b(from|import)\s*["'](?!\.\/)/;
/** Raw Pulumi resources that put something on the internet or open it up. */
const RAW_EXPOSURE =
  /^pulumi:(aws\.(lambda\.(FunctionUrl|Permission)|apigatewayv2\.|apigateway\.|s3\.(BucketPolicy|BucketAcl|BucketPublicAccessBlock)|cloudfront\.|lb\.|alb\.|elb\.|ec2\.(SecurityGroup|SecurityGroupRule|VpcSecurityGroup)|appsync\.GraphQLApi)|cloudflare\.(Workers?|Workers?Script|Workers?Domain|Workers?Route|Record|Route|Zero))/i;

/** Whether an environment variable holds a secret: by what it is called (unless the name says it is only a setting), or by its value. */
export const looksSecret = (key: string, value: string) =>
  SECRET_VALUE.test(value) || (SECRET_KEY.test(key) && !BENIGN_SUFFIX.test(key));

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const routeKey = (e: Edge) => String(e.props.route ?? "");

/** Whether a Function asks for a URL, and with which authorisation (SST's default is "none"). */
function functionUrl(n: Node): "off" | "none" | "iam" {
  const url = n.props.url;
  if (url === undefined || url === false) return "off";
  if (isObject(url) && url.authorization === "iam") return "iam";
  return "none";
}

function hasWildcardOrigin(cors: unknown): boolean {
  if (cors === undefined || cors === false) return false;
  if (cors === true) return true;
  if (!isObject(cors)) return false;
  const origins = cors.allowOrigins;
  return origins === undefined || (Array.isArray(origins) && origins.includes("*"));
}

export function securityFindings(
  graph: Pick<Graph, "nodes" | "edges"> & Partial<Pick<Graph, "security">>,
  /** The project's other files (path to text). Those under infra/ are run by `sst deploy` like infra/app.ts is. */
  files: Record<string, string> = {},
): SecurityFinding[] {
  const found: Omit<SecurityFinding, "waived" | "about">[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const from = new Map<string, Edge[]>();
  const into = new Map<string, Edge[]>();
  for (const e of graph.edges) {
    from.set(e.from, [...(from.get(e.from) ?? []), e]);
    into.set(e.to, [...(into.get(e.to) ?? []), e]);
  }
  /** A JWT authorizer needs a sign-in service to trust, and only an HTTP API has one. */
  const managedAuths = graph.nodes.filter((n) => n.kind === "aws.Auth" && n.managed).length;
  const hasAuth = managedAuths > 0;
  const flaggedIssuer = new Set<string>();
  const add = (f: Omit<SecurityFinding, "waived" | "about">) => found.push(f);

  for (const n of graph.nodes) {
    if (!n.managed) {
      if (INFRASTRUCTURE.test(n.source ?? "") || ESCAPE.test(n.source ?? "")) {
        add({
          code: "unverifiable-exposure",
          target: n.id,
          name: n.name,
          severity: "block",
          message: `${n.name} is hand-written infrastructure. The designer cannot tell whether it is exposed.`,
          fix: "Draw it on the canvas so it can be checked, or accept it on purpose after reading it.",
        });
      }
      continue;
    }

    if (n.kind.startsWith("pulumi:") && RAW_EXPOSURE.test(n.kind)) {
      add({
        code: "raw-exposure",
        target: n.id,
        name: n.name,
        severity: "block",
        message: `${n.name} is a raw ${n.kind.slice(7)} resource, which can expose something to the internet. Its authorisation is not visible to the designer.`,
        fix: "Use the SST component with authorisation instead, or accept it on purpose after reading it.",
      });
    }

    if (n.kind === "aws.Function") {
      const url = functionUrl(n);
      if (url === "none") {
        add({
          code: "function-url-open",
          target: n.id,
          name: n.name,
          severity: "block",
          message: `${n.name} has a function URL with no authorisation, so anyone on the internet can call it.`,
          fix: 'Set url.authorization to "iam" for service-to-service calls, or put it behind an API route with a JWT authorizer.',
        });
      }
    }

    if (n.kind === "aws.Bucket") {
      const access = n.props.access;
      if (access === "public" || n.props.public === true) {
        add({
          code: "bucket-public",
          target: n.id,
          name: n.name,
          severity: "block",
          message: `${n.name} lets anyone read its objects.`,
          fix: 'Keep it private and serve files through a signed URL or a CloudFront origin ("cloudfront" access).',
        });
      }
    }

    if (n.kind === "aws.Service") {
      // The cluster is a ref too; only a load balancer, or `public`, puts the service on the internet.
      const behindAlb = (from.get(n.id) ?? []).some(
        (e) =>
          e.kind === "ref" &&
          (e.props.prop === "loadBalancer.instance" || byId.get(e.to)?.kind === "aws.Alb"),
      );
      const on = (v: unknown) => v !== undefined && v !== false;
      if (on(n.props.public) || on(n.props.loadBalancer) || behindAlb) {
        add({
          code: "service-public",
          target: n.id,
          name: n.name,
          severity: "block",
          message: `${n.name} is reachable through a load balancer, which does not authenticate anyone.`,
          fix: "Authenticate in the service, or keep it private and put an API Gateway route with an authorizer in front.",
        });
      }
    }

    if (n.kind === "cloudflare.Worker") {
      const inbound = (into.get(n.id) ?? []).some((e) => e.kind === "url");
      const linkedToAuth = (from.get(n.id) ?? []).some(
        (e) => e.kind === "link" && byId.get(e.to)?.kind === "aws.Auth" && byId.get(e.to)?.managed,
      );
      if (
        !linkedToAuth &&
        (n.props.url === true ||
          isObject(n.props.url) ||
          typeof n.props.url === "string" ||
          n.props.domain !== undefined ||
          inbound)
      ) {
        add({
          code: "worker-url-public",
          target: n.id,
          name: n.name,
          severity: "block",
          message: `${n.name} has a public URL and no check on who calls it.`,
          fix: hasAuth
            ? "Link the Worker to Auth to verify OpenAuth tokens automatically, or put it behind Cloudflare Access."
            : "Link the Worker to an aws.Auth service, verify a token/signature in code, or put it behind Cloudflare Access.",
        });
      }
    }

    if (API_KINDS.has(n.kind)) {
      const routes = (from.get(n.id) ?? []).filter((e) => e.kind === "route");
      for (const e of routes) {
        const auth = e.props.auth;
        // A JWT authorizer is only written for an HTTP API, and only when the stack has an aws.Auth to trust.
        const authed =
          auth === "jwt"
            ? n.kind === "aws.ApiGatewayV2" && hasAuth
            : typeof auth === "string"
              ? AUTHED.has(auth)
              : isObject(auth);
        // A WebSocket is authorised once, when it connects; a later message rides on that connection.
        const needs = n.kind !== "aws.ApiGatewayWebSocket" || routeKey(e) === "$connect";
        if (auth === "jwt" && authed && managedAuths > 1 && !flaggedIssuer.has(n.id)) {
          // The authorizer trusts one sign-in service; with two, which one it is depends on the order of the canvas, and
          // deleting one would silently switch it to the other.
          flaggedIssuer.add(n.id);
          add({
            code: "ambiguous-issuer",
            target: n.id,
            name: n.name,
            severity: "block",
            message: `${n.name} has JWT routes but the stack has ${managedAuths} sign-in services (aws.Auth), so which one it trusts is not decided.`,
            fix: "Keep one aws.Auth, or accept this on purpose after checking which issuer the authorizer uses.",
          });
        }
        if (needs && !authed) {
          add({
            code: "route-unauthenticated",
            target: e.id,
            name: `${n.name} ${routeKey(e)}`.trim(),
            severity: "block",
            message: `${n.name} route "${routeKey(e)}" has no authorizer, so anyone on the internet can call it, even on an AWS domain.`,
            fix:
              n.kind === "aws.ApiGatewayV1"
                ? "Add an IAM, Cognito or Lambda authorizer."
                : "Add a JWT authorizer from aws.Auth (the cheapest), or IAM for service-to-service calls.",
          });
        }
      }
      if (
        n.kind === "aws.ApiGatewayWebSocket" &&
        routes.length > 0 &&
        !routes.some((e) => routeKey(e) === "$connect")
      ) {
        add({
          code: "route-unauthenticated",
          target: n.id,
          name: n.name,
          severity: "block",
          message: `${n.name} has no $connect route, so connections are never authorised.`,
          fix: "Add a $connect route with an authorizer.",
        });
      }
      if (
        hasWildcardOrigin(n.props.cors) &&
        (routes.some((e) => e.props.auth !== undefined) ||
          (isObject(n.props.cors) &&
            Array.isArray(n.props.cors.allowHeaders) &&
            n.props.cors.allowHeaders
              .map((h) => String(h).toLowerCase())
              .includes("authorization")))
      ) {
        add({
          code: "cors-wildcard",
          target: n.id,
          name: n.name,
          severity: "warn",
          message: `${n.name} lets any website call it from a browser. That is safe for bearer tokens, not for cookies.`,
          fix: "Once the site's address is known, list it in cors.allowOrigins.",
        });
      }
    }

    const env = n.props.environment;
    if (isObject(env)) {
      const keys = Object.entries(env)
        .filter(([k, v]) => typeof v === "string" && v.length > 0 && looksSecret(k, v))
        .map(([k]) => k);
      // One finding for the node, naming every variable, so one acceptance is for exactly that set of secrets.
      if (keys.length > 0) {
        add({
          code: "plaintext-secret",
          target: n.id,
          name: n.name,
          severity: "block",
          message: `${n.name} sets ${keys.join(", ")} as plain text in code, which ends up in the repository and the bundle.`,
          fix: "Create an sst.Secret and link it, then read it with Resource.<Name>.value.",
        });
      }
    }

    if (n.link?.include && /actions\s*:\s*\[\s*["'`]\*["'`]/.test(n.link.include)) {
      add({
        code: "wildcard-permission",
        target: n.id,
        name: n.name,
        severity: "warn",
        message: `${n.name} grants every action to whatever links it.`,
        fix: "List only the actions the linked code needs.",
      });
    }
  }

  // A Router publishes whatever it routes to. An API keeps its own authorizers, so it is checked on its own routes.
  for (const e of graph.edges) {
    if (e.kind !== "route") continue;
    const src = byId.get(e.from);
    const to = byId.get(e.to);
    if (src?.kind !== "aws.Router" || !to) continue;
    const exposed: Record<string, [string, string]> = {
      "aws.Bucket": [
        "router-bucket-exposed",
        `${src.name} serves ${to.name} to everyone through CloudFront.`,
      ],
      "aws.Function": [
        "router-function-exposed",
        `${src.name} sends the internet to ${to.name}, which does no sign-in of its own.`,
      ],
      "aws.Service": [
        "router-service-exposed",
        `${src.name} sends the internet to ${to.name}, which does no sign-in of its own.`,
      ],
    };
    const hit = exposed[to.kind];
    if (hit)
      add({
        code: hit[0],
        target: e.id,
        name: `${src.name} ${routeKey(e)}`.trim(),
        severity: "block",
        message: hit[1],
        fix: "Authenticate in the target, or route to an API with an authorizer instead.",
      });
  }

  // A waiver counts only for what it was given for: same target id, same finding, and the target still what it was.
  const fileAbout = new Map<string, string>();
  for (const [raw, text] of Object.entries(files)) {
    const path = raw.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
    if (!path.startsWith("infra/") || path === "infra/app.ts") continue;
    if (!INFRASTRUCTURE.test(text) && !ESCAPE.test(text)) continue;
    const target = `file:${path}`;
    fileAbout.set(target, `file|${path}|${hash(text)}`);
    found.push({
      code: "unverifiable-exposure",
      target,
      name: path,
      severity: "block",
      message: `${path} is hand-written infrastructure that infra/app.ts runs. The designer cannot tell whether it is exposed.`,
      fix: "Draw it on the canvas so it can be checked, or accept it on purpose after reading it.",
    });
  }
  const waivers = new Map(
    (graph.security?.waivers ?? []).map((w) => [`${w.target}\u0000${w.code}`, w.about]),
  );
  return found.map((f) => {
    const about = fileAbout.get(f.target) ?? fingerprint(graph, f.target);
    return { ...f, about, waived: waivers.get(`${f.target}\u0000${f.code}`) === about };
  });
}

/** A short, stable hash of text (FNV-1a), enough to notice that hand-written code changed. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

/**
 * What a node or an edge is, for a waiver to be given to: its kind and name; a route also names where it goes and its
 * path; a hand-written node adds a hash of its code. Renaming, retargeting or editing it makes the waiver stale.
 */
export function fingerprint(graph: Pick<Graph, "nodes" | "edges">, target: string): string {
  const node = graph.nodes.find((n) => n.id === target);
  if (node) {
    if (!node.managed) return `${node.kind}|${node.name}|${hash(node.source ?? "")}`;
    // What makes a managed node exposed: how it is reachable, and which variables hold secrets. Changing any of these
    // after a person accepted the node is a new decision.
    const p = node.props;
    const env = isObject(p.environment) ? p.environment : {};
    const secrets = Object.entries(env)
      .filter(([k, v]) => typeof v === "string" && looksSecret(k, v))
      .map(([k]) => k)
      .sort();
    const exposure = {
      url: p.url,
      domain: p.domain,
      access: p.access,
      public: p.public,
      cors: p.cors,
      secrets,
    };
    return `${node.kind}|${node.name}|${hash(JSON.stringify(exposure))}`;
  }
  const edge = graph.edges.find((e) => e.id === target);
  if (!edge) return "";
  const end = (id: string) => {
    const n = graph.nodes.find((x) => x.id === id);
    return n ? `${n.kind}|${n.name}` : "";
  };
  return `${edge.kind}|${end(edge.from)}|${end(edge.to)}|${String(edge.props.route ?? "")}`;
}

/** What stops a deploy: block-level findings nobody accepted on purpose. */
export const blockingFindings = (findings: readonly SecurityFinding[]): SecurityFinding[] =>
  findings.filter((f) => f.severity === "block" && !f.waived);

/**
 * Findings an assistant can put right itself by changing what it proposes (an "auth" on a route, a private bucket, a
 * Secret instead of a plain value). The rest (a service behind a Router, a hand-written node) are for a person to
 * decide, so they are shown in the panel and hold the deploy, but are not sent back to the model to "fix".
 */
export const REPAIRABLE = new Set([
  "route-unauthenticated",
  "function-url-open",
  "bucket-public",
  "plaintext-secret",
]);
