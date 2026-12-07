import { expect, test } from "bun:test";
import { type Edge, type Graph, makeEdge, type Node } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import {
  blockingFindings,
  fixAllSecurityFindings,
  fixSecurityFinding,
  securityFindings,
} from "../src";

const node = (id: string, kind: string, props: Record<string, unknown> = {}): Node => ({
  id,
  kind,
  name: id,
  props,
  position: { x: 0, y: 0 },
  managed: true,
});
const edge = (kind: Edge["kind"], from: string, to: string, props: Record<string, unknown> = {}) =>
  makeEdge({ kind, from, to, props });
const g = (nodes: Node[], edges: Edge[] = []): Graph => ({
  version: 1,
  app: { name: "x", region: "eu-west-1", home: "aws" },
  nodes,
  edges,
});

test("the starter's open routes are fixed by one shared aws.Auth and no finding is left", () => {
  const findings = securityFindings(sample);
  expect(findings.length).toBeGreaterThan(0);
  const fixed = fixAllSecurityFindings(sample, findings);
  expect(fixed.nodes.filter((n) => n.kind === "aws.Auth")).toHaveLength(1);
  expect(fixed.edges.filter((e) => e.kind === "route").every((e) => e.props.auth === "jwt")).toBe(
    true,
  );
  expect(blockingFindings(securityFindings(fixed))).toEqual([]);
});

test("an existing aws.Auth is reused, never duplicated", () => {
  const base = g(
    [node("a", "aws.ApiGatewayV2"), node("f", "aws.Function"), node("au", "aws.Auth")],
    [edge("route", "a", "f", { route: "GET /x" })],
  );
  const fixed = fixAllSecurityFindings(base, securityFindings(base));
  expect(fixed.nodes.filter((n) => n.kind === "aws.Auth")).toHaveLength(1);
});

test("a function URL gets IAM and keeps its other settings", () => {
  const base = g([node("f", "aws.Function", { url: { cors: false } })]);
  const [finding] = securityFindings(base);
  const fixed = fixSecurityFinding(base, finding!)!;
  expect(fixed.nodes[0]?.props.url).toEqual({ cors: false, authorization: "iam" });
  expect(securityFindings(fixed)).toEqual([]);
});

test("a public bucket goes back to private", () => {
  const base = g([node("b", "aws.Bucket", { access: "public", versioning: true })]);
  const fixed = fixSecurityFinding(base, securityFindings(base)[0]!)!;
  expect(fixed.nodes[0]?.props).toEqual({ versioning: true });
});

test("a WebSocket $connect gets IAM, since it has no JWT authorizer", () => {
  const base = g(
    [node("w", "aws.ApiGatewayWebSocket"), node("f", "aws.Function")],
    [edge("route", "w", "f", { route: "$connect" })],
  );
  const fixed = fixAllSecurityFindings(base, securityFindings(base));
  expect(fixed.edges[0]?.props.auth).toBe("iam");
});

test("what needs judgement has no automatic fix", () => {
  const base = g([node("f", "aws.Function", { environment: { API_KEY: "x" } })]);
  expect(fixSecurityFinding(base, securityFindings(base)[0]!)).toBeUndefined();
});

test("a new Auth gets a name that is free", () => {
  const base = g(
    [
      node("a", "aws.ApiGatewayV2"),
      node("f", "aws.Function"),
      { ...node("x", "aws.Queue"), name: "Auth" },
    ],
    [edge("route", "a", "f", { route: "GET /x" })],
  );
  const fixed = fixAllSecurityFindings(base, securityFindings(base));
  expect(fixed.nodes.find((n) => n.kind === "aws.Auth")?.name).toBe("Auth2");
});
