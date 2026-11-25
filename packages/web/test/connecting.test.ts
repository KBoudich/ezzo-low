import { describe, expect, test } from "bun:test";
import { emptyGraph, type Graph, makeEdge } from "@ezzo-low/graph";
import { badgeText, connectionView, markTargets } from "../src/connecting";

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

describe("what the inspector says about a selected component", () => {
  const names = (o: { name: string; text: string }[]) =>
    Object.fromEntries(o.map((x) => [x.name, x.text]));

  test("an API reaches a function by a route and a bucket through one, in the words a drag uses", () => {
    const v = connectionView(graph(), "api");
    expect(names(v.outgoing)).toEqual({
      Fn: "route",
      Files: "via a Function",
      Table: "via a Function",
    });
    // It agrees with the drag, node for node.
    const drag = words(graph(), "api", "source");
    for (const o of v.outgoing) expect(o.text).toBe(drag[o.id]);
  });

  test("a function can link tables, buckets and the API, and custom code maybe", () => {
    const v = connectionView(graph(), "fn");
    expect(names(v.outgoing)).toMatchObject({
      Files: "link",
      Table: "link",
      Api: "link",
      Mine: "maybe",
    });
    expect(v.outgoing.find((o) => o.name === "Mine")?.kind).toBe("custom code");
  });

  test("a refused choice is never listed", () => {
    const v = connectionView(graph(), "api");
    // The site and custom code are not targets of a route.
    expect(v.outgoing.map((o) => o.id)).not.toContain("web");
    expect(v.outgoing.map((o) => o.id)).not.toContain("mine");
  });

  test("what can connect to a bucket: a function, by a link", () => {
    const v = connectionView(graph(), "files");
    expect(v.incoming.find((o) => o.name === "Fn")?.text).toBe("link");
  });

  test("an API with no function on the canvas needs one for its routes", () => {
    const g = emptyGraph("t");
    g.nodes.push(node("api", "aws.ApiGatewayV2", "Api"), node("files", "aws.Bucket", "Files"));
    const v = connectionView(g, "api");
    expect(v.needs.find((n) => n.kind === "route")?.accepts).toContain("Function");
    // With a function added, that need is met.
    g.nodes.push(node("fn", "aws.Function", "Fn"));
    expect(connectionView(g, "api").needs.find((n) => n.kind === "route")).toBeUndefined();
  });

  test("a Pulumi bucket is linked from a function and offers no connections of its own", () => {
    const g = graph();
    g.nodes.push(node("pb", "pulumi:aws.s3.BucketV2", "Plain"));
    const v = connectionView(g, "pb");
    expect(v.outgoing).toEqual([]);
    expect(v.incoming.find((o) => o.name === "Fn")?.text).toBe("link");
    // A Cloudflare resource is not linkable at all.
    g.nodes.push(node("cf", "pulumi:cloudflare.Record", "Dns"));
    expect(connectionView(g, "cf").incoming).toEqual([]);
  });

  test("custom code is locked and offers nothing", () => {
    const v = connectionView(graph(), "mine");
    expect(v.locked).toBe(true);
    expect(v.outgoing).toEqual([]);
    expect(v.needs).toEqual([]);
  });

  test("an unknown id says nothing", () => {
    expect(connectionView(graph(), "nope")).toEqual({
      locked: false,
      outgoing: [],
      incoming: [],
      needs: [],
    });
  });
});

describe("already-connected options", () => {
  test("a connection that exists is flagged, so the list can say so", () => {
    const g = graph();
    g.edges.push(makeEdge({ kind: "link", from: "fn", to: "files", props: {} }));
    const v = connectionView(g, "fn");
    expect(v.outgoing.find((o) => o.id === "files")?.connected).toBe(true);
    expect(v.outgoing.find((o) => o.id === "table")?.connected).toBe(false);
  });
});
