import { type Edge, type Graph, type Node, nextNodeId } from "@ezzo-low/graph";
import type { SecurityFinding } from "./security";

/** The OpenAuth server's handler: what the playbook gives `aws.Auth` by default. */
const AUTH_HANDLER = "packages/functions/src/auth.handler";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** An unused component name: "Auth", then "Auth2". */
function freeName(g: Pick<Graph, "nodes">, base: string): string {
  const taken = new Set(g.nodes.map((n) => n.name.toLowerCase()));
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base}${i}`;
  return name;
}

/** The sign-in service of the stack, added below the other components when there is none. */
function withAuth(g: Graph): Graph {
  if (g.nodes.some((n) => n.kind === "aws.Auth" && n.managed)) return g;
  const lowest = Math.max(0, ...g.nodes.map((n) => n.position.y));
  const auth: Node = {
    id: nextNodeId(g),
    kind: "aws.Auth",
    name: freeName(g, "Auth"),
    props: { issuer: AUTH_HANDLER },
    position: { x: 0, y: lowest + 160 },
    managed: true,
  };
  return { ...g, nodes: [...g.nodes, auth] };
}

const setRouteAuth = (g: Graph, edgeId: string, auth: "iam" | "jwt"): Graph => ({
  ...g,
  edges: g.edges.map((e): Edge => (e.id === edgeId ? { ...e, props: { ...e.props, auth } } : e)),
});

/**
 * The cheapest way to put a finding right, or undefined when it needs a person's judgement (a hand-written node, a
 * raw resource, a secret to move). Pure: the designer applies the result as one undoable edit.
 *
 * - A user-facing HTTP API route gets the stack's `aws.Auth` as a JWT authorizer (added when missing): serverless, no
 *   idle cost, and the checks are free. A WebSocket's `$connect` gets IAM, since it has no JWT authorizer.
 * - A function URL gets IAM authorisation, which is for a service calling another service.
 * - A public bucket goes back to private.
 */
export function fixSecurityFinding(g: Graph, finding: SecurityFinding): Graph | undefined {
  if (finding.code === "route-unauthenticated") {
    const edge = g.edges.find((e) => e.id === finding.target);
    if (!edge) return undefined;
    const api = g.nodes.find((n) => n.id === edge.from);
    if (api?.kind === "aws.ApiGatewayV2") return setRouteAuth(withAuth(g), edge.id, "jwt");
    if (api?.kind === "aws.ApiGatewayWebSocket") return setRouteAuth(g, edge.id, "iam");
    return undefined;
  }
  if (finding.code === "function-url-open") {
    const node = g.nodes.find((n) => n.id === finding.target);
    if (node?.kind !== "aws.Function") return undefined;
    const url = isObject(node.props.url) ? node.props.url : {};
    return {
      ...g,
      nodes: g.nodes.map((n) =>
        n.id === node.id
          ? { ...n, props: { ...n.props, url: { ...url, authorization: "iam" } } }
          : n,
      ),
    };
  }
  if (finding.code === "bucket-public") {
    const node = g.nodes.find((n) => n.id === finding.target);
    if (node?.kind !== "aws.Bucket") return undefined;
    const { access: _access, public: _public, ...rest } = node.props;
    return { ...g, nodes: g.nodes.map((n) => (n.id === node.id ? { ...n, props: rest } : n)) };
  }
  return undefined;
}

/** Applies every fix that can be applied, one finding at a time, so a shared Auth is added once. */
export function fixAllSecurityFindings(g: Graph, findings: readonly SecurityFinding[]): Graph {
  return findings.reduce((acc, f) => (f.waived ? acc : (fixSecurityFinding(acc, f) ?? acc)), g);
}
