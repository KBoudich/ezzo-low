import { kindByCtor, pulumiKindOf, rulesFor } from "@ezzo-low/catalog";
import {
  CUSTOM_KIND,
  type Edge,
  edgeId,
  type Graph,
  type Node,
  pruneDiagram,
  pruneFinOps,
  varOf,
} from "@ezzo-low/graph";
import { Node as N, Project, type SourceFile, type Statement, SyntaxKind } from "ts-morph";
import {
  AUTHORIZER_TAG,
  EDGE_TAG,
  JWT_AUDIENCE,
  LINKABLE_TAG,
  linkVarOf,
  NODE_TAG,
  subscriberName,
} from "./emit";

/** A top-level statement, classified. Ranges are offsets into the source text. */
export type Segment = {
  /** "node"/"edge" are designer-managed; "other" is left byte-for-byte alone. */
  type: "node" | "edge" | "linkable" | "authorizer" | "other";
  id?: string;
  /** Start of the statement's leading trivia (blank lines, comments). */
  fullStart: number;
  /** Where the managed text begins: the tag comment if present, else the statement itself. */
  start: number;
  end: number;
};

class NotLiteral extends Error {}

/** Small stable hash (FNV-1a) so this runs in the browser as well as on a server. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

function literal(expr: N): unknown {
  if (N.isStringLiteral(expr) || N.isNoSubstitutionTemplateLiteral(expr))
    return expr.getLiteralValue();
  if (N.isNumericLiteral(expr)) return expr.getLiteralValue();
  if (expr.getKind() === SyntaxKind.TrueKeyword) return true;
  if (expr.getKind() === SyntaxKind.FalseKeyword) return false;
  if (expr.getKind() === SyntaxKind.NullKeyword) return null;
  if (N.isPrefixUnaryExpression(expr) && expr.getOperatorToken() === SyntaxKind.MinusToken) {
    const v = literal(expr.getOperand());
    if (typeof v === "number") return -v;
  }
  if (N.isArrayLiteralExpression(expr)) return expr.getElements().map(literal);
  if (N.isObjectLiteralExpression(expr)) {
    const out: Record<string, unknown> = {};
    for (const p of expr.getProperties()) {
      if (!N.isPropertyAssignment(p)) throw new NotLiteral();
      const name = p.getNameNode();
      if (!N.isIdentifier(name) && !N.isStringLiteral(name)) throw new NotLiteral();
      out[N.isIdentifier(name) ? name.getText() : name.getLiteralValue()] = literal(
        p.getInitializerOrThrow(),
      );
    }
    return out;
  }
  throw new NotLiteral();
}

/** `x.<member>` -> "x" */
function memberRef(expr: N, member: string): string | undefined {
  if (
    N.isPropertyAccessExpression(expr) &&
    expr.getName() === member &&
    N.isIdentifier(expr.getExpression())
  ) {
    return expr.getExpression().getText();
  }
  return undefined;
}

const arnRef = (expr: N) => memberRef(expr, "arn");

function tagOf(stmt: Statement, tag: string): { id: string; pos: number } | undefined {
  for (const c of stmt.getLeadingCommentRanges()) {
    const text = c.getText();
    if (text.startsWith(tag)) return { id: text.slice(tag.length).trim(), pos: c.getPos() };
  }
  return undefined;
}

type PendingEdge = {
  kind: Edge["kind"];
  fromVar: string;
  toVar: string;
  props: Record<string, unknown>;
  id?: string;
};

function sourceFile(code: string): SourceFile {
  return new Project({ useInMemoryFileSystem: true }).createSourceFile("app.ts", code);
}

/**
 * The outputs and `include` of a generated `sst.Linkable`, or undefined when the statement is anything else: not for
 * this resource, a different name, other arguments, or `properties` that are not `<resource>.<output>` under the output's
 * own name. A designer-written statement that was edited into another shape is then kept as code.
 */
function readLinkable(init: N, target: Node): NonNullable<Node["link"]> | undefined {
  if (!N.isNewExpression(init)) return undefined;
  const [nameArg, argsArg, ...rest] = init.getArguments();
  if (
    rest.length ||
    !nameArg ||
    !N.isStringLiteral(nameArg) ||
    nameArg.getLiteralValue() !== target.name
  )
    return undefined;
  if (!argsArg || !N.isObjectLiteralExpression(argsArg)) return undefined;
  const resource = varOf(target);
  let outputs: string[] | undefined;
  let include: string | undefined;
  for (const p of argsArg.getProperties()) {
    if (!N.isPropertyAssignment(p) || !N.isIdentifier(p.getNameNode())) return undefined;
    const value = p.getInitializerOrThrow();
    if (p.getName() === "properties" && N.isObjectLiteralExpression(value)) {
      outputs = [];
      for (const entry of value.getProperties()) {
        if (!N.isPropertyAssignment(entry) || !N.isIdentifier(entry.getNameNode()))
          return undefined;
        const access = entry.getInitializerOrThrow();
        const key = entry.getName();
        if (
          !N.isPropertyAccessExpression(access) ||
          access.getExpression().getText() !== resource ||
          access.getName() !== key
        )
          return undefined;
        outputs.push(key);
      }
    } else if (p.getName() === "include") include = value.getText();
    else return undefined;
  }
  if (!outputs) return undefined;
  return { outputs, ...(include ? { include } : {}) };
}

export type Parsed = { graph: Graph; segments: Segment[] };

/**
 * Reads an infra file into a graph.
 * `previous` supplies what code cannot carry: app settings and canvas positions.
 */
export function parse(
  code: string,
  previous: Pick<Graph, "app" | "nodes"> & Pick<Partial<Graph>, "diagram" | "security" | "finops">,
): Parsed {
  const file = sourceFile(code);
  const prevById = new Map(previous.nodes.map((n) => [n.id, n]));
  const nodes: Node[] = [];
  const pending: PendingEdge[] = [];
  const segments: Segment[] = [];
  /** Variable of a JWT authorizer the designer wrote -> the API it belongs to. */
  const authorizerVars = new Map<string, string>();
  const idByVar = new Map<string, string>();
  const addInlineWorker = (
    value: N,
    ownerVar: string,
    edgeKind: Edge["kind"],
  ): string | undefined => {
    if (!N.isObjectLiteralExpression(value)) return undefined;
    const metadataText = value.getFullText().match(/@low:inline-worker\s+(\{[^\n]+\})/)?.[1];
    if (!metadataText) return undefined;
    const metadata = JSON.parse(metadataText) as { id: string; name: string; edgeId: string };
    const workerVar = `__inline_${metadata.id.replace(/\W/g, "_")}`;
    const props: Record<string, unknown> = {};
    const links: string[] = [];
    for (const p of value.getProperties()) {
      if (!N.isPropertyAssignment(p) || !N.isIdentifier(p.getNameNode())) throw new NotLiteral();
      if (p.getName() === "link") {
        const v = p.getInitializerOrThrow();
        if (!N.isArrayLiteralExpression(v) || !v.getElements().every(N.isIdentifier))
          throw new NotLiteral();
        links.push(...v.getElements().map((e) => e.getText()));
      } else props[p.getName()] = literal(p.getInitializerOrThrow());
    }
    const worker: Node = {
      id: metadata.id,
      kind: "cloudflare.Worker",
      name: metadata.name,
      props,
      position: prevById.get(metadata.id)?.position ?? { x: 0, y: 0 },
      managed: true,
    };
    nodes.push(worker);
    idByVar.set(workerVar, metadata.id);
    pending.push({
      kind: edgeKind,
      fromVar: ownerVar,
      toVar: workerVar,
      props: {},
      id: metadata.edgeId,
    });
    for (const link of links)
      pending.push({ kind: "link", fromVar: workerVar, toVar: link, props: {} });
    return workerVar;
  };

  const custom = (stmt: Statement, varName?: string) => {
    const source = stmt.getText();
    const id = `custom:${varName ?? hash(source)}`;
    if (varName) idByVar.set(varName, id);
    nodes.push({
      id,
      kind: CUSTOM_KIND,
      name: varName ?? "code",
      ...(varName ? { varName } : {}),
      props: {},
      position: prevById.get(id)?.position ?? { x: 0, y: 0 },
      managed: false,
      source,
    });
    segments.push({
      type: "other",
      fullStart: stmt.getFullStart(),
      start: stmt.getStart(),
      end: stmt.getEnd(),
    });
  };

  for (const stmt of file.getStatements()) {
    if (N.isImportDeclaration(stmt)) {
      segments.push({
        type: "other",
        fullStart: stmt.getFullStart(),
        start: stmt.getStart(),
        end: stmt.getEnd(),
      });
      continue;
    }

    // `const x = new sst.aws.Thing("Name", { ... })`
    if (N.isVariableStatement(stmt) && stmt.getDeclarations().length === 1) {
      const decl = stmt.getDeclarations()[0]!;
      const init = decl.getInitializer();
      const varName = decl.getName();
      const ctor = init && N.isNewExpression(init) ? init.getExpression().getText() : undefined;
      // `const apiJwt = api.addAuthorizer({ name, jwt: { issuer: auth.url, audiences: ["web"] } })` the designer wrote.
      // Only exactly that shape is read; anything else is the person's own code and stays locked.
      const authTag = init && N.isCallExpression(init) ? tagOf(stmt, AUTHORIZER_TAG) : undefined;
      if (init && authTag) {
        const api = nodes.find((n) => n.id === authTag.id);
        const shape = new RegExp(
          `^${(api ? varOf(api) : "").replace(/\$/g, "\\$")}\\.addAuthorizer\\(\\{name:"[^"]*",jwt:\\{issuer:(\\w+)\\.url,audiences:\\[${JSON.stringify(JWT_AUDIENCE)}\\],?\\},?\\}\\)$`,
        );
        const text = init.getText().replace(/\s+/g, "");
        const issuerVar = shape.exec(text)?.[1];
        // It must trust one of the stack's own aws.Auth services, and carry the name the designer gives it: a lookalike
        // that points anywhere else is the person's own code, and says nothing about who may call the API.
        const issuer = issuerVar ? nodes.find((n) => n.id === idByVar.get(issuerVar)) : undefined;
        const named = text.includes(`name:${JSON.stringify(`${api?.name}Jwt`)}`);
        if (api && issuer?.kind === "aws.Auth" && issuer.managed && named) {
          authorizerVars.set(varName, api.id);
          segments.push({
            type: "authorizer",
            id: `authorizer:${api.id}`,
            fullStart: stmt.getFullStart(),
            start: authTag.pos,
            end: stmt.getEnd(),
          });
          continue;
        }
        custom(stmt, varName);
        continue;
      }
      // `new sst.Linkable("Name", { properties: { id: res.id }, include: [...] })` the designer wrote for a Pulumi
      // resource. Only exactly that shape is read; anything else is the person's own code and stays locked.
      if (init && N.isNewExpression(init) && ctor === "sst.Linkable") {
        const linkTag = tagOf(stmt, LINKABLE_TAG);
        const target = linkTag && nodes.find((n) => n.id === linkTag.id);
        const link = target ? readLinkable(init, target) : undefined;
        if (linkTag && target && link) {
          target.link = link;
          // By the name the code uses; the next write uses the designer's `<resource>Link` everywhere.
          idByVar.set(varName, target.id);
          idByVar.set(linkVarOf(target), target.id);
          segments.push({
            type: "linkable",
            id: `linkable:${target.id}`,
            fullStart: stmt.getFullStart(),
            start: linkTag.pos,
            end: stmt.getEnd(),
          });
          continue;
        }
        custom(stmt, varName);
        continue;
      }
      // A Pulumi resource from an allowed provider is editable only when the designer wrote it (its statement
      // carries our tag). Hand-written ones stay locked and byte for byte as they are: rewriting them would
      // drop their comments and change their layout without anyone asking.
      const kind =
        (ctor ? kindByCtor.get(ctor) : undefined) ??
        (ctor && tagOf(stmt, NODE_TAG) ? pulumiKindOf(ctor) : undefined);
      if (init && N.isNewExpression(init) && kind) {
        const [nameArg, argsArg] = init.getArguments();
        try {
          if (!nameArg || !N.isStringLiteral(nameArg)) throw new NotLiteral();
          if (argsArg && !N.isObjectLiteralExpression(argsArg)) throw new NotLiteral();
          if (init.getArguments().length > 2) throw new NotLiteral();
          const name = nameArg.getLiteralValue();
          const props: Record<string, unknown> = {};
          const edges: PendingEdge[] = [];
          for (const p of argsArg && N.isObjectLiteralExpression(argsArg)
            ? argsArg.getProperties()
            : []) {
            if (!N.isPropertyAssignment(p) || !N.isIdentifier(p.getNameNode()))
              throw new NotLiteral();
            const key = p.getName();
            const value = p.getInitializerOrThrow();
            if (
              kind === "aws.Service" &&
              key === "loadBalancer" &&
              N.isObjectLiteralExpression(value)
            ) {
              const instance = value.getProperty("instance");
              if (
                instance &&
                N.isPropertyAssignment(instance) &&
                N.isIdentifier(instance.getInitializer())
              ) {
                const rest: Record<string, unknown> = {};
                for (const entry of value.getProperties()) {
                  if (!N.isPropertyAssignment(entry) || !N.isIdentifier(entry.getNameNode()))
                    throw new NotLiteral();
                  if (entry.getName() !== "instance")
                    rest[entry.getName()] = literal(entry.getInitializerOrThrow());
                }
                edges.push({
                  kind: "ref",
                  fromVar: varName,
                  toVar: instance.getInitializerOrThrow().getText(),
                  props: { prop: "loadBalancer.instance" },
                });
                if (Object.keys(rest).length) props[key] = rest;
                continue;
              }
            }
            if (kind === "cloudflare.Worker" && key === "transform") {
              const parsed = literal(value);
              if (
                JSON.stringify(parsed) ===
                JSON.stringify({ worker: { observability: { enabled: true } } })
              ) {
                continue;
              }
              props[key] = parsed;
              continue;
            }
            if (
              kind === "aws.Function" &&
              key === "permissions" &&
              N.isArrayLiteralExpression(value)
            ) {
              const els = value.getElements();
              if (els.length === 1 && N.isObjectLiteralExpression(els[0]!)) {
                const actionsProp = els[0]!.getProperty("actions");
                const resourcesProp = els[0]!.getProperty("resources");
                if (
                  els[0]!.getProperties().length === 2 &&
                  actionsProp &&
                  N.isPropertyAssignment(actionsProp) &&
                  resourcesProp &&
                  N.isPropertyAssignment(resourcesProp)
                ) {
                  const actionsInit = actionsProp.getInitializer();
                  const resourcesInit = resourcesProp.getInitializer();
                  if (
                    actionsInit &&
                    resourcesInit &&
                    N.isArrayLiteralExpression(actionsInit) &&
                    N.isArrayLiteralExpression(resourcesInit) &&
                    resourcesInit.getElements().length > 0 &&
                    resourcesInit.getElements().every((r) => !!arnRef(r))
                  ) {
                    const actions = actionsInit
                      .getElements()
                      .map((a) => (N.isStringLiteral(a) ? a.getLiteralValue() : ""));
                    if (
                      actions.length === 3 &&
                      actions[0] === "sqs:ReceiveMessage" &&
                      actions[1] === "sqs:DeleteMessage" &&
                      actions[2] === "sqs:GetQueueAttributes"
                    ) {
                      continue;
                    }
                  }
                }
              }
            }
            const syntax = rulesFor(kind).find((s) => s.syntax !== "call" && s.prop === key);
            if (syntax?.syntax === "inline-handler") {
              const workerVar = addInlineWorker(value, varName, syntax.kind);
              if (!workerVar) throw new NotLiteral();
              continue;
            }
            if (syntax?.syntax === "inline-array") {
              if (!N.isArrayLiteralExpression(value)) throw new NotLiteral();
              for (const el of value.getElements()) {
                if (!N.isIdentifier(el)) throw new NotLiteral();
                edges.push({ kind: syntax.kind, fromVar: varName, toVar: el.getText(), props: {} });
              }
              continue;
            }
            if (syntax?.syntax === "inline-arn") {
              const ref = arnRef(value);
              if (ref) {
                edges.push({ kind: syntax.kind, fromVar: varName, toVar: ref, props: {} });
                continue;
              }
            }
            if (syntax?.syntax === "inline-ref" && N.isIdentifier(value)) {
              edges.push({
                kind: syntax.kind,
                fromVar: varName,
                toVar: value.getText(),
                props: { prop: key },
              });
              continue;
            }
            if (syntax?.syntax === "inline-env") {
              // Several variables can be connections here (the API's URL, the sign-in server's URL).
              const envRules = rulesFor(kind).filter(
                (s) => s.syntax === "inline-env" && s.prop === key,
              );
              const envNames = new Set(
                envRules.flatMap((s) => (s.syntax === "inline-env" ? [s.env] : [])),
              );
              // `environment: { VITE_API_URL: api.url, OTHER: "literal" }`
              if (!N.isObjectLiteralExpression(value)) throw new NotLiteral();
              const rest: Record<string, unknown> = {};
              for (const entry of value.getProperties()) {
                if (!N.isPropertyAssignment(entry)) throw new NotLiteral();
                const name = entry.getNameNode();
                if (!N.isIdentifier(name) && !N.isStringLiteral(name)) throw new NotLiteral();
                const envName = N.isIdentifier(name) ? name.getText() : name.getLiteralValue();
                const ref = memberRef(entry.getInitializerOrThrow(), "url");
                if (ref && envNames.has(envName)) {
                  edges.push({ kind: syntax.kind, fromVar: varName, toVar: ref, props: {} });
                } else rest[envName] = literal(entry.getInitializerOrThrow());
              }
              if (Object.keys(rest).length) props[key] = rest;
              continue;
            }
            props[key] = literal(value);
          }
          const tag = tagOf(stmt, NODE_TAG);
          const id = tag?.id ?? `n_${name}`;
          const node: Node = {
            id,
            kind,
            name,
            props,
            position: prevById.get(id)?.position ?? { x: 0, y: 0 },
            managed: true,
          };
          if (varOf(node) !== varName) node.varName = varName;
          nodes.push(node);
          pending.push(...edges);
          idByVar.set(varName, id);
          segments.push({
            type: "node",
            id,
            fullStart: stmt.getFullStart(),
            start: tag?.pos ?? stmt.getStart(),
            end: stmt.getEnd(),
          });
          continue;
        } catch (err) {
          if (!(err instanceof NotLiteral)) throw err;
          // Not statically readable: fall through and lock it.
        }
      }
      custom(stmt, varName);
      continue;
    }

    // `x.route("GET /", fn.arn)` / `q.subscribe(fn.arn)`
    if (N.isExpressionStatement(stmt)) {
      const call = stmt.getExpression();
      if (N.isCallExpression(call) && N.isPropertyAccessExpression(call.getExpression())) {
        const access = call.getExpression();
        if (N.isPropertyAccessExpression(access) && N.isIdentifier(access.getExpression())) {
          const fromVar = access.getExpression().getText();
          const fromNode = nodes.find((n) => n.id === idByVar.get(fromVar));
          const syntax = fromNode
            ? rulesFor(fromNode.kind).find(
                (s) => s.syntax === "call" && s.method === access.getName(),
              )
            : undefined;
          const args = call.getArguments();
          const leading =
            syntax?.syntax === "call" ? (syntax.named ? 1 : 0) + (syntax.argProp ? 1 : 0) : 0;
          // A route may carry its authorisation as a last argument: `api.route("GET /", fn.arn, { auth: { iam: true } })`.
          const extraText =
            syntax?.syntax === "call" &&
            syntax.kind === "route" &&
            syntax.argProp &&
            args.length === leading + 2
              ? (args.at(-1)?.getText().replace(/\s+/g, "") ?? "")
              : "";
          const jwtVar = /^\{auth:\{jwt:\{authorizer:(\w+)\.id\}\}\}$/.exec(extraText)?.[1];
          const routeAuth =
            extraText === "{auth:{iam:true}}"
              ? "iam"
              : jwtVar && authorizerVars.get(jwtVar) === fromNode?.id
                ? "jwt"
                : undefined;
          const targetArgs = routeAuth ? args.slice(0, -1) : args;
          if (syntax?.syntax === "call" && targetArgs.length === leading + 1) {
            if (syntax.inlineWorker) {
              const inline = args[0]!;
              let workerVar: string | undefined;
              try {
                workerVar = addInlineWorker(inline, fromVar, syntax.kind);
              } catch (err) {
                if (!(err instanceof NotLiteral)) throw err;
              }
              if (workerVar) {
                const tag = tagOf(stmt, EDGE_TAG);
                const edge = pending.findLast(
                  (e) => e.fromVar === fromVar && e.kind === syntax.kind,
                )!;
                if (tag) edge.id = tag.id;
                segments.push({
                  type: "edge",
                  id: JSON.stringify(edge),
                  fullStart: stmt.getFullStart(),
                  start: tag?.pos ?? stmt.getStart(),
                  end: stmt.getEnd(),
                });
                continue;
              }
            }
            const lastArg = targetArgs[targetArgs.length - 1]!;
            const toVar =
              syntax.targetForm === "component"
                ? N.isIdentifier(lastArg)
                  ? lastArg.getText()
                  : undefined
                : syntax.targetForm === "url"
                  ? memberRef(lastArg, "url")
                  : arnRef(lastArg);
            const strings = targetArgs.slice(0, leading);
            const argOk = strings.every((a) => N.isStringLiteral(a));
            if (toVar && argOk) {
              const text = strings.map((a) => (N.isStringLiteral(a) ? a.getLiteralValue() : ""));
              const props: Record<string, unknown> = {};
              // A subscription name is kept only when it is not the one we would generate.
              const toNode = nodes.find((n) => n.id === idByVar.get(toVar));
              if (syntax.named && toNode && text[0] !== subscriberName(toNode))
                props.name = text[0];
              if (syntax.argProp) props[syntax.argProp] = text.at(-1);
              if (routeAuth) props.auth = routeAuth;
              const edge: PendingEdge = { kind: syntax.kind, fromVar, toVar, props };
              pending.push(edge);
              const tag = tagOf(stmt, EDGE_TAG);
              segments.push({
                type: "edge",
                // Resolved to a real id below, once every variable is known.
                id: JSON.stringify(edge),
                fullStart: stmt.getFullStart(),
                start: tag?.pos ?? stmt.getStart(),
                end: stmt.getEnd(),
              });
              continue;
            }
          }
        }
      }
    }

    custom(stmt);
  }

  const resolve = (e: PendingEdge): Edge | undefined => {
    const from = idByVar.get(e.fromVar);
    const to = idByVar.get(e.toVar);
    if (!from || !to) return undefined;
    const edge = { kind: e.kind, from, to, props: e.props };
    return { id: e.id ?? edgeId(edge), ...edge };
  };
  const edges = pending.map(resolve).filter((e): e is Edge => !!e);
  for (const s of segments) {
    if (s.type === "edge" && s.id) s.id = resolve(JSON.parse(s.id) as PendingEdge)?.id;
  }

  // The diagram is canvas-only: code cannot carry it, so it passes through untouched (pruned of what the code no longer has).
  const graph: Graph = { version: 1, app: previous.app, nodes, edges };
  // Waivers are a person's decisions, so they pass through too, minus any whose node or edge is gone. A file's waiver
  // (target "file:...") has no node: it is only valid while its content matches, which securityFindings checks.
  const ids = new Set([...nodes.map((n) => n.id), ...edges.map((e) => e.id)]);
  const waivers = (previous.security?.waivers ?? []).filter(
    (w) => ids.has(w.target) || w.target.startsWith("file:"),
  );
  const withSecurity: Graph = waivers.length ? { ...graph, security: { waivers } } : graph;
  const withFinops: Graph = previous.finops
    ? pruneFinOps({ ...withSecurity, finops: previous.finops })
    : withSecurity;
  return {
    graph: previous.diagram
      ? pruneDiagram({ ...withFinops, diagram: previous.diagram })
      : withFinops,
    segments,
  };
}
