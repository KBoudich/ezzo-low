import { expect, test } from "bun:test";
import type { Graph } from "@ezzo-low/graph";
import { emptyGraph } from "@ezzo-low/graph";
import { filesAfterStackRestore, filesUnder, replaceSite, siteRoots } from "../src/siteScope";

const withSites = (...paths: string[]): Graph => ({
  ...emptyGraph("x"),
  nodes: paths.map((path, i) => ({
    id: `n${i}`,
    kind: "aws.StaticSite",
    name: `Site${i}`,
    props: { path },
    position: { x: 0, y: 0 },
    managed: true,
  })),
});

test("a site's folder is found on the canvas, and other components have none", () => {
  const g = withSites("packages/web", "packages/admin");
  g.nodes.push({
    id: "f",
    kind: "aws.Function",
    name: "F",
    props: { handler: "a.b" },
    position: { x: 0, y: 0 },
    managed: true,
  });
  expect(siteRoots(g)).toEqual(["packages/web/", "packages/admin/"]);
});

test("only files inside the folder count: a sibling with the same start does not", () => {
  const files = { "packages/web/a.ts": "1", "packages/webx/b.ts": "2", "infra/c.ts": "3" };
  expect(filesUnder(files, "packages/web/")).toEqual({ "packages/web/a.ts": "1" });
});

test("replacing a site removes the files it no longer has and leaves everything else alone", () => {
  const files = { "packages/web/old.ts": "1", "packages/web/keep.ts": "2", "infra/c.ts": "3" };
  expect(replaceSite(files, "packages/web/", { "packages/web/keep.ts": "old" })).toEqual({
    "infra/c.ts": "3",
    "packages/web/keep.ts": "old",
  });
});

test("going back on the stack keeps a page that exists both then and now", () => {
  const graph = withSites("packages/web");
  const current = { "packages/web/Page.tsx": "new page", "functions/a.ts": "new handler" };
  const snapshot = { "packages/web/Page.tsx": "old page", "functions/a.ts": "old handler" };
  expect(filesAfterStackRestore(current, snapshot, graph, graph)).toEqual({
    "packages/web/Page.tsx": "new page",
    "functions/a.ts": "old handler",
  });
});

test("going back past a site's creation removes its files, and past its removal brings them back", () => {
  const none = emptyGraph("x");
  const one = withSites("packages/web");
  // The site was added after the snapshot: it goes with its component.
  expect(
    filesAfterStackRestore({ "packages/web/a.ts": "now" }, { "f.ts": "then" }, one, none),
  ).toEqual({ "f.ts": "then" });
  // The site was removed after the snapshot: it comes back as it was.
  expect(
    filesAfterStackRestore(
      { "f.ts": "now" },
      { "packages/web/a.ts": "then", "f.ts": "then" },
      none,
      one,
    ),
  ).toEqual({ "packages/web/a.ts": "then", "f.ts": "then" });
});
