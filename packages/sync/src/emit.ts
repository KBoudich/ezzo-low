import {
  components,
  DEFAULT_LINK_OUTPUTS,
  frontends,
  PROVIDER_ORDER,
  PROVIDER_REGISTRY,
  pulumiCtorOf,
  pulumiProviderOf,
  type RegistryProvider,
  ruleMatches,
  ruleOwns,
  rulesFor,
} from "@ezzo-low/catalog";
import { type Edge, type Graph, type Node, varOf } from "@ezzo-low/graph";

export const NODE_TAG = "// @low:node ";
export const EDGE_TAG = "// @low:edge ";
/**
 * Marks the `sst.Linkable` the designer writes beside a Pulumi resource that something links to. The tag carries the
 * resource's node id; the person's `include` inside it is kept as they wrote it.
 */
export const LINKABLE_TAG = "// @low:linkable ";
export const AUTHORIZER_TAG = "// @low:authorizer ";
/** The OpenAuth client id the generated sign-in module uses, so it is the audience a JWT authorizer accepts. */
export const JWT_AUDIENCE = "web";

/** Inline Cloudflare workers carry node name/id and their edge id in a harmless object comment. */
export const INLINE_WORKER_TAG = "@low:inline-worker ";

/** Marks a value that must be printed as raw code instead of a literal. */
class Raw {
  constructor(readonly code: string) {}
}

const IDENT = /^[A-Za-z_$][\w$]*$/;

function print(value: unknown, indent: string): string {
  if (value instanceof Raw) return value.code;
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    if (value.every((v) => v instanceof Raw || typeof v !== "object" || v === null)) {
      return `[${value.map((v) => print(v, inner)).join(", ")}]`;
    }
    return `[\n${value.map((v) => `${inner}${print(v, inner)},`).join("\n")}\n${indent}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    return `{\n${entries
      .map(([k, v]) => `${inner}${IDENT.test(k) ? k : JSON.stringify(k)}: ${print(v, inner)},`)
      .join("\n")}\n${indent}}`;
  }
  throw new Error(`cannot print ${typeof value}`);
}

export type Emitted = {
  id: string;
  type: "node" | "edge" | "linkable" | "authorizer";
  varName?: string;
  text: string;
};

/** Nodes in dependency order: anything referenced inline is declared first. */
function sortNodes(g: Graph): Node[] {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const inlineDeps = new Map<string, string[]>();
  for (const e of g.edges) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    const syntax = from && rulesFor(from.kind).find((s) => ruleMatches(s, e));
    if (syntax && (syntax.syntax !== "call" || syntax.inlineWorker)) {
      inlineDeps.set(e.from, [...(inlineDeps.get(e.from) ?? []), e.to]);
    }
    // An aws.Function subscribed to an aws.Queue references `<queue>.arn` in its auto-emitted SQS permissions.
    if (e.kind === "subscribe" && from?.kind === "aws.Queue" && to?.kind === "aws.Function") {
      inlineDeps.set(e.to, [...(inlineDeps.get(e.to) ?? []), e.from]);
    }
  }
  const out: Node[] = [];
  const seen = new Set<string>();
  const visit = (n: Node) => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    for (const dep of inlineDeps.get(n.id) ?? []) {
      const d = byId.get(dep);
      if (d) visit(d);
    }
    out.push(n);
  };
  g.nodes.forEach(visit);
  return out;
}

function emitNode(n: Node, g: Graph): string {
  const ctor = pulumiCtorOf(n.kind) ?? components.get(n.kind)?.ctor;
  if (!ctor) throw new Error(`unknown component kind "${n.kind}"`);
  const byId = new Map(g.nodes.map((x) => [x.id, x]));
  const args: Record<string, unknown> = { ...n.props };
  // A Worker has no URL unless it asks for one. A site that is pointed at it needs one.
  if (
    n.kind === "cloudflare.Worker" &&
    args.url === undefined &&
    g.edges.some((e) => e.to === n.id && e.kind === "url")
  )
    args.url = true;
  // SST's `queue.subscribe(fn.arn)` wires an EventSourceMapping to an existing Lambda ARN without adding
  // SQS polling permissions to that Lambda's execution role, so AWS rejects CreateEventSourceMapping unless attached.
  if (n.kind === "aws.Function" && args.permissions === undefined) {
    const subscribedQueues = g.edges
      .filter((e) => e.kind === "subscribe" && e.to === n.id)
      .map((e) => byId.get(e.from))
      .filter((q): q is Node => q?.kind === "aws.Queue");
    if (subscribedQueues.length > 0) {
      args.permissions = [
        {
          actions: ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"],
          resources: subscribedQueues.map((q) => new Raw(`${varOf(q)}.arn`)),
        },
      ];
    }
  }
  // Cloudflare requires an explicit Durable Object migration on any Worker that binds a Durable Object class.
  if (n.kind === "cloudflare.Worker" && args.migrations === undefined) {
    const doClasses = g.edges
      .filter((e) => e.from === n.id && e.kind === "link")
      .map((e) => byId.get(e.to))
      .filter((t): t is Node => t?.kind === "cloudflare.DurableObject")
      .map((d) =>
        typeof d.props.className === "string" && d.props.className.trim()
          ? d.props.className.trim()
          : d.name,
      );
    if (doClasses.length > 0) {
      args.migrations = [{ tag: "v1", newSqliteClasses: doClasses }];
    }
  }
  // Enable Cloudflare Workers Observability (Logs) by default so deployed Workers stream telemetry into the Logs tab.
  if (n.kind === "cloudflare.Worker" && args.transform === undefined) {
    args.transform = { worker: { observability: { enabled: true } } };
  }
  for (const syntax of rulesFor(n.kind)) {
    if (syntax.syntax === "call") continue;
    const targets = g.edges
      .filter((e) => e.from === n.id && ruleOwns(syntax, n.kind, e, byId.get(e.to)))
      .map((e) => byId.get(e.to))
      .filter((t): t is Node => !!t);
    if (targets.length === 0) continue;
    if (syntax.syntax === "inline-array") {
      // A Pulumi resource is linked through its sst.Linkable, not itself.
      args[syntax.prop] = targets.map((t) => new Raw(linkRefOf(g, t)));
    } else if (syntax.syntax === "inline-arn") {
      args[syntax.prop] = new Raw(`${varOf(targets[0]!)}.arn`);
    } else if (syntax.syntax === "inline-ref") {
      if (syntax.prop === "loadBalancer.instance") {
        const existing = (args.loadBalancer ?? {}) as Record<string, unknown>;
        args.loadBalancer = { ...existing, instance: new Raw(varOf(targets[0]!)) };
      } else args[syntax.prop] = new Raw(varOf(targets[0]!));
    } else if (syntax.syntax === "inline-handler") {
      args[syntax.prop] = new Raw(inlineWorker(targets[0]!, n, g, syntax.kind));
    } else {
      // One variable per rule (the API's URL, the sign-in server's URL): the first connected one wins.
      // Earlier rules for the same prop have already written their variable into args.
      const literal = (args[syntax.prop] ?? n.props[syntax.prop] ?? {}) as Record<string, unknown>;
      args[syntax.prop] = { ...literal, [syntax.env]: new Raw(`${varOf(targets[0]!)}.url`) };
    }
  }
  // A Pulumi resource always gets its argument object: for many classes it is required, and without it the error is
  // "expected 2-3 arguments" instead of naming the property that is missing.
  const argText = Object.keys(args).length || pulumiCtorOf(n.kind) ? `, ${print(args, "")}` : "";
  return `${NODE_TAG}${n.id}\nexport const ${varOf(n)} = new ${ctor}(${JSON.stringify(n.name)}${argText});`;
}

function inlineWorker(worker: Node, owner: Node, g: Graph, kind: Edge["kind"]): string {
  const edge = g.edges.find((e) => e.from === owner.id && e.to === worker.id && e.kind === kind)!;
  const props = { ...worker.props };
  const links = g.edges.filter((e) => e.from === worker.id && e.kind === "link");
  if (links.length)
    props.link = links.map(
      (e) => new Raw(varOf(g.nodes.find((n) => n.id === e.to)!)),
    ) as unknown as unknown[];
  const metadata = JSON.stringify({ id: worker.id, name: worker.name, edgeId: edge.id });
  const baseIndent = owner.kind === "cloudflare.Cron" ? "  " : "";
  const printed = print(props, baseIndent);
  return `{
${baseIndent}  // ${INLINE_WORKER_TAG}${metadata}
${printed.slice(2)}`;
}

/** The default name for a named subscription. Stored on the edge only when code uses another. */
export const subscriberName = (to: Pick<Node, "name">) => `${to.name}Subscriber`;

/** The variable of an API's JWT authorizer. */
export const authorizerVarOf = (api: Node) => `${varOf(api)}Jwt`;

/**
 * The sign-in service an API's JWT authorizer trusts: the aws.Auth a site that calls the API signs in with, else the
 * only (or first) aws.Auth. Undefined when the stack has none, so no authorizer can be written.
 */
export function jwtIssuerFor(g: Graph, api: Node): Node | undefined {
  const auths = g.nodes.filter((n) => n.kind === "aws.Auth" && n.managed);
  const callers = g.edges.filter((e) => e.kind === "url" && e.to === api.id).map((e) => e.from);
  const viaSite = g.edges.find(
    (e) => e.kind === "url" && callers.includes(e.from) && auths.some((a) => a.id === e.to),
  );
  return auths.find((a) => a.id === viaSite?.to) ?? auths[0];
}

const usesJwt = (g: Graph, api: Node) =>
  g.edges.some((e) => e.kind === "route" && e.from === api.id && e.props.auth === "jwt");

function authorizerText(api: Node, auth: Node): string {
  return `${AUTHORIZER_TAG}${api.id}
const ${authorizerVarOf(api)} = ${varOf(api)}.addAuthorizer({
  name: ${JSON.stringify(`${api.name}Jwt`)},
  jwt: { issuer: ${varOf(auth)}.url, audiences: [${JSON.stringify(JWT_AUDIENCE)}] },
});`;
}

function routeAuthArg(e: Edge, g: Graph, from: Node): string[] {
  if (e.kind !== "route") return [];
  // IAM sign-in, which a service calling the API can do.
  if (e.props.auth === "iam" && ["aws.ApiGatewayV2", "aws.ApiGatewayWebSocket"].includes(from.kind))
    return ["{ auth: { iam: true } }"];
  if (e.props.auth === "jwt" && from.kind === "aws.ApiGatewayV2" && jwtIssuerFor(g, from))
    return [`{ auth: { jwt: { authorizer: ${authorizerVarOf(from)}.id } } }`];
  return [];
}

function emitEdge(e: Edge, g: Graph): string | undefined {
  const from = g.nodes.find((n) => n.id === e.from);
  const to = g.nodes.find((n) => n.id === e.to);
  if (!from || !to) return undefined;
  const syntax = rulesFor(from.kind).find(
    (s) => s.syntax === "call" && ruleOwns(s, from.kind, e, to),
  );
  if (syntax?.syntax !== "call") return undefined;
  const args = [
    ...(syntax.named ? [JSON.stringify(e.props.name ?? subscriberName(to))] : []),
    ...(syntax.argProp ? [JSON.stringify(e.props[syntax.argProp])] : []),
    from.kind === "cloudflare.Queue"
      ? inlineWorker(to, from, g, e.kind)
      : syntax.targetForm === "component"
        ? varOf(to)
        : `${varOf(to)}.${syntax.targetForm === "url" ? "url" : "arn"}`,
    ...routeAuthArg(e, g, from),
  ];
  return `${EDGE_TAG}${e.id}\n${varOf(from)}.${syntax.method}(${args.join(", ")});`;
}

/** The variable of the `sst.Linkable` written for a Pulumi resource: what a function's `link` names. */
export const linkVarOf = (n: Node) => `${varOf(n)}Link`;

/**
 * The variable of an `sst.Linkable` for this resource that is already in the file as the person's own locked code
 * (one the designer cannot read: written by hand, edited into another shape, or declared above its resource). SST
 * refuses two with one name, so the designer writes none of its own and links that one.
 */
function lockedLinkVar(g: Graph, n: Node): string | undefined {
  const own = new RegExp(
    `new\\s+sst\\.Linkable\\(\\s*${JSON.stringify(n.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
  );
  return g.nodes.find((x) => !x.managed && x.varName && own.test(x.source ?? ""))?.varName;
}

/** What a function's `link` names for this target: the Linkable of a Pulumi resource, else the target itself. */
const linkRefOf = (g: Graph, t: Node): string =>
  isLinked(g, t) ? (lockedLinkVar(g, t) ?? linkVarOf(t)) : varOf(t);

/**
 * Whether a Pulumi resource needs an `sst.Linkable`: an AWS one that a managed component links to. (Linking is only
 * offered towards AWS resources; see catalog's connectionRule.)
 */
export function isLinked(g: Graph, n: Node): boolean {
  return (
    !!n.managed &&
    pulumiProviderOf(n.kind) === "aws" &&
    g.edges.some(
      (e) => e.kind === "link" && e.to === n.id && g.nodes.find((x) => x.id === e.from)?.managed,
    )
  );
}

/**
 * The `sst.Linkable` for a linked Pulumi resource, in the form the docs show for linking a value: the outputs it
 * exposes as `properties`, built only from `<resource>.<output>`. Permissions are the person's: what they wrote in
 * `include` is kept, and until they write any the statement says where to, with an example that is not "*".
 */
function linkableText(n: Node): string {
  const link = n.link ?? { outputs: [...DEFAULT_LINK_OUTPUTS] };
  const names = (link.outputs.length ? link.outputs : [...DEFAULT_LINK_OUTPUTS]).filter((o) =>
    IDENT.test(o),
  );
  const properties = names.map((o) => `    ${o}: ${varOf(n)}.${o},`).join("\n");
  const include = link.include
    ? `  include: ${link.include},`
    : [
        "  // A linked function gets no permissions to this resource until you add them here, for example:",
        `  // include: [sst.aws.permission({ actions: ["<service>:<Action>"], resources: [${varOf(n)}.arn] })],`,
      ].join("\n");
  return `${LINKABLE_TAG}${n.id}
export const ${linkVarOf(n)} = new sst.Linkable(${JSON.stringify(n.name)}, {
  properties: {
${properties}
  },
${include}
});`;
}

/** Whether a Cloudflare Worker is emitted inline inside a `cloudflare.Cron` or `cloudflare.Queue.subscribe(...)`. */
function isInlinedWorker(g: Graph, n: Node): boolean {
  return g.edges.some((e) => {
    const owner = g.nodes.find((x) => x.id === e.from);
    return (
      e.to === n.id &&
      ((e.kind === "schedule" && owner?.kind === "cloudflare.Cron") ||
        (e.kind === "subscribe" && owner?.kind === "cloudflare.Queue"))
    );
  });
}

/** One entry per managed statement, in the order they must appear. Custom nodes are never emitted. */
export function emitStatements(g: Graph): Emitted[] {
  const out: Emitted[] = [];
  for (const n of sortNodes(g)) {
    if (!n.managed) continue;
    if (isInlinedWorker(g, n)) continue;
    out.push({ id: n.id, type: "node", varName: varOf(n), text: emitNode(n, g) });
    if (isLinked(g, n) && !lockedLinkVar(g, n))
      out.push({
        id: `linkable:${n.id}`,
        type: "linkable",
        varName: linkVarOf(n),
        text: linkableText(n),
      });
  }
  // A JWT authorizer, once per API that has a route using it, after every node so the sign-in service is declared.
  for (const n of g.nodes) {
    const auth =
      n.managed && n.kind === "aws.ApiGatewayV2" && usesJwt(g, n) ? jwtIssuerFor(g, n) : undefined;
    if (auth)
      out.push({
        id: `authorizer:${n.id}`,
        type: "authorizer",
        varName: authorizerVarOf(n),
        text: authorizerText(n, auth),
      });
  }
  for (const e of g.edges) {
    const text = emitEdge(e, g);
    if (text) out.push({ id: e.id, type: "edge", text });
  }
  return out;
}

/** A fresh infra file for a graph that has no code yet. */
export function emitFile(g: Graph): string {
  return `${emitStatements(g)
    .map((s) => s.text)
    .join("\n\n")}\n`;
}

/**
 * The providers a stack configures in `sst.config.ts`: those of its components and Pulumi resources (for AWS and
 * Cloudflare, only when enabled in `app.clouds`), plus the cloud holding its state (`home`), since SST needs
 * credentials for `home` even when no component lives there. Enabling a cloud without components does not declare its
 * provider, because SST's `LoadHome` initializes every declared provider at `sst deploy` and fails without its
 * credentials. In the registry's order, so the output does not depend on the order of the nodes.
 */
export function providersOf(g: Graph): RegistryProvider[] {
  const enabled = g.app.clouds;
  const used = new Set<string>();
  for (const n of g.nodes) {
    const p = pulumiProviderOf(n.kind) ?? n.kind.split(".")[0]!;
    if ((p === "aws" || p === "cloudflare") && enabled && !enabled.includes(p)) continue;
    used.add(p);
  }
  if (g.app.home === "aws" || g.app.home === "cloudflare") used.add(g.app.home);
  const list = PROVIDER_ORDER.filter((p) => used.has(p));
  return list.length ? list : ["aws"];
}

/**
 * How a provider is written in `providers`. SST's own (aws, cloudflare) need no version; any other provider is
 * refused without one ("Provider random is missing a version", seen with `sst install`), so it is pinned to the
 * version the designer's index was built from.
 */
function providerEntry(name: RegistryProvider, g: Graph): string {
  const spec = PROVIDER_REGISTRY[name];
  if (name === "aws") return `aws: { region: ${JSON.stringify(g.app.region)} }`;
  if (spec.builtIn) return `${name}: {}`;
  return `${name}: ${JSON.stringify(spec.version)}`;
}

export function emitConfig(g: Graph): string {
  const providerConfig = providersOf(g)
    .map((name) => providerEntry(name, g))
    .join(", ");
  return `/// <reference path="./.sst/platform/config.d.ts" />

export default $config({
  app(input) {
    return {
      name: ${JSON.stringify(g.app.name)},
      home: ${JSON.stringify(g.app.home ?? "aws")},
      removal: input?.stage === "production" ? "retain" : "remove",
      providers: { ${providerConfig} },
    };
  },
  async run() {
${runBody(g)}
  },
});
`;
}

/** Components whose `.url` is worth returning: an API's address or a website's. */
const URL_KINDS = new Set([
  "cloudflare.Worker",
  ...Object.keys(frontends).filter((kind) => kind.startsWith("cloudflare.")),
  "aws.ApiGatewayV2",
  "aws.ApiGatewayV1",
  "aws.ApiGatewayWebSocket",
  "aws.Router",
  "aws.Service",
  ...Object.keys(frontends).filter((kind) => kind.startsWith("aws.")),
]);

/**
 * The body of `run()`. Returning the URLs makes SST print them after a deploy and record them as the
 * stack's outputs, which is how the designer shows "where is my API?" without parsing logs.
 * Hand-written nodes are skipped: we do not know what they export.
 */
function runBody(g: Graph): string {
  const urls = g.nodes.filter((n) => n.managed && URL_KINDS.has(n.kind) && !isInlinedWorker(g, n));
  if (urls.length === 0) return '    await import("./infra/app");';
  const entries = urls.map((n) => `      ${n.name}: app.${varOf(n)}.url,`).join("\n");
  return `    const app = await import("./infra/app");\n    return {\n${entries}\n    };`;
}
