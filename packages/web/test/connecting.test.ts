import { describe, expect, test } from "bun:test";
import { emptyGraph, type Graph, makeEdge } from "@ezzo-low/graph";
import { badgeText, markTargets } from "../src/connecting";

const node = (id: string, kind: string, name: string, managed = true) => ({
  id,
  kind,
  name,
  managed,
  position: { x: 0, y: 0 },
  props: {},
});

const graph = (): Graph => {
  const g = emptyGraph("t");
  g.nodes.push(
    node("api", "aws.ApiGatewayV2", "Api"),
    node("fn", "aws.Function", "Fn"),
    node("files", "aws.Bucket", "Files"),
    node("table", "aws.Dynamo", "Table"),
    node("web", "aws.StaticSite", "Web"),
    node("mine", "custom", "Mine", false),
  );
  return g;
};

const words = (g: Graph, id: string, side: "source" | "target") =>
  Object.fromEntries([...markTargets(g, id, side)].map(([k, m]) => [k, badgeText(m) ?? "-"]));

describe("what a drag shows on every other node", () => {
  test("from an API: functions take a route, the bucket is reached through one", () => {
    expect(words(graph(), "api", "source")).toEqual({
      fn: "route",
      files: "via a Function",
      table: "via a Function",
      web: "other way",
      // A route can only go to a Function, so custom code is simply not a target here.
      mine: "-",
    });
  });

  test("from a function: tables and buckets take a link", () => {
    const m = words(graph(), "fn", "source");
    expect(m.files).toBe("link");
    expect(m.table).toBe("link");
    // An API is linkable too (a function can read its URL).
    expect(m.api).toBe("link");
    // Custom code might be linkable: said as "maybe", not promised.
    expect(m.mine).toBe("maybe");
  });

  test("dragging from the bucket's own input side asks who could reach it", () => {
    const m = words(graph(), "files", "target");
    // A function can link it; the API only through a function.
    expect(m.fn).toBe("link");
    expect(m.api).toBe("via a Function");
  });

  test("a site connects to the API and to sign-in with the same kind", () => {
    const g = graph();
    g.nodes.push(node("auth", "aws.Auth", "Auth"));
    const m = words(g, "web", "source");
    expect(m.api).toBe("url");
    expect(m.auth).toBe("url");
  });

  test("it says when a drop would replace a connection the component already has", () => {
    const g = graph();
    g.edges.push(makeEdge({ kind: "url", from: "web", to: "api", props: {} }));
    expect(words(g, "web", "source").api).toBe("url · replaces");
  });

  test("custom code as the source locks everything, and the dragged node is not marked", () => {
    const m = markTargets(graph(), "mine", "source");
    expect([...m.values()].every((x) => x.state === "cannot")).toBe(true);
    expect(m.has("mine")).toBe(false);
  });
});
