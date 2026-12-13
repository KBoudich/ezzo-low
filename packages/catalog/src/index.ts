import { CUSTOM_KIND } from "@ezzo-low/graph";
import data from "./catalog.json";
import { frontends, isFrontend } from "./frontends";
import { isPulumiKind, pulumiClassOf, pulumiProviderOf } from "./pulumi";
import type { Component, ConnectionRule } from "./types";

export {
  authEnvOf,
  type Frontend,
  frontends,
  isFrontend,
  noStarterNote,
} from "./frontends";
export { type IdleCostWarning, idleCostWarnings } from "./idle-cost";
export { METHOD_STATUS, type MethodStatus } from "./methods";
export {
  blockingFindings,
  fingerprint,
  REPAIRABLE,
  type SecurityFinding,
  securityFindings,
} from "./security";
export { fixAllSecurityFindings, fixSecurityFinding } from "./security-fix";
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

const SUBSCRIBE_NAMED: ConnectionRule = {
  kind: "subscribe",
  syntax: "call",
  method: "subscribe",
  named: true,
  to: ["aws.Function"],
};

/**
 * Connections that types alone cannot tell us about: SST's sources say `queue.subscribe`
 * exists, not that it means "this function consumes this queue". Written by hand per component.
 */
const handWritten: Record<string, ConnectionRule[]> = {
  "aws.ApiGatewayV2": [
    { kind: "route", syntax: "call", method: "route", argProp: "route", to: ["aws.Function"] },
  ],
  // A WebSocket API routes a message key ("$connect", "$default", "sendMessage") to a function, like an HTTP API does.
  "aws.ApiGatewayWebSocket": [
    { kind: "route", syntax: "call", method: "route", argProp: "route", to: ["aws.Function"] },
  ],
  "aws.Service": [
    { kind: "ref", syntax: "inline-ref", prop: "loadBalancer.instance", to: ["aws.Alb"] },
  ],
  "aws.Router": [
    {
      kind: "route",
      syntax: "call",
      method: "route",
      argProp: "route",
      targetForm: "url",
      to: ["aws.ApiGatewayV2", "aws.Service"],
    },
    {
      kind: "route",
      syntax: "call",
      method: "routeBucket",
      argProp: "route",
      targetForm: "component",
      to: ["aws.Bucket"],
    },
  ],
  "aws.Queue": [{ kind: "subscribe", syntax: "call", method: "subscribe", to: ["aws.Function"] }],
  // SST allows one subscriber per bucket with these methods (a second one throws at deploy).
  "aws.Bucket": [
    { kind: "subscribe", syntax: "call", method: "subscribe", single: true, to: ["aws.Function"] },
  ],
  "aws.SnsTopic": [SUBSCRIBE_NAMED],
  // A stream is read by a function: `stream.subscribe("Name", fn.arn)`, the same named form as a topic.
  "aws.KinesisStream": [SUBSCRIBE_NAMED],
  // A table's change stream: same named form, and SST throws unless the table sets `stream`.
  "aws.Dynamo": [SUBSCRIBE_NAMED],
  "aws.Bus": [SUBSCRIBE_NAMED],
  "aws.Cron": [{ kind: "schedule", syntax: "inline-arn", prop: "function", to: ["aws.Function"] }],
  // SST's current scheduler (EventBridge Scheduler); Cron above is deprecated but kept so existing stacks still open.
  "aws.CronV2": [
    { kind: "schedule", syntax: "inline-arn", prop: "function", to: ["aws.Function"] },
  ],
  "cloudflare.Queue": [
    {
      kind: "subscribe",
      syntax: "call",
      method: "subscribe",
      inlineWorker: true,
      single: true,
      to: ["cloudflare.Worker"],
    },
  ],
  "cloudflare.Cron": [
    { kind: "schedule", syntax: "inline-handler", prop: "worker", to: ["cloudflare.Worker"] },
  ],
};

/** An API's `link` applies to every route handler, which the canvas shows on the functions instead. */
const NO_LINK = new Set(["aws.ApiGatewayV2"]);

/** Things with a public URL a frontend can be pointed at. */
const HAS_URL = ["aws.ApiGatewayV2", "cloudflare.Worker"];

/** Is this a component a frontend can be pointed at by its URL: an API or a Worker? */
export const hasApiUrl = (kind: string) => HAS_URL.includes(kind);

/**
 * Props that take another component itself, such as `vpc: Vpc` or `cluster: Cluster`.
 * Found from the prop's type: its first alternative names a component in the same namespace.
 */
function refRules(kind: string): ConnectionRule[] {
  const ns = kind.split(".")[0];
  const rules: ConnectionRule[] = [];
  for (const p of components.get(kind)?.props ?? []) {
    const first = p.type.split("|")[0]?.trim();
    const target = `${ns}.${first}`;
    if (first && components.has(target)) {
      rules.push({ kind: "ref", syntax: "inline-ref", prop: p.name, to: [target] });
    }
  }
  return rules;
}

const cache = new Map<string, ConnectionRule[]>();

/**
 * The connections a component kind can start, most specific first: hand-written ones, a
 * frontend's API URL, component-valued props, and `link` for anything that has that prop.
 */
export function rulesFor(kind: string): ConnectionRule[] {
  const known = cache.get(kind);
  if (known) return known;
  const rules: ConnectionRule[] = [...(handWritten[kind] ?? [])];
  const frontend = frontends[kind];
  if (frontend) {
    rules.push({
      kind: "url",
      syntax: "inline-env",
      prop: "environment",
      env: frontend.env,
      to: HAS_URL,
    });
    // The sign-in server's URL, in the same environment object, so the site can send people to sign in.
    rules.push({
      kind: "url",
      syntax: "inline-env",
      prop: "environment",
      env: frontend.env.replace(/_API_URL$/, "_AUTH_URL"),
      to: ["aws.Auth"],
    });
  }
  rules.push(...refRules(kind));
  const hasLink = components.get(kind)?.props.some((p) => p.name === "link");
  if (hasLink && !NO_LINK.has(kind)) rules.push(LINK);
  cache.set(kind, rules);
  return rules;
}

/** Written as a single value in code, so a source can have only one such connection per rule. */
export const isSingle = (rule: ConnectionRule) =>
  rule.syntax === "inline-arn" ||
  rule.syntax === "inline-env" ||
  rule.syntax === "inline-ref" ||
  rule.syntax === "inline-handler" ||
  (rule.syntax === "call" && rule.single === true);

/** The props an edge made by this rule carries. */
export function edgeProps(rule: ConnectionRule, route?: string): Record<string, unknown> {
  if (rule.syntax === "inline-ref") return { prop: rule.prop };
  if (rule.syntax === "call" && rule.argProp) return { [rule.argProp]: route };
  return {};
}

/** Does this edge belong to this rule? Several "ref" rules differ only by prop. */
export function ruleMatches(
  rule: ConnectionRule,
  edge: { kind: string; props: Record<string, unknown> },
): boolean {
  if (rule.kind !== edge.kind) return false;
  return rule.syntax !== "inline-ref" || rule.prop === edge.props.prop;
}

/**
 * The rule an edge belongs to: the first of its source's rules it fits. Two rules can share a kind and a prop
 * (a site's API URL and its sign-in URL are both "url" in `environment`); a managed target's kind tells them
 * apart, and a custom-code target, whose kind says nothing, belongs to the first only, so it is never
 * written under two names.
 */
export function ownerRule(
  fromKind: string,
  edge: { kind: string; props: Record<string, unknown> },
  target: { kind: string; managed: boolean } | undefined,
): ConnectionRule | undefined {
  return rulesFor(fromKind).find(
    (rule) =>
      ruleMatches(rule, edge) &&
      (rule.to === "*" || !target || !target.managed || rule.to.includes(target.kind)),
  );
}

/** Is this edge one of this rule's? See ownerRule. */
export function ruleOwns(
  rule: ConnectionRule,
  fromKind: string,
  edge: { kind: string; props: Record<string, unknown> },
  target: { kind: string; managed: boolean } | undefined,
): boolean {
  return ownerRule(fromKind, edge, target) === rule;
}

type End = { kind: string; managed: boolean; props?: Record<string, unknown> };

/** Can `to` be the target of a link? Custom code is assumed linkable: we cannot know. */
export function isLinkable(to: End): boolean {
  return (
    !to.managed ||
    to.kind === CUSTOM_KIND ||
    // A Pulumi resource of AWS is linked through an `sst.Linkable` the designer writes next to it (see sync's emit).
    pulumiProviderOf(to.kind) === "aws" ||
    !!components.get(to.kind)?.linkable
  );
}

/** The rule for a connection from one component to another, or undefined if there is none. */
export function connectionRule(from: End, to: End): ConnectionRule | undefined {
  if (!from.managed) return undefined;
  // An AWS Pulumi resource is for AWS components (a function). The others cannot be linked: there is nothing to link
  // them with (Cloudflare bindings were not verified, and random, tls and vercel resources have no AWS permissions).
  if (
    isPulumiKind(to.kind) &&
    (namespace(from.kind) !== "aws" || pulumiProviderOf(to.kind) !== "aws")
  )
    return undefined;
  return rulesFor(from.kind).find((r) => (r.to === "*" ? isLinkable(to) : r.to.includes(to.kind)));
}

export const label = (kind: string) =>
  isPulumiKind(kind) ? (pulumiClassOf(kind) ?? kind) : (kind.split(".")[1] ?? kind);
export const namespace = (kind: string) =>
  isPulumiKind(kind) ? "pulumi" : (kind.split(".")[0] ?? CUSTOM_KIND);

/** Only towards something a function uses (a table, a bucket, a queue), never an API or a site. */
function usedByFunctions(to: End): boolean {
  return to.managed && !HAS_URL.includes(to.kind) && !isFrontend(to.kind);
}

/**
 * Can `from` reach `to` through a new Function: from -> Function, then Function -> to? True for an API, a queue
 * or a cron and a table, a bucket or a queue. False when `from` already is a function.
 */
export function detourViaFunction(from: End, to: End): boolean {
  const fn: End = { kind: "aws.Function", managed: true };
  return (
    from.managed &&
    usedByFunctions(to) &&
    from.kind !== fn.kind &&
    !!connectionRule(from, fn) &&
    !!connectionRule(fn, to)
  );
}

/**
 * Why a connection is not possible and what to do instead, in one sentence. An API, a queue or a cron reaches
 * a table or a bucket through a function; some connections only go the other way.
 */
export function connectionHint(from: End, to: End): string {
  const name = (e: End) => (e.managed ? label(e.kind) : "this code");
  if (!from.managed) return "Custom code is locked. Edit it in the code panel.";
  if (connectionRule(to, from))
    return `${name(from)} cannot connect to ${name(to)}, but the other way works: drag from ${name(to)} to ${name(from)}.`;
  if (detourViaFunction(from, to))
    return `${name(from)} reaches ${name(to)} through a function: connect ${name(from)} to a Function, then that Function to ${name(to)}.`;
  return `${name(from)} cannot connect to ${name(to)}.${whyNot(from, to)}`;
}

/** The reason a connection has no rule, in words, when there is one to give. */
function whyNot(from: End, to: End): string {
  if (isPulumiKind(to.kind) && pulumiProviderOf(to.kind) !== "aws")
    return ` Only AWS resources can be linked from a function; ${pulumiProviderOf(to.kind) ?? "this provider"} resources have nothing to link with.`;
  if (isPulumiKind(to.kind) && namespace(from.kind) !== "aws")
    return " Only AWS components, such as a function, can link an AWS resource.";
  return "";
}

/** What a drag from one component onto another would do, for showing it before the drop. */
export type Assessment =
  | {
      ok: true;
      /** The kind of connection it would make: "link", "route", "subscribe", "schedule", "url" or "ref". */
      kind: string;
      rule: ConnectionRule;
      /** The target is custom code: whether it fits cannot be known. */
      unknown: boolean;
      /** It would take the place of a connection this component already has (it is a single value in code). */
      replaces: boolean;
      hint?: string;
    }
  | {
      ok: false;
      hint: string;
      /** The way is through a new Function. */
      detour: boolean;
      /** Dragging the other way would work. */
      reverse: boolean;
    };

/**
 * Judges a connection before it is made. `existing` is what `from` is already connected to, each with its
 * target, so that a connection that would replace one can say so.
 */
export function assessConnection(
  from: End,
  to: End,
  existing: { kind: string; props: Record<string, unknown>; target: End }[] = [],
): Assessment {
  const rule = connectionRule(from, to);
  if (!rule)
    return {
      ok: false,
      hint: connectionHint(from, to),
      detour: detourViaFunction(from, to),
      reverse: from.managed && !!connectionRule(to, from),
    };
  const prop = edgeProps(rule).prop;
  const replaces =
    isSingle(rule) &&
    existing.some((e) => ownerRule(from.kind, e, e.target) === rule && e.props.prop === prop);
  return {
    ok: true,
    kind: rule.kind,
    rule,
    unknown: !to.managed || to.kind === CUSTOM_KIND,
    replaces,
    ...(from.kind === "aws.Dynamo" && from.props && !from.props.stream
      ? { hint: "Enable the table stream before subscribing a function." }
      : {}),
  };
}

export {
  addPrerequisites,
  missingPrerequisites,
  needsVpcKind,
  type Prerequisite,
  requiredRefs,
} from "./prerequisites";
export {
  credentialsFor,
  isRegistryProvider,
  PROVIDER_ORDER,
  PROVIDER_REGISTRY,
  type ProviderSpec,
  type RegistryProvider,
} from "./provider-registry";
export type { ProviderArg, ProviderClass, ProviderControl, ProviderIndex } from "./provider-types";
export {
  loadProviderClass,
  loadProviderIndex,
  PROVIDER_NAMES,
  type ProviderHit,
  type ProviderName,
  searchClasses,
  searchProviders,
} from "./providers";
export {
  checkProposedInclude,
  checkPulumiClass,
  DEFAULT_LINK_OUTPUTS,
  grantsEverything,
  isPulumiKind,
  linkableOutputs,
  looksSecret,
  PULUMI_PREFIX,
  PULUMI_PROVIDERS,
  type PulumiProvider,
  pulumiClassOf,
  pulumiCtorOf,
  pulumiKindOf,
  pulumiProviderOf,
  warnsAboutSecret,
} from "./pulumi";
