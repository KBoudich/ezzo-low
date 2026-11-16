import { emptyGraph, type Graph } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";

const empty = emptyGraph("ai-eval");
const has = (g: Graph, kind: string, min = 1) =>
  g.nodes.filter((n) => n.kind === kind).length >= min;
const edge = (g: Graph, kind: string, min = 1) =>
  g.edges.filter((e) => e.kind === kind).length >= min;
const node = (g: Graph, name: string) => g.nodes.find((n) => n.name === name);

export type Case = {
  id: string;
  start: Graph;
  request: string /** Does the result do what was asked? Returns problems found. */;
  check: (g: Graph) => string[];
};

const expect = (...checks: [boolean, string][]) =>
  checks.filter(([ok]) => !ok).map(([, msg]) => msg);

const isSite = (kind: string) => kind === "aws.Astro" || kind === "aws.StaticSite";

export const cases: Case[] = [
  {
    id: "fullstack-notes",
    start: empty,
    request:
      "A notes app with a web frontend: people can add a note and see all notes. Store notes in a table.",
    check: (g) => {
      const sites = g.nodes.filter((n) => isSite(n.kind)).map((n) => n.id);
      return expect(
        [sites.length === 1, "not exactly one frontend"],
        [edge(g, "url"), "the frontend is not connected to the API"],
        [edge(g, "route", 2), "fewer than 2 routes"],
        [has(g, "aws.Dynamo"), "no table"],
        [edge(g, "link"), "no function is linked to the table"],
        [
          !g.edges.some((e) => sites.includes(e.from) && e.kind !== "url"),
          "the frontend is wired straight to a backend resource",
        ],
      );
    },
  },
  {
    id: "add-frontend",
    start: sample,
    request: "Add a single-page React app for the orders API.",
    check: (g) =>
      expect(
        [
          g.nodes.filter((n) => n.kind === "aws.StaticSite").length === 1,
          "no React static site added",
        ],
        [edge(g, "url"), "the frontend is not connected to the API"],
        [g.nodes.length === sample.nodes.length + 1, "changed more components than asked"],
      ),
  },
  {
    id: "todo-api",
    start: empty,
    request: "A todo API: create a todo, list todos, and delete one. Store them in a table.",
    check: (g) =>
      expect(
        [has(g, "aws.ApiGatewayV2"), "no API"],
        [has(g, "aws.Dynamo"), "no table"],
        [has(g, "aws.Function"), "no function"],
        [edge(g, "route", 3), "fewer than 3 routes"],
        [edge(g, "link"), "no function is linked to the table"],
      ),
  },
  {
    id: "image-pipeline",
    start: empty,
    request:
      "Users upload images through an API. Uploads go to a bucket, then a queue triggers a worker that makes thumbnails into a second bucket.",
    check: (g) =>
      expect(
        [has(g, "aws.Bucket", 2), "fewer than 2 buckets"],
        [has(g, "aws.Queue"), "no queue"],
        [edge(g, "subscribe"), "nothing subscribes to the queue"],
        [edge(g, "route"), "no route"],
        [
          g.edges.some(
            (e) => e.kind === "link" && g.nodes.find((n) => n.id === e.to)?.kind === "aws.Queue",
          ),
          "no function is linked to the queue to send to it",
        ],
      ),
  },
  {
    id: "nightly-report",
    start: empty,
    request:
      "Every night at 3am UTC, a job reads orders from a table and writes a CSV report to a bucket.",
    check: (g) =>
      expect(
        [has(g, "aws.Cron"), "no cron"],
        [edge(g, "schedule"), "cron runs nothing"],
        [edge(g, "link", 2), "the job is not linked to both the table and the bucket"],
        [
          g.nodes.some((n) => n.kind === "aws.Cron" && /cron\(0 3 /.test(String(n.props.schedule))),
          "schedule is not 03:00 UTC",
        ],
      ),
  },
  {
    id: "edit-existing",
    start: sample,
    request:
      "Add an endpoint to get one order by id. Also give the CreateOrder function 1 GB of memory and stop it using the Receipts bucket.",
    check: (g) =>
      expect(
        [
          g.edges.some(
            (e) => e.kind === "route" && /^GET \/orders\/\{\w+\}$/.test(String(e.props.route)),
          ),
          "no GET /orders/{id} route",
        ],
        [
          /^(1024 MB|1 GB)$/.test(String(node(g, "CreateOrder")?.props.memory)),
          "CreateOrder memory not 1 GB",
        ],
        [!g.edges.some((e) => e.id === "link:n2->n4"), "CreateOrder still linked to Receipts"],
        [g.nodes.length === sample.nodes.length + 1, "changed more components than asked"],
        [!!node(g, "Receipts") && !!node(g, "Nightly"), "removed something that should stay"],
      ),
  },
  {
    id: "remove-feature",
    start: sample,
    request: "We no longer need the nightly cleanup. Remove it completely.",
    check: (g) =>
      expect(
        [!node(g, "Nightly"), "cron still there"],
        [!node(g, "Cleanup"), "cleanup function still there"],
        [g.nodes.length === sample.nodes.length - 2, "removed the wrong number of components"],
      ),
  },
];
