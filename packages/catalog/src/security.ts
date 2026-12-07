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
  /** A person accepted this one on purpose (see `SecurityWaiver`). */
  waived: boolean;
};

const AUTHED = new Set(["iam", "jwt", "custom"]);
const API_KINDS = new Set(["aws.ApiGatewayV2", "aws.ApiGatewayV1", "aws.ApiGatewayWebSocket"]);
const SECRET_KEY = /(secret|password|passwd|token|api[_-]?key|private[_-]?key|credential)/i;
/** Hand-written code that touches how something is exposed or authorised cannot be checked. */
const EXPOSURE_WORDS =
  /\b(url\s*:|FunctionUrl|transform\s*:|addAuthorizer|authorization|public\s*:|cors\s*:)/;
/** Raw Pulumi resources that put something on the internet or open it up. */
const RAW_EXPOSURE =
  /^pulumi:(aws\.(lambda\.FunctionUrl|apigatewayv2\.|apigateway\.|s3\.BucketPolicy|s3\.BucketPublicAccessBlock|cloudfront\.|lb\.|alb\.|appsync\.GraphQLApi)|cloudflare\.(Worker|Workers?Script|Record|Route))/;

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
): SecurityFinding[] {
  const found: Omit<SecurityFinding, "waived">[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const add = (f: Omit<SecurityFinding, "waived">) => found.push(f);

  for (const n of graph.nodes) {
    if (!n.managed) {
      if (EXPOSURE_WORDS.test(n.source ?? "")) {
        add({
          code: "unverifiable-exposure",
          target: n.id,
          name: n.name,
          severity: "block",
          message: `${n.name} is hand-written code that sets a URL, authorisation, access or CORS. The designer cannot check it.`,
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
      const behindAlb = graph.edges.some((e) => e.kind === "ref" && e.from === n.id);
      if (n.props.public !== undefined || n.props.loadBalancer !== undefined || behindAlb) {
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
      const inbound = graph.edges.some((e) => e.to === n.id && e.kind === "url");
      if (n.props.url === true || isObject(n.props.url) || inbound) {
        add({
          code: "worker-url-public",
          target: n.id,
          name: n.name,
          severity: "block",
          message: `${n.name} has a public URL and no check on who calls it.`,
          fix: "Verify a token or signature in the Worker, or put it behind Cloudflare Access.",
        });
      }
    }

    if (API_KINDS.has(n.kind)) {
      const routes = graph.edges.filter((e) => e.kind === "route" && e.from === n.id);
      for (const e of routes) {
        const auth = e.props.auth;
        const authed = typeof auth === "string" ? AUTHED.has(auth) : isObject(auth);
        // A WebSocket is authorised once, when it connects; a later message rides on that connection.
        const needs = n.kind !== "aws.ApiGatewayWebSocket" || routeKey(e) === "$connect";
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
      for (const [key, value] of Object.entries(env)) {
        if (SECRET_KEY.test(key) && typeof value === "string" && value.length > 0) {
          add({
            code: "plaintext-secret",
            target: n.id,
            name: n.name,
            severity: "block",
            message: `${n.name} sets ${key} as plain text in code, which ends up in the repository and the bundle.`,
            fix: "Create an sst.Secret and link it, then read it with Resource.<Name>.value.",
          });
        }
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

  // A Router publishes whatever it routes to: a bucket is served to everyone.
  for (const e of graph.edges) {
    if (e.kind !== "route") continue;
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (from?.kind === "aws.Router" && to?.kind === "aws.Bucket") {
      add({
        code: "router-bucket-exposed",
        target: e.id,
        name: `${from.name} ${routeKey(e)}`.trim(),
        severity: "block",
        message: `${from.name} serves ${to.name} to everyone through CloudFront.`,
        fix: "Serve only files meant to be public, or sign the URLs.",
      });
    }
  }

  const waived = new Set((graph.security?.waivers ?? []).map((w) => `${w.target}\u0000${w.code}`));
  return found.map((f) => ({ ...f, waived: waived.has(`${f.target}\u0000${f.code}`) }));
}

/** What stops a deploy: block-level findings nobody accepted on purpose. */
export const blockingFindings = (findings: readonly SecurityFinding[]): SecurityFinding[] =>
  findings.filter((f) => f.severity === "block" && !f.waived);
