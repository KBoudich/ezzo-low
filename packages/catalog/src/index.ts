import { CUSTOM_KIND } from "@ezzo-low/graph";
import data from "./catalog.json";
import { frontends } from "./frontends";
import type { Component, ConnectionRule } from "./types";

export { type Frontend, frontends, isFrontend } from "./frontends";
export type { Component, ConnectionRule, Control, Prop } from "./types";

/** The SST version this catalog was extracted from. */
export const sstVersion: string = data.sstVersion;

export const components: ReadonlyMap<string, Component> = new Map(
  (data.components as Component[]).map((c) => [c.kind, c]),
);

export const kindByCtor: ReadonlyMap<string, string> = new Map(
  [...components.values()].map((c) => [c.ctor, c.kind]),
);

const LINK: ConnectionRule = { kind: "link", syntax: "inline-array", prop: "link", to: "*" };

/**
 * Connections that types alone cannot tell us about: SST's sources say `queue.subscribe`
 * exists, not that it means "this function consumes this queue". Written by hand per component.
 * A component listed here uses exactly these rules.
 */
const handWritten: Record<string, ConnectionRule[]> = {
  "aws.Function": [LINK],
  "aws.ApiGatewayV2": [
    { kind: "route", syntax: "call", method: "route", argProp: "route", to: ["aws.Function"] },
  ],
  "aws.Queue": [{ kind: "subscribe", syntax: "call", method: "subscribe", to: ["aws.Function"] }],
  "aws.Cron": [{ kind: "schedule", syntax: "inline-arn", prop: "function", to: ["aws.Function"] }],
};

/** Things with a public URL a frontend can be pointed at. */
const HAS_URL = ["aws.ApiGatewayV2"];

/**
 * The connections a component kind can start, most specific first.
 * A frontend connected to an API gets the API's URL; anything with a `link` prop can link.
 */
export function rulesFor(kind: string): ConnectionRule[] {
  const own = handWritten[kind];
  if (own) return own;
  const rules: ConnectionRule[] = [];
  const frontend = frontends[kind];
  if (frontend) {
    rules.push({
      kind: "url",
      syntax: "inline-env",
      prop: "environment",
      env: frontend.env,
      to: HAS_URL,
    });
  }
  if (components.get(kind)?.props.some((p) => p.name === "link")) rules.push(LINK);
  return rules;
}

type End = { kind: string; managed: boolean };

/** Can `to` be the target of a link? Custom code is assumed linkable: we cannot know. */
export function isLinkable(to: End): boolean {
  return !to.managed || to.kind === CUSTOM_KIND || !!components.get(to.kind)?.linkable;
}

/** The rule for a connection from one component to another, or undefined if there is none. */
export function connectionRule(from: End, to: End): ConnectionRule | undefined {
  if (!from.managed) return undefined;
  return rulesFor(from.kind).find((r) => (r.to === "*" ? isLinkable(to) : r.to.includes(to.kind)));
}

export const label = (kind: string) => kind.split(".")[1] ?? kind;
export const namespace = (kind: string) => kind.split(".")[0] ?? CUSTOM_KIND;
