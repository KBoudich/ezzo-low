import { describe, expect, test } from "bun:test";
import { defaultRoute, emptyGraph, routeAllowed } from "@ezzo-low/graph";
import { emitFile, parse } from "@ezzo-low/sync";
import { applyOps } from "../src";

const ops = (route: string) =>
  [
    { op: "addNode", kind: "aws.ApiGatewayWebSocket", name: "Socket" },
    {
      op: "addNode",
      kind: "aws.Function",
      name: "OnMessage",
      props: { handler: "packages/functions/src/on-message.handler" },
    },
    { op: "connect", from: "Socket", to: "OnMessage", route },
  ] as never;

describe("a WebSocket API is wired to functions like an HTTP API", () => {
  test("routes by message key: $connect, $disconnect, $default or an action name", () => {
    for (const key of ["$connect", "$disconnect", "$default", "sendMessage"]) {
      const r = applyOps(emptyGraph("t"), ops(key));
      expect(r.errors).toEqual([]);
      expect(r.graph.edges.map((e) => e.id)).toContain(`route:n1->n2:${key}`);
    }
  });

  test("an HTTP route is not a message key, and says what is expected", () => {
    const r = applyOps(emptyGraph("t"), ops("GET /chat"));
    expect(r.errors.join(" ")).toContain("route key");
    expect(routeAllowed("aws.ApiGatewayWebSocket", "GET /chat")).toBe(false);
    expect(routeAllowed("aws.ApiGatewayV2", "$connect")).toBe(false);
    expect(routeAllowed("aws.ApiGatewayV2", "GET /chat")).toBe(true);
    expect(routeAllowed("aws.Router", "/api/*")).toBe(true);
  });

  test("a new connection starts with a route that fits its source", () => {
    expect(defaultRoute("aws.ApiGatewayWebSocket", "OnMessage")).toBe("$default");
    expect(defaultRoute("aws.ApiGatewayV2", "OnMessage")).toBe("GET /on-message");
    expect(defaultRoute("aws.Router", "OnMessage")).toBe("/on-message/*");
  });

  test("the code it writes reads back to the same connections", () => {
    const g = applyOps(emptyGraph("t"), ops("$connect")).graph;
    const code = emitFile(g);
    expect(code).toContain('socket.route("$connect"');
    const back = parse(code, g).graph;
    expect(back.edges.map((e) => e.id).sort()).toEqual(g.edges.map((e) => e.id).sort());
  });
});
