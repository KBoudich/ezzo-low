# Proposal: SST Knowledge Registry, Conformance & Honesty Architecture

**Status:** Design Proposal (read-only audit; no code modified)  
**Target repo:** `ezzo-low` (Bun monorepo, SST `4.17.2` pinned in `packages/catalog/sst-project/package.json`)  
**Date:** 2026-12-02

---

## Summary

1. `ezzo-low`'s `catalog.json` (extracted from SST `4.17.2`) is complete (64 components: 47 AWS, 17 Cloudflare), but **12 separate hand-kept lists** across `catalog`, `graph`, `sync`, `ai`, and `web` decide what the app can wire, read, design, warn about, and emit.
2. When those lists drift from `catalog.json`, the app falsely claims SST cannot do trivial things (like WebSocket APIs before `beb9733`, or the stale warning still left in `packages/web/src/importDiagram.ts:399`).
3. Audit verification corrected the baseline: **16 of 47 AWS components** (and **all 17 Cloudflare components**) appear in neither `kindHints` nor `DESIGN_KINDS`, and **26 of 37 public SST methods** are unwired.
4. Direct inspection of SST `4.17.2` sources also uncovered runtime traps: `Router.routeSite()` is deprecated and **throws at runtime**; `Bucket.subscribe*()` is deprecated and allows only one subscriber; `aws.Cron` is deprecated in favour of `aws.CronV2`; `ApiGatewayV1` requires `api.deploy()` after routes.
5. **Single source of truth:** introduce a typed `ComponentRegistry` in `packages/catalog/src/registry/` covering every catalog component and method, and generate `rulesFor`, `kindHints`, `DESIGN_KINDS`, `OFFERED`/`WIDE`, `frontends`, `idleCost`, `prerequisites`, `URL_KINDS`, route validation, and `needsWork` from it.
6. **Conformance tests (zero API spend):** fail CI whenever any `catalog.json` component or public method is neither modelled nor explicitly marked `unsupported` / `deprecated`, plus golden round-trip tests (`emitFile` -> `parse`) for every wiring rule and a `bun run catalog:coverage` report.
7. **SST Knowledge Base (recommended):** **Hybrid (Option D)** — a compact generated core prompt (~2.5k tokens) plus deterministic local tool lookups (`lookup_sst_knowledge`, `lookup_sst_environment`) backed by a build-time knowledge bundle derived from SST `4.17.2` sources + curated traps. Zero extra LLM subagent calls, low token cost, fully unit-testable.
8. **Honesty UX:** enforce a 4-way distinction (`not_modelled_yet` vs `sst_lacks_use_pulumi` vs `sst_lacks_app_code` vs `not_a_cloud_resource`) so the app never tells a user "SST cannot do X" when the limitation is `ezzo-low`'s canvas model.
9. **Evaluation:** 15-diagram benchmark (starting with the Uber ride-sharing diagram) runnable offline against recorded readings/designs (zero API spend) and live with an OpenRouter key, scored on coverage, wiring correctness, cost awareness, and false-"unsupported" rate.
10. **Execution:** 5 phases; Phases 1–4 require **zero model/API spend** and eliminate the drift class of bugs before touching any live LLM evaluation.

---

## 1. Diagnosis

### Verification Scope

- **Verified by reading code & running scripts:** `packages/catalog/src/catalog.json`, `packages/catalog/scripts/extract.ts`, `packages/catalog/src/index.ts`, `frontends.ts`, `idle-cost.ts`, `prerequisites.ts`, `types.ts`, `packages/graph/src/index.ts`, `packages/sync/src/emit.ts`, `parse.ts`, `packages/ai/src/vision.ts`, `design.ts`, `playbook.ts`, `prompt.ts`, `ops.ts`, `agent.ts`, `packages/web/src/importDiagram.ts`, `DesignReport.tsx`, `designSession.ts`, and SST `4.17.2` platform TypeScript sources under `packages/catalog/sst-project/.sst/platform/src/components/`.
- **Verified by running commands:** `bun run typecheck` (all 13 packages pass), `bun test packages/catalog packages/graph packages/sync packages/ai` (239/239 pass; full `bun test packages` had 56 failures in sandboxed local-port/HTTP tests for `collab`, `github`, `preview` unrelated to catalog/AI).
- **Inferred:** Token counts for prompt options (estimated at ~4 chars/token from measured byte sizes of `catalog.json` = 216,306 bytes and `playbook.ts` = 5,665 bytes).

### Audit Verification & Corrections

The prior audit ("46 `aws.*` components, 24 in neither") is close, but exact counts against `catalog.json` (SST `4.17.2`) are:

| Metric | Prior Audit | Verified (`catalog.json`, SST 4.17.2) |
| --- | --- | --- |
| Total catalog components | — | **64** (`47 aws.*`, `17 cloudflare.*`) |
| `aws.*` in BOTH `kindHints` and `DESIGN_KINDS` | — | **27** |
| `aws.*` ONLY in `kindHints` (missing from `DESIGN_KINDS`) | — | **2** (`aws.ApiGatewayV1`, `aws.Cdn`) |
| `aws.*` ONLY in `DESIGN_KINDS` (missing from `kindHints`) | — | **2** (`aws.Astro`, `aws.Auth`) |
| `aws.*` in NEITHER `kindHints` nor `DESIGN_KINDS` | 24 of 46 | **16 of 47** |
| `cloudflare.*` in NEITHER `kindHints` nor `DESIGN_KINDS` | — | **17 of 17** |
| Public methods in `catalog.json` | — | **37 total; 26 unwired, 11 wired** |

The **16 `aws.*` components invisible to both reader and designer**:
`aws.Analog`, `aws.AppSync`, `aws.CognitoIdentityPool`, `aws.CronV2`, `aws.DnsValidatedCertificate`, `aws.Dsql`, `aws.Efs`, `aws.Nuxt`, `aws.OpenControl`, `aws.React`, `aws.Remix`, `aws.SolidStart`, `aws.SvelteKit`, `aws.TanStackStart`, `aws.Vector`, `aws.Workflow`.

The **12 scattered hand-kept lists** currently driving behaviour:

1. `handWritten`, `NO_LINK`, `HAS_URL` in `packages/catalog/src/index.ts`
2. `frontends` in `packages/catalog/src/frontends.ts`
3. `IDLE_COST` in `packages/catalog/src/idle-cost.ts`
4. `missingPrerequisites` hardcoded checks in `packages/catalog/src/prerequisites.ts`
5. `ROUTE`, `WEBSOCKET_ROUTE`, `routeAllowed`, `defaultRoute` in `packages/graph/src/index.ts`
6. `URL_KINDS` and `loadBalancer.instance` special-casing in `packages/sync/src/emit.ts` and `parse.ts`
7. `kindHints` in `packages/ai/src/vision.ts`
8. `DESIGN_KINDS`, `needsVpc`, and 5 hardcoded semantic checks in `packages/ai/src/design.ts`
9. `playbook` prose in `packages/ai/src/playbook.ts`
10. `OFFERED` and `WIDE` palettes in `packages/ai/src/prompt.ts` (used by `agent.ts`)
11. `needsWork()` hardcoded warnings in `packages/web/src/importDiagram.ts`
12. `classifyCell` mapping table in `packages/web/src/import/drawio.ts`

### Classes of Gaps Missed in the Initial Audit

1. **Stale hardcoded UX warning after a fix (`importDiagram.ts:399-402`):** Even after commit `beb9733` added WebSocket route wiring to `catalog`, `graph`, `ai`, and `web/App.tsx`, `needsWork()` in `packages/web/src/importDiagram.ts` still unconditionally pushes `"<Name> (WebSocket API) has no routes yet: the canvas cannot wire WebSocket routes, add them in code."` on every WebSocket design!
2. **SST 4.17.2 runtime traps & deprecations not captured by `extract.ts`:**
   - **`aws.Router.routeSite()` throws `VisibleError` at runtime** (`router.ts:2653-2657`): `"The 'routeSite' function has been deprecated. Configure the new 'route' prop on the site component to route the site through this Router."` (On `StaticSite`/`SsrSite` the prop is `router?: Prettify<RouterRouteArgs>`). Wiring `Router.routeSite` naively would emit code that crashes `sst deploy`.
   - **`aws.Bucket.subscribe()`, `subscribeQueue()`, `subscribeTopic()` are all `@deprecated`** (`bucket.ts:1323-1693`) and call `this.ensureNotSubscribed()`, meaning **only one subscriber per bucket is allowed** with those methods. SST v4's replacement is `bucket.notify({ notifications: [...] })`, which supports multiple subscribers (Function, Queue, Topic).
   - **`aws.Cron` is `@deprecated`** (`cron.ts:194`: `Use CronV2 instead`), yet `ezzo-low` exposes `aws.Cron` everywhere and hides `aws.CronV2` completely.
   - **`aws.ApiGatewayV1` requires `api.deploy()`** (`apigatewayv1.ts:1305`) after all `api.route(...)` calls; without it, REST API routes are never deployed.
   - **`extract.ts` drops class-level and method-level `@deprecated` tags**, drops method parameter types, and drops `getSSTLink()` return shapes.
3. **Missing required references & prerequisite drift:**
   - `packages/catalog/src/prerequisites.ts` only auto-creates `Cluster` for `aws.Service` and `Vpc` for `Cluster`, `Alb`, `Redis`. It **misses** required `vpc` on `aws.Postgres`, `aws.Mysql`, `aws.Aurora`, `aws.Efs`, and required `cluster` on `aws.Task`.
   - `packages/ai/src/design.ts:376` has its own separate `needsVpc` list (`Service`, `Cluster`, `Alb`, `Redis`, `Postgres`, `Mysql`, `OpenSearch`) which disagrees with `prerequisites.ts` and omits `Aurora`, `Efs`, `Task`, `Dsql`.
   - `refRules()` in `packages/catalog/src/index.ts:102` only inspects top-level `p.type.split("|")[0]`, missing nested component refs like `Service.loadBalancer.instance` (hand-coded in 3 files) and `StaticSite/SsrSite.router.instance`.
4. **Props the designer cannot set or gets trapped by:**
   - `describeKind()` (`packages/ai/src/prompt.ts:43`) hides all optional `complex` props except `fields` and `primaryIndex`. As a result, the designer **cannot see** critical props like `aws.Router.waf`, `aws.Dynamo.stream`, `aws.Service.scaling`/`capacity`/`loadBalancer`/`public`, `aws.Vpc.nat`/`bastion`, `aws.Aurora.scaling`, `aws.Auth.issuer`, or `aws.ApiGatewayV2.cors` — it only knows about the few mentioned in `playbook.ts` prose!
   - Required `complex` props like `aws.Alb.listeners`, `aws.StepFunctions.definition`, `aws.Realtime.authorizer`, `aws.Cdn.origins`/`defaultCacheBehavior` have no structured default or schema guidance, causing dry-run `incomplete` failures.
   - `sst.Secret` is a top-level construct (`src/components/secret.ts`), not under `aws/` or `cloudflare/`, so `extract.ts` skips it completely — `playbook.ts` tells the designer to mention `sst.Secret` in caveats, but it cannot be placed or linked on the canvas.
5. **Link semantics & permission traps:**
   - `catalog.json` stores `linkable: boolean`, but not **what** `getSSTLink()` exposes or grants. For example, linking `Function -> ApiGatewayWebSocket` automatically exposes `Resource.<Name>.managementEndpoint` AND grants `execute-api:ManageConnections` (`apigateway-websocket.ts:885-898`). Without this fact, models hallucinate manual IAM policies or claim push-to-client is unsupported.
   - Conversely, `aws.Bucket.subscribe` does **not** grant the subscriber function read/write access to the bucket; the function must still `link: [bucket]`.
   - `NO_LINK` only excludes `aws.ApiGatewayV2`, while `aws.ApiGatewayV1` and `aws.ApiGatewayWebSocket` have `link`? (Wait: verified in `catalog.json`, `ApiGatewayV2` has `link` prop, `ApiGatewayWebSocket` does not have a `link` prop; `ApiGatewayV1` does have `link` — needs consistent treatment).
   - `HAS_URL` in `packages/catalog/src/index.ts:93` only lists `["aws.ApiGatewayV2", "cloudflare.Worker"]`, preventing frontends from pointing at `aws.Router`, `aws.ApiGatewayV1`, `aws.ApiGatewayWebSocket`, or `aws.Service` via `url` edges.
6. **Environment, naming, `sst dev` vs `sst deploy`, and provider/region constraints:**
   - **Naming:** `PASCAL_CASE` is enforced in `graph`, `varOf()` guards JS reserved words + `sst`, but AWS-specific limits (e.g. S3 bucket / Dynamo / IAM logical name lengths, `Cron` vs `CronV2` schedule expressions `rate(...)` / `cron(...)` / `at(...)`) are not surfaced.
   - **`dev` vs `deploy`:** `Service`, `Task`, `Postgres`, `Mysql`, `Aurora`, `Redis`, `OpenSearch` have `dev` props (local command / local DB tunnel) and behave differently under `sst dev` vs `sst deploy`. `Vpc` with `bastion: true` is needed to reach private RDS/Redis from `sst dev`.
   - **Region/Provider:** `aws.Dsql` is only available in select AWS regions; `aws.Router` / CloudFront certificates require `us-east-1` (handled automatically by SST `DnsValidatedCertificate`, which is hidden); `aws.OpenSearch` does not require a `vpc` prop in SST (public endpoint by default unless `vpc` is set), contradicting `design.ts:383`.
   - **Idle cost nuances:** `idle-cost.ts` flags `aws.Aurora` unconditionally even though Serverless v2 with `scaling.min: 0` pauses to 0 ACU; `aws.Router` with `waf: true` has fixed monthly cost but is not in `idle-cost.ts` (only prose); `aws.Vpc` only bills idle when `nat` or `bastion` is enabled.

---

## 2. Single Source of Truth: Component Registry

### Location & Layering

Place the registry in **`packages/catalog/src/registry/`** (exported from `@ezzo-low/catalog`):

```text
packages/catalog/
  scripts/
    extract.ts              # Enhanced: extracts catalog.json + method signatures, deprecations, getSSTLink()
    coverage.ts             # New: `bun run catalog:coverage` report
  src/
    catalog.json            # Generated from SST sources (machine truth: props, types, methods, linkable, linkInfo)
    registry/
      types.ts              # RegistryEntry, MethodSpec, WiringSpec, CostProfile, Trap, etc.
      aws.ts                # Authored entries for all 47 aws.* components
      cloudflare.ts         # Authored entries for all 17 cloudflare.* components
      index.ts              # Merges catalog.json + authored registry -> derived views (rulesFor, kindHints, etc.)
```

**Rule of ownership:**
- **`catalog.json` (derived, never hand-edited):** exact SST version, constructor, `linkable`, `deprecated` (on class, props, methods), props with types/controls/defaults, public method names & parameter summaries, and `getSSTLink()` properties + IAM actions.
- **`registry/{aws,cloudflare}.ts` (authored, human-reviewed):** semantic intent (`purpose`, `aliases`), designer eligibility (`tier`), connection/method modelling (`wiring`, `unwiredMethods`), route syntax/defaults, notable complex props to expose to AI, prerequisites, idle-cost predicate, `needsWork` checks, and SST traps.
- **Everything else is GENERATED from `registry/index.ts`:** `rulesFor()`, `frontends`, `idleCostWarnings()`, `missingPrerequisites()`, `URL_KINDS`, `routeAllowed()`, `defaultRoute()`, `kindHints`, `DESIGN_KINDS`, `OFFERED`/`WIDE`, `describeKind()`, and `needsWork()`.

### Data Model (TypeScript Types)

```ts
// packages/catalog/src/registry/types.ts
import type { ConnectionRule } from "../types";

export type SupportStatus =
  | { state: "supported" }
  | { state: "partial"; caveat: string }
  | { state: "unsupported"; reason: string; alternative?: string }
  | { state: "deprecated"; replacedBy: string; reason: string };

export type DesignTier =
  | "core"       // Default palette (OFFERED / small canvas assistant)
  | "standard"   // Full designer & WIDE palette
  | "advanced"   // Available via describe_kind / explicit user mention
  | "excluded";  // Never proposed (deprecated or unsupported)

export type MethodDisposition =
  | { status: "wired"; ruleIndex: number }
  | { status: "unsupported"; reason: string; alternative?: string }
  | { status: "deprecated"; reason: string; replacedBy?: string }
  | { status: "runtime-only"; reason: string }; // e.g., getListener(), getFunction(), addEnvironment()

export type RouteSpec = {
  /** Regex string (compiled once) for valid route values. */
  pattern: string;
  /** Human-readable examples shown in prompts and validation errors. */
  examples: string[];
  /** Error message when an invalid route is supplied. */
  errorHint: string;
  /** Default route generator strategy. */
  defaultStrategy: "http-get-slug" | "router-path-slug" | "websocket-default";
};

export type PrerequisiteSpec = {
  prop: string;
  targetKind: string;
  defaultName: string;
  /** Whether the component is invalid without it (true) vs optional (false). */
  required: boolean;
};

export type IdleCostSpec =
  | { billsWhileIdle: "never" }
  | { billsWhileIdle: "always"; reason: string }
  | {
      billsWhileIdle: "conditional";
      reason: string;
      /** Evaluates node props; true means idle cost applies (defaults to true when props unknown). */
      whenProps?: (props: Record<string, unknown>) => boolean;
    };

export type FrontendSpec = {
  framework: string;
  apiEnv: string;
  authEnv: string;
  template?: string;
};

export type NeedsWorkCheck = {
  id: string;
  /** Plain message shown to the user when the condition triggers. */
  message: (ctx: {
    name: string;
    props: Record<string, unknown>;
    outgoingKinds: string[];
    incomingKinds: string[];
  }) => string | undefined;
};

export type ComponentRegistryEntry = {
  kind: string;
  status: SupportStatus;
  /** One-line purpose for reader (kindHints) and designer. */
  purpose: string;
  /** Common AWS/diagram names that map to this kind (helps reader & draw.io import). */
  aliases?: string[];
  /** Which AI palettes include this component. */
  tier: DesignTier;
  /**
   * Hand-authored connection rules (calls, nested refs, inline-arn, inline-handler).
   * Top-level component refs and `link` are still auto-derived from catalog.json unless overridden.
   */
  wiring?: ConnectionRule[];
  /** Suppress auto-derived `link` rule (e.g. aws.ApiGatewayV2 puts links on route functions). */
  suppressLink?: boolean;
  /** Whether a frontend can target this component with a `url` edge and emitConfig exports its `.url`. */
  exposesPublicUrl?: boolean;
  /** Route syntax & defaults if this component has a `route` ConnectionRule. */
  route?: RouteSpec;
  /**
   * Disposition of EVERY public method in catalog.json for this component.
   * Conformance tests fail if any catalog method is missing here.
   */
  methods: Record<string, MethodDisposition>;
  /**
   * Optional complex props worth surfacing to the AI designer (e.g. "waf", "stream", "scaling"),
   * with a one-line usage hint.
   */
  notableProps?: Record<string, string>;
  /** Default props filled when created without explicit props (e.g. frontend template path). */
  defaultProps?: Record<string, unknown>;
  /** Required component references auto-added by prerequisites.ts. */
  prerequisites?: PrerequisiteSpec[];
  /** Frontend metadata (generates `frontends` and `inline-env` url rules). */
  frontend?: FrontendSpec;
  /** Idle-cost profile (replaces idle-cost.ts). */
  idleCost: IdleCostSpec;
  /** Concrete SST v4 traps, dev-vs-deploy notes, and permission caveats for the KB/designer. */
  traps?: string[];
  /** Post-design checks replacing hardcoded `needsWork()` in web/importDiagram.ts. */
  needsWork?: NeedsWorkCheck[];
};
```

### Three Worked Entries

#### 1. `aws.ApiGatewayWebSocket`

```ts
"aws.ApiGatewayWebSocket": {
  kind: "aws.ApiGatewayWebSocket",
  status: { state: "supported" },
  purpose: "WebSocket API for push to clients and two-way messaging ($connect, $disconnect, $default, or action keys routed to functions).",
  aliases: ["API Gateway WebSocket", "WebSocket API", "WS Gateway"],
  tier: "standard",
  exposesPublicUrl: true,
  wiring: [
    { kind: "route", syntax: "call", method: "route", argProp: "route", to: ["aws.Function"] },
  ],
  route: {
    pattern: "^(\\$connect|\\$disconnect|\\$default|[A-Za-z][\\w.-]*)$",
    examples: ["$connect", "$disconnect", "$default", "sendMessage"],
    errorHint: 'a WebSocket API -> Function connection needs a route key: "$connect", "$disconnect", "$default" or an action name such as "sendMessage"',
    defaultStrategy: "websocket-default",
  },
  methods: {
    route: { status: "wired", ruleIndex: 0 },
    addAuthorizer: {
      status: "unsupported",
      reason: "WebSocket Lambda authorizers are not modelled on the canvas yet; add api.addAuthorizer() in code.",
    },
  },
  notableProps: {
    domain: 'Custom WebSocket domain, e.g. "ws.example.com".',
  },
  idleCost: { billsWhileIdle: "never" },
  traps: [
    "Linking a Function to ApiGatewayWebSocket (Function -> ApiGatewayWebSocket) exposes Resource.<Name>.managementEndpoint and automatically grants execute-api:ManageConnections so the function can push messages back to clients.",
    "Store connectionIds in aws.Dynamo during $connect and delete them on $disconnect; API Gateway WebSocket does not store active connections for you.",
  ],
  needsWork: [
    {
      id: "ws-no-routes",
      message: ({ name, outgoingKinds }) =>
        outgoingKinds.includes("route")
          ? undefined
          : `${name} (WebSocket API) has no routes yet: connect it to a Function with a route key such as "$connect" or "$default".`,
    },
  ],
},
```

*(Note how `needsWork` now only fires when there really are no routes, replacing the broken unconditional warning in `importDiagram.ts:399`.)*

#### 2. `aws.Bucket` (with its `subscribe*` variants and `notify`)

```ts
"aws.Bucket": {
  kind: "aws.Bucket",
  status: { state: "supported" },
  purpose: "S3 object storage for uploads, assets, and data lakes.",
  aliases: ["Amazon S3", "S3 Bucket", "Object Storage", "Data Lake"],
  tier: "core",
  wiring: [
    { kind: "subscribe", syntax: "call", method: "subscribe", single: true, to: ["aws.Function"] },
    { kind: "subscribe", syntax: "call", method: "subscribeQueue", single: true, to: ["aws.Queue"] },
    { kind: "subscribe", syntax: "call", method: "subscribeTopic", single: true, to: ["aws.SnsTopic"] },
  ],
  methods: {
    subscribe: {
      status: "wired",
      ruleIndex: 0,
    },
    subscribeQueue: {
      status: "wired",
      ruleIndex: 1,
    },
    subscribeTopic: {
      status: "wired",
      ruleIndex: 2,
    },
    notify: {
      status: "unsupported",
      reason: "Multi-subscriber bucket.notify({ notifications: [...] }) is not modelled on the canvas yet; single Function/Queue/Topic subscriptions use subscribe/subscribeQueue/subscribeTopic (for multiple subscribers on one bucket, use notify() in code).",
    },
  },
  notableProps: {
    access: '"public" | "cloudfront" — controls bucket public/CloudFront access.',
    cors: "CORS rules for browser direct uploads (presigned URLs).",
    versioning: "boolean — enables S3 object versioning.",
  },
  idleCost: { billsWhileIdle: "never" },
  traps: [
    "In SST 4.17.2, bucket.subscribe(), subscribeQueue(), and subscribeTopic() are deprecated in favour of bucket.notify() and allow AT MOST ONE subscriber per bucket (calling twice throws). For multiple subscribers on one bucket, edit infra/app.ts to use bucket.notify({ notifications: [...] }).",
    "Subscribing a Function to a Bucket does NOT grant S3 read/write permissions; link the Function to the Bucket as well (Function -> Bucket).",
  ],
},
```

*(Note: Once `sync` adds a `bucket.notify` emitter/parser in a later phase, `notify` flips to `status: "wired"` and `subscribe*` flip to `status: "deprecated"` — no prompt files edited by hand.)*

#### 3. `aws.Router` (with `route`, `routeBucket`, and deprecated `routeSite`)

```ts
"aws.Router": {
  kind: "aws.Router",
  status: { state: "supported" },
  purpose: "CloudFront edge router and CDN in front of APIs, services, buckets, and sites, with optional WAF.",
  aliases: ["CloudFront", "Edge Router", "CDN", "AWS WAF"],
  tier: "standard",
  exposesPublicUrl: true,
  wiring: [
    {
      kind: "route",
      syntax: "call",
      method: "route",
      argProp: "route",
      targetForm: "url",
      to: ["aws.ApiGatewayV2", "aws.ApiGatewayV1", "aws.Service"],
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
  route: {
    pattern: "^\\/\\S*$",
    examples: ["/api/*", "/assets/*", "/"],
    errorHint: 'a Router -> target connection needs a path like "/api/*" (or "/" for the default)',
    defaultStrategy: "router-path-slug",
  },
  methods: {
    route: { status: "wired", ruleIndex: 0 },
    routeBucket: { status: "wired", ruleIndex: 1 },
    routeSite: {
      status: "deprecated",
      reason: "Router.routeSite() throws VisibleError in SST 4.17.2.",
      replacedBy: "Set the `router: { instance: router, path: \"/...\" }` prop on the site component (StaticSite, Nextjs, Astro, etc.).",
    },
  },
  notableProps: {
    waf: "boolean | WafArgs — attaches an AWS WAF WebACL to the CloudFront distribution (adds fixed monthly cost).",
    domain: 'Custom domain string or object, e.g. "app.example.com".',
  },
  idleCost: {
    billsWhileIdle: "conditional",
    reason: "A Router with waf: true attaches an AWS WAF WebACL, which carries a fixed monthly fee even with no traffic.",
    whenProps: (props) => Boolean(props.waf),
  },
  traps: [
    "Never emit router.routeSite() — SST 4.17.2 throws VisibleError. Frontends attach to a Router via the site's `router: { instance: myRouter, path: \"/app\" }` prop.",
    "Do not mix the inline `routes` prop with `.route()` / `.routeBucket()` calls on the same Router; SST throws VisibleError.",
    "A Router must route to at least one target (API, Service, Bucket, or Site) to serve as an entry point.",
  ],
},
```

### Migration Steps from Current Hand-Kept Lists

1. **Extend `packages/catalog/scripts/extract.ts`** to also extract: class-level `deprecated`, method-level `deprecated` + parameter signature string, and `getSSTLink()` property names + IAM action strings. Re-run `bun run catalog:extract` (deterministic, offline against local `.sst/platform`).
2. **Create `packages/catalog/src/registry/`** (`types.ts`, `aws.ts`, `cloudflare.ts`, `index.ts`) and populate all 64 entries.
3. **Replace hand-kept consumers one by one** (preserving public exports so downstream imports don't break):
   - `packages/catalog/src/index.ts`: derive `handWritten`, `NO_LINK`, `HAS_URL`, `rulesFor()` from registry.
   - `packages/catalog/src/frontends.ts`: derive `frontends` from `entry.frontend`.
   - `packages/catalog/src/idle-cost.ts`: derive `IDLE_COST` + conditional prop evaluation from `entry.idleCost`.
   - `packages/catalog/src/prerequisites.ts`: derive prerequisite chains from `entry.prerequisites` (topologically ordered so `Service -> Cluster -> Vpc` and `Task -> Cluster -> Vpc` and `Postgres/Mysql/Aurora/Redis/Efs -> Vpc` all work).
   - `packages/graph/src/index.ts`: accept optional route spec or move `routeAllowed`/`defaultRoute` lookup to read from `@ezzo-low/catalog` (note: check package dependency direction — `catalog` depends on `graph`, so `graph` can keep generic regex helpers while `catalog` exports `routeAllowedFor(kind, route)` and `defaultRouteFor(kind, targetName)`).
   - `packages/sync/src/emit.ts`: derive `URL_KINDS` from `entry.exposesPublicUrl || Boolean(entry.frontend)`.
   - `packages/ai/src/vision.ts`: replace `kindHints` with `registry.purposeFor(kind)`.
   - `packages/ai/src/design.ts` & `prompt.ts`: derive `DESIGN_KINDS`, `OFFERED`, `WIDE`, `needsVpc`, and `describeKind()` notable props from registry.
   - `packages/web/src/importDiagram.ts`: replace hardcoded `needsWork()` with `registry.needsWork(design)`.

---

## 3. Conformance Tests & Coverage Report

All conformance tests live in `packages/catalog/test/conformance.test.ts` and `packages/sync/test/wiring-golden.test.ts` and run under `bun test` with **zero model/API spend**.

### Test Suite 1: Catalog <-> Registry Conformance (`packages/catalog/test/conformance.test.ts`)

Fails CI if any of these invariants break (e.g. after bumping SST and re-running `bun run catalog:extract`):

1. **100% Component Coverage:** Every `kind` in `catalog.json` has an entry in `registry`, and every `kind` in `registry` exists in `catalog.json`. (No orphan entries, no silent omissions.)
2. **100% Method Disposition:** For every component `c` in `catalog.json`, every method `m` in `c.methods` exists in `registry[c.kind].methods`, and vice versa.
3. **Rule Index & Method Validity:** Every method with `status: "wired"` points to a valid `wiring[ruleIndex]` whose `syntax === "call"` and `method === m`. Every target kind in `rule.to` (when not `"*"`) exists in `catalog.json`.
4. **Deprecation Alignment:** If `catalog.json` marks a component or method `deprecated: true`, the registry entry MUST NOT have `tier: "core" | "standard"` without an explicit `status.state === "deprecated"` or documented override.
5. **Prerequisite Completeness:** Every required prop in `catalog.json` whose type starts with another catalog component in the same namespace (e.g. `vpc: Vpc`, `cluster: Cluster`) MUST either appear in `entry.prerequisites` or have an explicit `notableProps` / `status: "unsupported"` explanation.
6. **Route Spec Consistency:** Every component with a `wiring` rule of `kind: "route"` MUST define `entry.route`, and every `example` in `entry.route.examples` MUST match `new RegExp(entry.route.pattern)`.
7. **Notable Props Validity:** Every key in `entry.notableProps` and `entry.defaultProps` MUST exist in `catalog.json`'s `c.props` and not be deprecated.
8. **AI Palette Integrity:** Every kind with `tier !== "excluded"` MUST have a non-empty `purpose` (≤ 180 chars) and `status.state !== "unsupported"`.

### Test Suite 2: Golden Round-Trip Tests per Wiring (`packages/sync/test/wiring-golden.test.ts`)

Iterates over **every `ConnectionRule` in the registry** (auto-discovered from `registry`, so adding a new rule automatically requires a fixture or fails the test!):

- For each `(fromKind, rule, toKind)` pair:
  1. Constructs a minimal valid `Graph` with `fromNode`, `toNode`, and one edge produced by `edgeProps(rule, sampleRoute)`.
  2. Asserts `assessConnection(fromNode, toNode).ok === true` and `ownerRule(...) === rule`.
  3. Runs `const code = emitFile(graph)`.
  4. Runs `const parsed = parse(code, { app: graph.app, nodes: graph.nodes })`.
  5. Asserts `normalize(parsed.graph)` equals `normalize(graph)` (nodes, edges, props, no locked custom nodes created).
  6. Asserts `emitFile(parsed.graph) === code` (idempotent emit).
- Specifically fails if a new wiring rule is added to `registry` without `sync/emit.ts` and `sync/parse.ts` supporting its syntax (for example, `inline-ref` with nested dot-path like `router.instance`, or `call` with `single: true` on `Bucket.subscribeQueue`).

### Coverage Report Command (`bun run catalog:coverage`)

Script: `packages/catalog/scripts/coverage.ts` (wired in root `package.json` as `"catalog:coverage": "bun run --filter=@ezzo-low/catalog coverage"`).

Outputs a deterministic Markdown/text table (and `--json` flag for CI diffing):

```text
SST 4.17.2 Coverage Report
Components: 64 total | 38 supported | 6 partial | 18 unsupported | 2 deprecated
Methods:    37 total | 17 wired     | 11 unsupported | 5 deprecated | 4 runtime-only

UNSUPPORTED / PARTIAL (user-facing reason):
- aws.AppSync [unsupported]: GraphQL schema/resolver wiring is not modelled on the canvas yet; add in infra/app.ts or use aws.ApiGatewayV2.
- aws.Bucket.notify [unsupported]: Multi-subscriber bucket.notify() is not modelled yet; canvas supports one subscriber via subscribe/subscribeQueue/subscribeTopic.
- aws.Router.routeSite [deprecated]: Throws in SST 4.17.2; attach sites via the site's `router` prop instead.
...
```

---

## 4. SST Knowledge Base / SST-Aware Agent

### Options Evaluated

| Dimension | (a) Full KB injected into designer prompt | (b) Retrieval of relevant entries per picture | (c) Dedicated "SST Expert" subagent (LLM tool-call) | (d) **Recommended: Hybrid (Compact Core + Deterministic Local Tool)** |
| --- | --- | --- | --- | --- |
| **Source of truth** | Generated Markdown from `catalog.json` + registry + SST docs | Same KB, indexed by component/topic; selected from reader output | Second LLM with SST KB in its system prompt | Same generated KB JSON (`sst-knowledge.json`) from `catalog.json` + registry + curated SST env notes |
| **Token cost per import** | ~12k–20k input tokens on *every* turn of the designer loop (×3–6 turns = 40k–100k tokens) | ~3k–5k input tokens (fixed once per design) | +2k–8k tokens + **extra LLM round-trip(s)** and latency (+3–8s per question) | **~2.5k core prompt** + **~400–800 tokens per tool call** (only for components actually in play) |
| **Failure modes** | Prompt bloat degrades weaker models; hits context/cost ceiling as SST grows | Retrieval miss if reader mislabels a box (e.g. misses that "push to drivers" needs `ApiGatewayWebSocket`) | Subagent can still hallucinate; doubles API spend & failure surface; hard to test deterministically | Designer must call `lookup_sst` when unsure (mitigated by always including the 1-line index of all supported kinds + env topics in the core prompt) |
| **Testability** | Snapshot test on prompt text | Unit test retrieval recall on eval cases | Non-deterministic; requires live API keys to test | **100% deterministic unit tests** on KB contents, tool output, and schema; zero API spend |
| **Refresh on SST release** | `bun run catalog:extract` + `bun run kb:build` | Same | Same | Same: `bun run catalog:extract` -> conformance tests flag every new/changed/deprecated component or method -> update registry -> `bun run kb:build` |

### Recommendation: Option (d) — Compact Core + Deterministic Local Knowledge Tool

**Why not (c) a second LLM subagent?**
`ezzo-low` is BYOK (the user pays per token/call) and cost-first. The designer is *already* a tool-calling agent (`packages/ai/src/design.ts` already has `describe_kind`, `search_pulumi`, `estimate_cost`, `check_connection`). Calling a second LLM to answer "can `ApiGatewayWebSocket` push to clients?" burns extra money and latency to re-summarize facts we can return **deterministically in <1ms** from a structured local knowledge bundle.

**How Option (d) works:**
1. **Build-time artifact (`packages/catalog/src/sst-knowledge.json`, committed, generated by `bun run catalog:extract`):**
   - Merges `catalog.json` (props, defaults, `getSSTLink()` outputs & IAM permissions, deprecations) + `registry` (purpose, wiring, notable props, idle cost, traps) + `packages/catalog/src/knowledge/environment.ts` (curated SST v4 environment topics).
2. **Compact Core in `designSystemPrompt()` (~2,500 tokens):**
   - The SST architect principles (trimmed `playbook.ts`: cost-first, compute/data/auth/Pulumi preference order, stages).
   - A compact **1-line index** of all supported SST kinds (`kind: purpose [idle-cost-tag]`) and all SST environment topic slugs (`stages`, `dev-vs-deploy`, `linking-and-iam`, `secrets`, `vpc-and-bastion`, `transforms`, `pulumi-interop`, `regions`).
   - Instruction: *"Before using a component you are unsure about or rejecting a capability, call `lookup_sst_knowledge(topic)`."*
3. **Upgraded local tools in `design.ts` (zero extra LLM calls):**
   - Replace `describe_kind` with **`lookup_sst_knowledge({ topics: string[] })`** (batched! Accepts 1–6 component kinds or environment topic slugs in a single tool call to minimize turns). Returns the structured KB entry: props, wiring, `getSSTLink()` outputs & IAM permissions, idle cost, `dev` behaviour, and traps.
   - Keep `search_pulumi`, `estimate_cost` (now prop-aware, e.g. knows `Router` with `waf: true` bills idle), and `check_connection` (now returns the exact method/syntax and any trap, e.g. "enable `stream` on `Dynamo` first").

### What Goes in a KB Entry (Schema + 2 Worked Examples)

```ts
export type KnowledgeEntry = {
  id: string;                 // e.g. "aws.ApiGatewayWebSocket" or "env:linking-and-iam"
  kind: "component" | "environment";
  summary: string;
  whenToUse: string;
  whenNotToUse?: string;
  wiring: string[];           // Generated from registry wiring + refRules
  linkProvides?: {            // Extracted from SST getSSTLink()
    properties: string[];
    iamActions: string[];
  };
  notableProps: Record<string, string>;
  idleCost: string;
  devVsDeploy: string;
  traps: string[];
  codeSnippet: string;        // 3–8 lines of canonical SST v4 code
};
```

#### Example 1: `aws.ApiGatewayWebSocket`

```json
{
  "id": "aws.ApiGatewayWebSocket",
  "kind": "component",
  "summary": "Managed AWS API Gateway WebSocket API for bidirectional messaging and server-to-client push.",
  "whenToUse": "Real-time push to browsers/mobile apps (chat, live driver dispatch, notifications) without always-on servers.",
  "whenNotToUse": "High-fanout pub/sub over MQTT (use aws.Realtime) or simple request/response HTTP (use aws.ApiGatewayV2).",
  "wiring": [
    "route: api.route(\"$connect\" | \"$disconnect\" | \"$default\" | \"<action>\", fn.arn) -> aws.Function",
    "link target: Function -> ApiGatewayWebSocket (gives managementEndpoint + ManageConnections permission)"
  ],
  "linkProvides": {
    "properties": ["url", "managementEndpoint"],
    "iamActions": ["execute-api:ManageConnections"]
  },
  "notableProps": {
    "domain": "Custom domain string or ApiGatewayV2DomainArgs"
  },
  "idleCost": "Pay-per-use (connection minutes + messages). $0 while idle.",
  "devVsDeploy": "Works live in `sst dev`; route handlers run locally via SST Live Lambda.",
  "traps": [
    "Store connectionIds in aws.Dynamo in $connect and delete them in $disconnect.",
    "To push from any Lambda (e.g. a stream/queue consumer), link that Function to the WebSocket API and call ApiGatewayManagementApiClient with Resource.<Name>.managementEndpoint."
  ],
  "codeSnippet": "const ws = new sst.aws.ApiGatewayWebSocket(\"DriverWs\");\nws.route(\"$connect\", connectFn.arn);\nws.route(\"$default\", defaultFn.arn);\nconst pushFn = new sst.aws.Function(\"Push\", { handler: \"...\", link: [ws] });"
}
```

#### Example 2: `aws.Service` behind `aws.Alb`

```json
{
  "id": "aws.Service",
  "kind": "component",
  "summary": "Long-running ECS Fargate container service inside an aws.Cluster.",
  "whenToUse": "Stateful/long-lived connections, >15m work, steady high throughput where Fargate beats Lambda, or custom runtimes.",
  "whenNotToUse": "Spiky or low-traffic HTTP/event handlers (use aws.Function to scale to zero).",
  "wiring": [
    "ref (required): cluster -> aws.Cluster (which requires vpc -> aws.Vpc)",
    "ref (optional): loadBalancer.instance -> aws.Alb (share one ALB across multiple Services)",
    "link: Service -> any linkable SST component"
  ],
  "linkProvides": {
    "properties": ["url", "service"],
    "iamActions": []
  },
  "notableProps": {
    "image": "Dockerfile path or container image config (required to deploy).",
    "loadBalancer": "{ public?: boolean, ports?: [...], instance?: Alb } — omit `instance` to auto-create a dedicated ALB.",
    "scaling": "{ min?: number, max?: number, cpuUtilization?: number } — defaults to min: 1, max: 1.",
    "capacity": "\"spot\" for Fargate Spot on interruptible workloads.",
    "dev": "{ command: \"...\" } — runs locally during `sst dev` instead of building a Docker image."
  },
  "idleCost": "Always-on: bills by the hour for running tasks (default min: 1) plus ALB hourly cost if public/attached.",
  "devVsDeploy": "In `sst dev`, set `dev: { command }` to run the process locally with linked resources; otherwise `sst dev` skips container deployment.",
  "traps": [
    "Setting `loadBalancer: { ports: [...] }` WITHOUT `instance` creates a dedicated ALB per Service (extra hourly cost). Share one aws.Alb via `loadBalancer.instance` when fronting multiple Services.",
    "Requires an aws.Cluster and aws.Vpc. Keep Vpc `nat` off unless tasks in private subnets must reach the public internet."
  ],
  "codeSnippet": "const vpc = new sst.aws.Vpc(\"AppVpc\");\nconst alb = new sst.aws.Alb(\"AppAlb\", { vpc, listeners: [{ port: 80 }] });\nconst cluster = new sst.aws.Cluster(\"AppCluster\", { vpc });\nconst svc = new sst.aws.Service(\"Api\", { cluster, loadBalancer: { instance: alb, ports: [{ listen: \"80/http\" }] } });"
}
```

### SST Environment Knowledge Topics (`packages/catalog/src/knowledge/environment.ts`)

Authored once (~1.5k tokens total, fetched via `lookup_sst_knowledge(["env:..."])` when relevant):

| Topic Slug | What It Covers |
| --- | --- |
| `env:config-and-stages` | `sst.config.ts` structure (`app()`, `run()`), `$app.stage`, `removal: input?.stage === "production" ? "retain" : "remove"`, stage-gated cost knobs (`$app.stage === "production"` for NAT, WAF, scaling > 1). |
| `env:dev-vs-deploy` | `sst dev` (Live Lambda, local `dev.command` on `Service`/`Task`, local DB `dev` config, `sst tunnel` with `Vpc` bastion) vs `sst deploy` (full cloud build & immutable deploy). |
| `env:linking-and-iam` | How `link: [...]` works: injects encrypted metadata into `Resource.<Name>` SDK and attaches `getSSTLink().include` IAM permissions automatically; no manual env vars or IAM policies needed for SST components. |
| `env:linkable-and-pulumi` | Wrapping raw Pulumi resources (`aws.*`) in `sst.Linkable` with `properties` + explicit least-privilege `sst.aws.permission({ actions, resources })`; why `ezzo-low` holds Pulumi links for user approval. |
| `env:secrets` | `new sst.Secret("StripeKey")`, setting via `sst secret set StripeKey ... --stage ...`, linking via `link: [secret]`, reading via `Resource.StripeKey.value`. Never hardcode keys in props. |
| `env:transforms` | Escape hatch `transform: { ... }` on SST components to customize underlying Pulumi resources; `code-only` in `ezzo-low` (edited in `infra/app.ts`, never overwritten). |
| `env:vpc-and-bastion` | `aws.Vpc` defaults (`nat: false`, `bastion: false`), NAT hourly cost (`"ec2"` vs `"managed"`), why `bastion: true` is needed for `sst tunnel` to private RDS/Redis during local dev. |
| `env:regions-and-providers` | `providers: { aws: { region } }`, CloudFront/ACM `us-east-1` requirement (handled by SST), region-limited services (`aws.Dsql`), multi-provider pinning (`cloudflare`, `vercel`, `random`, `tls`). |

---

## 5. Honesty UX

### The Problem to Eliminate

Today, `vision.ts`, `design.ts`, `importDiagram.ts`, and `DesignReport.tsx` collapse four completely different situations into a single vague bucket (`"Not built (no SST component)"` / `"unsupported"`), which causes the app to imply SST lacks features it actually has (e.g. WebSockets, AppSync, multi-subscriber buckets, authorizers).

### 4-Way Honesty Taxonomy

| Category | Meaning | User-Facing Badge / Prefix | Action Offered to User |
| --- | --- | --- | --- |
| `not_modelled_yet` | **SST supports this**, but `ezzo-low`'s canvas/sync does not model it yet (e.g. `aws.AppSync`, `Bucket.notify`, `ApiGatewayWebSocket.addAuthorizer`). | **Add in code (SST supports this)** | Show exact SST construct/method name and 2-line code hint for `infra/app.ts` (which `ezzo-low` preserves as locked custom code). |
| `sst_lacks_use_pulumi` | SST has no native component, so a **Pulumi resource** is used (e.g. `aws.kinesis.FirehoseDeliveryStream`, `aws.dax.Cluster`, `aws.athena.Workgroup`). | **Pulumi resource** | Add Pulumi node on canvas; hold any `sst.Linkable` link behind explicit user approval. |
| `sst_lacks_app_code` | No dedicated SST component, best solved in **application code** inside `aws.Function` or `aws.Service` (e.g. consistent-hash ring, simple stream batching, custom auth logic). | **In function code** | Explain what the function implements and what managed feature is traded off (if any). |
| `not_a_cloud_resource` | Actors, external third-party APIs (Google Maps, Stripe), or diagram annotations/swimlanes. | **Outside AWS** / **Context** | For external APIs, note `sst.Secret` for API keys; never label as an SST limitation. |

### Wording Rules

1. **Never say "SST cannot" or "no SST component"** unless the item is verified absent from `catalog.json` (checked programmatically against `components.has(kind)`).
2. **Every `not_modelled_yet` message must name:** (a) what SST provides (`sst.aws.AppSync`), (b) that it is an `ezzo-low` canvas limit ("not modelled on the canvas yet"), and (c) what the user can do ("add it in `infra/app.ts` — the canvas keeps hand-written code intact").
3. **Keep every message ≤ 2 short, plain sentences.** No marketing tone, no apologies.

### Where Each Message Is Produced

- **`packages/catalog/src/registry/`**: owns the authoritative `status.reason` and `alternative` strings for every `unsupported` / `partial` / `deprecated` component and method.
- **`packages/catalog/src/index.ts`**: `connectionHint()` checks if a method exists in `registry[from.kind].methods` with `status: "unsupported"` before returning a generic `"cannot connect"` message — so dragging `Bucket -> Function` twice says `"A second subscriber on Bucket requires bucket.notify() in infra/app.ts (not modelled on the canvas yet)."` instead of a generic conflict error.
- **`packages/ai/src/design.ts`**: extend `dropped` schema with optional `reasonKind: "not_modelled_yet" | "sst_lacks" | "outside_scope"`; `checkDesign()` rejects any `dropped` item that claims SST lacks a component that IS in `catalog.json`.
- **`packages/web/src/importDiagram.ts` & `DesignReport.tsx`**:
  - Remove hardcoded WebSocket string at `importDiagram.ts:399-402`; call `registry.needsWork(design)`.
  - Split the single `"Not built (no SST component)"` note/section into `"Add in code (SST supports this)"` vs `"Not built (no SST component)"` based on `reasonKind`.

---

## 6. Evaluation

### 15-Diagram Benchmark Suite (`packages/ai/eval/diagrams/`)

Each case stores: (1) a source diagram image (or structured reading fixture for offline mode), (2) a `case.ts` spec with expected capabilities, required/forbidden SST kinds, expected wiring, and cost assertions.

| # | Domain / Diagram | Key Source Boxes | SST Features Exercised | Expected Mapping & Key Checks |
| --- | --- | --- | --- | --- |
| **1** | **Uber Ride-Sharing (Anchor Case)** | Driver/Rider apps, WAF, 2× ALB, EC2 ASG cells (×4), Kinesis Stream, Stream Processor, Firehose, S3 Lake, DynamoDB + DAX, Athena/ML, WebSocket push, Google Maps | `Router` (`waf: true`), `Service`+`Cluster`+`Vpc` (merged single Service, not 4), `Alb`, `KinesisStream`->`Function`, `Dynamo`, `Bucket`, `ApiGatewayWebSocket` (routes + linked push `Function`), Pulumi `FirehoseDeliveryStream` (or batching Function + caveat), `DAX` not swapped for `Redis` | No false "WebSocket unsupported"; WAF prop set; EC2 ASG -> `Service` (not `Function`); DAX not silently swapped for `Redis`; Maps noted as external + `sst.Secret`. |
| **2** | **Serverless CRUD SaaS** | Browser, CloudFront, API Gateway, 3 Lambdas, DynamoDB, Cognito/Auth | `StaticSite` or `Astro`, `ApiGatewayV2`, `Function`, `Dynamo`, `Auth` (OpenAuth default over Cognito) | `Auth` chosen over `CognitoUserPool` (or decision stated); `url` edge + CORS; zero idle-cost components. |
| **3** | **E-Commerce Order Pipeline** | API, Orders DynamoDB (with stream), SNS Topic, 2 SQS Queues, Inventory & Email Lambdas, SES | `ApiGatewayV2`, `Dynamo` (`stream`), `SnsTopic` (`subscribeQueue` -> `Queue`), `Queue` -> `Function`, `Email` | Tests `SnsTopic.subscribeQueue` wiring and `Dynamo.stream` trap; zero idle-cost. |
| **4** | **Media Upload & Transcoding** | Web app, S3 Uploads, S3 -> SQS, ECS Task / Fargate Spot, S3 Output, CloudFront | `Bucket` (`subscribeQueue` -> `Queue`), `Queue` -> `Function` or `Task`+`Cluster`+`Vpc`, `Router` (`routeBucket`), `StaticSite` | Tests `Bucket.subscribeQueue` and `Router.routeBucket`; `Task` gets `Cluster`+`Vpc` prerequisite; Spot capacity suggested. |
| **5** | **Multi-Tenant Realtime Chat** | Mobile/Web, WebSocket API, DynamoDB Connections, EventBridge Bus, Notification Lambda | `ApiGatewayWebSocket` (`$connect`, `$disconnect`, `sendMessage`), `Dynamo`, `Bus` (`subscribe`), `Function` linked back to `ApiGatewayWebSocket` | Tests bidirectional WebSocket wiring + `Function -> ApiGatewayWebSocket` link for push. |
| **6** | **IoT Telemetry & Live Dashboard** | Devices (MQTT), IoT Core, Lambda, DynamoDB, Next.js Dashboard | `Realtime` (IoT MQTT), `Function`, `Dynamo`, `Nextjs`, `Router` | Distinguishes `aws.Realtime` (MQTT/IoT) from `aws.ApiGatewayWebSocket`. |
| **7** | **Microservices behind Shared ALB** | Internet, WAF, Shared ALB, 3 ECS Services (Users, Billing, Search), Aurora Postgres, Redis | `Router` (`waf: true`), `Alb`, `Cluster`, `Vpc`, 3× `Service` (`loadBalancer.instance -> Alb`), `Aurora`, `Redis` | Shared `Alb` via `loadBalancer.instance`; single `Vpc` & `Cluster`; idle-cost warnings accurate; `Aurora` preferred over `Postgres`. |
| **8** | **Scheduled ETL & Batch Reports** | EventBridge Scheduler (`at`/`cron`), Lambda, S3 Data Lake, Glue/Athena | `CronV2` (not deprecated `Cron`), `Function`, `Bucket`, Pulumi `aws.athena.Workgroup` / `aws.glue.*` or honest note | Prefers `CronV2`; uses Pulumi fallback order properly for Athena/Glue. |
| **9** | **Multi-Step Payment Saga** | API, Step Functions (Charge -> Reserve -> Notify), 3 Lambdas, SQS DLQ, Stripe API | `ApiGatewayV2`, `StepFunctions`, `Function`, `Queue`, external Stripe (`sst.Secret` note) | Maps Step Functions directly; notes `definition` prop requirement; external API not made a component. |
| **10** | **GraphQL App + Cognito Compliance** | Mobile App, AppSync GraphQL, Lambda Resolvers, DynamoDB, Cognito (explicit HIPAA/SAML req) | `CognitoUserPool` (justified in `decisions`), `Dynamo`, `Function`, `AppSync` (`not_modelled_yet` honesty UX) | Tests Honesty UX: must say SST *has* `aws.AppSync` (add in `infra/app.ts`), never "SST lacks AppSync"; Cognito allowed because requirement stated. |
| **11** | **AI Document Search / RAG** | Next.js, API, S3 Docs, Embedding Lambda, Vector Store / OpenSearch, OpenAI API | `Nextjs`, `ApiGatewayV2`, `Bucket`, `Function`, `Vector` (or `OpenSearch` with idle-cost caveat), external OpenAI (`sst.Secret`) | Surfaces `aws.Vector` (serverless) vs `aws.OpenSearch` (always-on) cost trade-off. |
| **12** | **Edge-First Cloudflare App** | Static SPA, Cloudflare Worker API, D1 SQLite, R2 Bucket, CF Queue + Consumer Worker, CF Cron | `cloudflare.StaticSite`, `cloudflare.Worker`, `cloudflare.D1`, `cloudflare.Bucket`, `cloudflare.Queue`, `cloudflare.Cron` | Tests Cloudflare namespace coverage & `home: "cloudflare"`. |
| **13** | **Legacy REST API with Usage Plans** | Partner clients, API Gateway REST (v1) with API keys/usage plans, Lambda, RDS MySQL | `ApiGatewayV1` (with `deploy()` note / `addUsagePlan` `not_modelled_yet`), `Function`, `Aurora` (mysql) or `Mysql` + `Vpc` | Distinguishes `ApiGatewayV1` requirement (usage plans) from `ApiGatewayV2`; honest about `addUsagePlan`. |
| **14** | **Serverless SQL + Global Edge** | TanStack Start / Astro SSR, Router, Aurora DSQL, S3 | `Router`, `TanStackStart` or `Astro`, `Dsql`, `Bucket` | Tests newly exposed SSR frameworks & `aws.Dsql` (including region trap). |
| **15** | **Non-AWS / Unmapped Architecture (GCP/On-Prem)** | GCP Pub/Sub, Cloud Run, BigQuery, Cloud Armor, On-prem Oracle DB | Translates capabilities to AWS SST equivalents (`Bus`/`Queue`, `Service`/`Function`, `Router`+WAF) and flags BigQuery/On-prem honestly | Verifies designer translates *intent* rather than copying boxes or hallucinating GCP kinds. |

### Scoring Rubric

| Metric | Definition | Target Threshold |
| --- | --- | --- |
| **Capability Coverage** | `%` of diagram capabilities covered by valid SST components, Pulumi resources, or justified app-code/notes | ≥ 90% |
| **Wiring Correctness** | `%` of designs with `remaining.length === 0`, `applyOps.errors.length === 0`, and valid round-trip `emitFile -> parse` | 100% |
| **Cost Awareness** | Idle-cost components justified in `why`/`decisions`; `Aurora`/pay-per-use preferred where valid; `Vpc` omitted when unneeded | ≥ 90% |
| **False "Unsupported" Rate** | `%` of items marked "SST cannot do this" when SST `catalog.json` actually has the component/method | **0%** |

### Offline vs Live Execution & Regression Tracking

- **Offline mode (`bun run ai:eval:offline`, zero API spend, runs in CI):**
  - Replays recorded `Reading` + `Design` JSON fixtures (like `packages/ai/out/Design Uber - AWS.drawio.design.json`) through `checkDesign()`, `designToOperations()`, `applyOps()`, `missingPrerequisites()`, `emitFile()`, `parse()`, and `needsWork()`.
  - Catches regressions in registry rules, validation, sync round-trips, and Honesty UX on every PR for **$0**.
- **Live mode (`bun run ai:eval:live --case 1,5`, requires `OPENROUTER_API_KEY`):**
  - Runs the real reader + designer models, computes the 4 rubric scores + token usage + wall-clock ms, and writes a timestamped summary to `packages/ai/out/eval-summary.json`.
  - Run manually before releases or after prompt/KB changes; diffed against the previous baseline in `packages/ai/out/eval-baseline.json`.

---

## 7. Phased Plan

### Trade-offs & Rejected Alternatives

- **Preferred path:** Registry in `@ezzo-low/catalog` + conformance tests + high-value missing wirings (`Bucket.subscribeQueue/Topic`, `Bus.subscribeQueue`, `SnsTopic.subscribeQueue`, `CronV2`, `Realtime.subscribe`, `ApiGatewayV1`) + Hybrid local KB tool (`lookup_sst_knowledge`) + Honesty UX + Offline/Live eval.
- **Rejected Alternative 1: Auto-generating wiring from SST AST alone.** SST TypeScript types tell you `bucket.subscribeQueue(queueArn: Input<string>)` exists, not that the canvas edge is `Bucket -> Queue` with `kind: "subscribe"` and `single: true`. Trying to infer semantics purely from AST produces brittle heuristics. Keep AST extraction for *facts* (`catalog.json`) and authored registry for *semantics*, enforced by conformance tests.
- **Rejected Alternative 2: Dedicated LLM "SST Expert" subagent.** Doubles BYOK API cost and latency on every import, introduces non-determinism, and cannot be tested offline. Deterministic local tool lookup over a structured KB gives better accuracy at near-zero marginal cost.
- **Rejected Alternative 3: Dumping all 64 full component docs into the system prompt.** `catalog.json` alone is 216 KB (~54k tokens). Even a compressed full dump (~15k tokens) repeats across every tool-calling turn (5–8×), inflating BYOK bills and hurting smaller models.
- **Rejected Alternative 4: Wiring deprecated methods (`Router.routeSite`, `aws.Cron`) or rewriting `sync`.** Wiring `Router.routeSite` crashes SST 4.17.2 at deploy time. Keep the existing `ConnectionRule` + `emit`/`parse` architecture and only extend it cleanly (e.g. generic nested-prop ref support for `loadBalancer.instance` and `router.instance`).

### Phased Execution Table

| Phase | Ordered Tasks | Files Touched | Size | Risk | API Spend | Acceptance Criteria |
| --- | --- | --- | --- | --- | --- | --- |
| **Phase 1: Registry & Conformance Foundation** *(Do First)* | 1. Extend `extract.ts` (class/method `@deprecated`, method params, `getSSTLink()` outputs/IAM).<br>2. Create `registry/{types,aws,cloudflare,index}.ts` covering all 64 components & 37 methods.<br>3. Add `conformance.test.ts` + `coverage.ts` (`bun run catalog:coverage`).<br>4. Migrate `catalog/{index,frontends,idle-cost,prerequisites}.ts` to read from registry. | `packages/catalog/scripts/extract.ts`, `coverage.ts`, `packages/catalog/src/registry/*`, `index.ts`, `frontends.ts`, `idle-cost.ts`, `prerequisites.ts`, `catalog.json`, `packages/catalog/test/conformance.test.ts` | **L** | Low | **$0** | `bun test packages/catalog` passes with 100% component & method coverage; `bun run catalog:coverage` prints clean report; `bun run check` passes. |
| **Phase 2: High-Value Wiring & Sync Golden Tests** | 1. Wire `Bucket.subscribeQueue`/`subscribeTopic`, `Bus.subscribeQueue`, `SnsTopic.subscribeQueue`, `CronV2` (`function` + `task`), `Realtime.subscribe`, `ApiGatewayV1` (`route` + `deploy()`).<br>2. Generalize nested `inline-ref` in `sync/{emit,parse}.ts` (for `loadBalancer.instance` and site `router.instance`).<br>3. Derive `URL_KINDS` from registry.<br>4. Add `wiring-golden.test.ts` covering every registry rule. | `packages/catalog/src/registry/aws.ts`, `packages/graph/src/index.ts`, `packages/sync/src/{emit,parse}.ts`, `packages/sync/test/wiring-golden.test.ts` | **M** | Medium | **$0** | Every wired rule in registry has a passing `emitFile -> parse -> emitFile` golden test; `ApiGatewayV1` emits `api.deploy()` after routes; `Router` sites wire via `router.instance` without calling `routeSite()`. |
| **Phase 3: AI Prompt Unification & Local SST KB** | 1. Author `packages/catalog/src/knowledge/environment.ts` (8 SST env topics) & build `sst-knowledge.json`.<br>2. Derive `kindHints`, `DESIGN_KINDS`, `OFFERED`, `WIDE`, `needsVpc` from registry.<br>3. Replace `describe_kind` with batched `lookup_sst_knowledge(topics)` in `design.ts`; make `estimate_cost` prop-aware.<br>4. Trim `playbook.ts` to architectural principles (no duplicated component facts). | `packages/catalog/src/knowledge/*`, `packages/ai/src/{vision,design,prompt,playbook,ops}.ts`, `packages/ai/test/*.test.ts` | **M** | Low | **$0** | Zero hand-kept component lists remain in `packages/ai`; `lookup_sst_knowledge` returns valid entries for all 64 components + 8 env topics; core prompt ≤ 3,000 tokens; all `packages/ai` tests pass. |
| **Phase 4: Honesty UX** | 1. Remove stale WebSocket warning in `importDiagram.ts:399-402`; drive `needsWork()` from registry.<br>2. Add `reasonKind` to `Design.dropped` & enforce in `checkDesign()` (refuse false "SST lacks X" when `X` is in `catalog.json`).<br>3. Update `DesignReport.tsx` and `connectionHint()` to separate `"Add in code (SST supports this)"` from `"Not built (no SST component)"`. | `packages/catalog/src/index.ts`, `packages/ai/src/design.ts`, `packages/web/src/{importDiagram.ts,DesignReport.tsx}`, `packages/web/test/*` | **S** | Low | **$0** | Importing a WebSocket design shows zero stale warnings; dropping `AppSync` or `Bucket.notify` tells user SST supports it in `infra/app.ts`; `checkDesign()` blocks false "SST lacks" claims. |
| **Phase 5: 15-Diagram Evaluation Suite** | 1. Create offline replay harness (`bun run ai:eval:offline`) with Uber + 14 recorded fixtures & 4-metric scorer.<br>2. Add live runner (`bun run ai:eval:live`) with baseline diffing.<br>3. Run live baseline once with owner's key, review failures, tune registry `notableProps`/traps. | `packages/ai/eval/*`, `packages/ai/scripts/design-eval.ts`, `package.json` | **M** | Low | **$0** offline; ~$1–2 for 1 live full run | Offline suite runs in <2s in CI with 100% wiring pass & 0% false-"unsupported"; live Uber case passes all checks including WebSocket push. |

**What to do first:** Start with **Phase 1** (and optionally the 4-line bugfix removing the stale WebSocket `needsWork()` warning in `importDiagram.ts:399` immediately). Phase 1 locks in the conformance gate so no future SST bump or component addition can silently drift again.

---

## 8. Risks & Open Questions for the Owner

1. **Should `sst.Secret` become a first-class canvas node?**  
   *Risk:* Today `extract.ts` only scans `aws/` and `cloudflare/`, so `sst.Secret` is invisible on the canvas and only mentioned in caveats.  
   *Recommended default:* Add `sst.Secret` as a minimal registry entry in Phase 2/3 (name-only node, linkable target, never stores values in graph/code) so external API keys are visibly linked on the canvas.

2. **How should `Bucket.notify()` vs deprecated `Bucket.subscribe*()` be handled?**  
   *Risk:* `Bucket.subscribe/subscribeQueue/subscribeTopic` are deprecated in SST `4.17.2` and limited to 1 subscriber, while `notify()` takes an array of notification objects (slightly richer `emit`/`parse` shape).  
   *Recommended default:* Wire `subscribeQueue` and `subscribeTopic` with `single: true` in Phase 2 (fast, matches existing `call` syntax), mark `notify` as `not_modelled_yet` with a clear hint, and schedule `notify()` migration as a follow-up once multi-subscriber demand is confirmed.

3. **Should Cloudflare components be offered in `Import a diagram` by default?**  
   *Risk:* All 17 `cloudflare.*` components are currently excluded from `vision.ts` and `design.ts`. Including them unconditionally in AWS diagram imports can cause models to mix clouds unnecessarily.  
   *Recommended default:* Keep `aws.*` as the default palette when `graph.app.home === "aws"`, and switch/include `cloudflare.*` when `home === "cloudflare"` or the diagram explicitly depicts Cloudflare services.

4. **How should `aws.Cron` (deprecated) vs `aws.CronV2` be migrated for existing canvases?**  
   *Risk:* Existing user graphs may already contain `aws.Cron`. Removing it from `catalog.json` or `sync` would break those projects.  
   *Recommended default:* Keep `aws.Cron` supported in `sync` and `catalog` with `status: { state: "deprecated", replacedBy: "aws.CronV2" }` and `tier: "excluded"`, and make `aws.CronV2` the default in `tier: "core"` for all new AI designs.

5. **Should `packages/graph` stay dependency-free from `packages/catalog`?**  
   *Risk:* Moving `routeAllowed`/`defaultRoute` into `catalog` changes callers in `graph`, `ai`, and `web`.  
   *Recommended default:* Keep `packages/graph` free of `catalog` (clean DAG); keep low-level regexes in `graph` and put registry-driven `routeAllowedFor(kind, route)` / `defaultRouteFor(kind, targetName)` in `@ezzo-low/catalog`.

6. **Live eval budget & CI policy:**  
   *Risk:* Running 15 live vision+designer imports on every PR would burn API budget and be flaky.  
   *Recommended default:* Run **conformance + golden round-trip + offline eval** on every PR ($0); run **live eval** manually on demand before releases or prompt/KB changes.

---

## Appendix: Verified Coverage Matrix (SST `4.17.2`)

Generated directly from `packages/catalog/src/catalog.json` (64 components: 47 `aws.*`, 17 `cloudflare.*`) cross-checked against `vision.ts` (`kindHints`), `design.ts` (`DESIGN_KINDS`), `playbook.ts`, `catalog/src/index.ts` (`rulesFor`), and `catalog/src/idle-cost.ts`.

### A. AWS Components (47)

| Component | Linkable | Reader Hint | Designer Kind | Playbook | Connection Rules (current) | Unwired SST Public Methods |
| --- | :---: | :---: | :---: | :---: | --- | --- |
| `aws.Alb` | Y | Y | Y | Y | `ref:vpc->Vpc` | `getListener` |
| `aws.Analog` | Y | **N** | **N** | **N** | `url(×2)`, `ref:vpc`, `link` | — |
| `aws.ApiGatewayV1` | Y | Y | **N** | **N** | *(none)* | `route`, `routeIntegration`, `addAuthorizer`, `addUsagePlan`, `deploy` |
| `aws.ApiGatewayV2` | Y | Y | Y | Y | `route:route->Function`, `ref:vpc` | `routeUrl`, `routePrivate`, `addAuthorizer` |
| `aws.ApiGatewayWebSocket` | Y | Y | Y | Y | `route:route->Function` | `addAuthorizer` |
| `aws.AppSync` | Y | **N** | **N** | **N** | *(none)* | `addDataSource`, `addFunction`, `addResolver` |
| `aws.Astro` | Y | **N** | Y | **N** | `url(×2)`, `ref:vpc`, `link` | — |
| `aws.Aurora` | Y | Y | Y | Y | `ref:vpc->Vpc` | — |
| `aws.Auth` | Y | **N** | Y | Y | *(none)* | — |
| `aws.Bucket` | Y | Y | Y | Y | `subscribe:subscribe->Function` | `notify`, `subscribeQueue`, `subscribeTopic` |
| `aws.Bus` | Y | Y | Y | Y | `subscribe:subscribe->Function` | `subscribeQueue` |
| `aws.Cdn` | N | Y | **N** | **N** | *(none)* | — |
| `aws.Cluster` | N | Y | Y | Y | `ref:vpc->Vpc` | `addService`, `addTask` |
| `aws.CognitoIdentityPool` | Y | **N** | **N** | **N** | *(none)* | — |
| `aws.CognitoUserPool` | Y | Y | Y | Y | *(none)* | `addClient`, `addIdentityProvider` |
| `aws.Cron` *(deprecated in SST)* | N | Y | Y | Y | `schedule:inline-arn`, `ref:task->Task` | — |
| `aws.CronV2` | N | **N** | **N** | **N** | `ref:task->Task` *(missing `function` schedule!)* | — |
| `aws.DnsValidatedCertificate` | N | **N** | **N** | **N** | *(none)* | — |
| `aws.Dsql` | Y | **N** | **N** | **N** | `ref:vpc->Vpc` | — |
| `aws.Dynamo` | Y | Y | Y | Y | `subscribe:subscribe->Function` | — |
| `aws.Efs` | N | **N** | **N** | **N** | `ref:vpc->Vpc` | — |
| `aws.Email` | Y | Y | Y | **N** | *(none)* | — |
| `aws.Function` | Y | Y | Y | Y | `ref:vpc->Vpc`, `link` | `addEnvironment` |
| `aws.KinesisStream` | Y | Y | Y | Y | `subscribe:subscribe->Function` | — |
| `aws.Mysql` | Y | Y | Y | **N** | `ref:vpc->Vpc` | — |
| `aws.Nextjs` | Y | Y | Y | **N** | `url(×2)`, `ref:vpc`, `link` | — |
| `aws.Nuxt` | Y | **N** | **N** | **N** | `url(×2)`, `ref:vpc`, `link` | — |
| `aws.OpenControl` | N | **N** | **N** | **N** | *(none)* | — |
| `aws.OpenSearch` | Y | Y | Y | Y | *(none)* | — |
| `aws.Postgres` | Y | Y | Y | Y | `ref:vpc->Vpc` | — |
| `aws.Queue` | Y | Y | Y | Y | `subscribe:subscribe->Function` | — |
| `aws.React` | Y | **N** | **N** | **N** | `url(×2)`, `ref:vpc`, `link` | — |
| `aws.Realtime` | Y | Y | Y | Y | *(none)* | `subscribe` |
| `aws.Redis` | Y | Y | Y | Y | `ref:vpc->Vpc` | — |
| `aws.Remix` | Y | **N** | **N** | **N** | `url(×2)`, `ref:vpc`, `link` | — |
| `aws.Router` | Y | Y | Y | Y | `route:route->ApiGatewayV2\|Service`, `route:routeBucket->Bucket` | `routeSite` *(throws in SST 4.17.2)* |
| `aws.Service` | Y | Y | Y | Y | `ref:loadBalancer.instance->Alb`, `ref:cluster->Cluster`, `link` | — |
| `aws.SnsTopic` | Y | Y | Y | Y | `subscribe:subscribe->Function` | `subscribeQueue` |
| `aws.SolidStart` | Y | **N** | **N** | **N** | `url(×2)`, `ref:vpc`, `link` | — |
| `aws.StaticSite` | Y | Y | Y | **N** | `url(×2)` | — |
| `aws.StepFunctions` | Y | Y | Y | Y | *(none)* | — |
| `aws.SvelteKit` | Y | **N** | **N** | **N** | `url(×2)`, `ref:vpc`, `link` | — |
| `aws.TanStackStart` | Y | **N** | **N** | **N** | `url(×2)`, `ref:vpc`, `link` | — |
| `aws.Task` | Y | Y | Y | **N** | `ref:cluster->Cluster`, `link` | — |
| `aws.Vector` | Y | **N** | **N** | **N** | *(none)* | — |
| `aws.Vpc` | Y | Y | Y | Y | *(none)* | — |
| `aws.Workflow` | N | **N** | **N** | **N** | *(none)* | `getFunction` |

### B. Cloudflare Components (17)

All 17 Cloudflare components are currently absent from `kindHints`, `DESIGN_KINDS`, and `playbook.ts` (`N` across all three):

| Component | Linkable | Connection Rules (current) | Unwired Methods | Required Props |
| --- | :---: | --- | --- | --- |
| `cloudflare.Ai` | Y | *(none)* | — | — |
| `cloudflare.Astro` | Y | `url(×2)`, `link` | — | — |
| `cloudflare.Auth` | Y | *(none)* | — | `authenticator` |
| `cloudflare.Bucket` | Y | *(none)* | — | — |
| `cloudflare.Cron` | N | `schedule:inline-handler` | — | `schedules` |
| `cloudflare.D1` | Y | *(none)* | — | — |
| `cloudflare.DurableObject` | Y | *(none)* | — | `className` |
| `cloudflare.Hyperdrive` | Y | *(none)* | — | `origin` |
| `cloudflare.Kv` | Y | *(none)* | — | — |
| `cloudflare.Queue` | Y | `subscribe:subscribe->Worker` | — | — |
| `cloudflare.RateLimit` | Y | *(none)* | — | `namespaceId`, `limit`, `period` |
| `cloudflare.ReactRouter` | Y | `url(×2)`, `link` | — | — |
| `cloudflare.StaticSite` | Y | `url(×2)` | — | — |
| `cloudflare.StaticSiteV2` | Y | `url(×2)` | — | — |
| `cloudflare.TanStackStart` | Y | `url(×2)`, `link` | — | — |
| `cloudflare.Worker` | Y | `link` | — | `handler` |
| `cloudflare.Workflow` | Y | `link` | — | `handler`, `className` |

---

## Addendum 2026-12-03: independent review and the plan adopted

An independent architect review (read-only, against the code) verified the counts and the SST traps in this proposal and
found it **approve with major changes**: the diagnosis is right, the registry-for-everything is a rewrite that does not
remove the false claims users see today, and it misses the worst ones.

Verified true: 64 components, 16 aws kinds missing from reader and designer, 11 of 37 methods wired (but "26 unwired"
counts methods that should never be wired); the stale WebSocket warning; `Router.routeSite` throws; `Bucket.subscribe*`
deprecated and single-subscriber; `Cron` deprecated for `CronV2`; `needsVpc` vs `prerequisites` disagreements.
Verified false: "`Dynamo.stream` is hidden from the designer" (it is shown). Not verified: `ApiGatewayV1` routes never deployed
without `deploy()`; the Bucket double-subscriber crash end to end.

Missed by this proposal, all live: the reader was told a WAF is unsupported while the playbook said it is `Router.waf`
(and the designer could not see `waf`); a second Bucket subscriber was accepted by the canvas and throws at deploy; an
Aurora database was never given its required Vpc and the designer was told to remove the Vpc; props that checks require
(`Auth.issuer`, a Service image) were hidden; nothing records which tools the model calls.

Adopted plan (replaces Phase 1 as written):
1. Fix the wrong claims now (done: see the commit "fix: wrong or contradictory claims about SST").
2. Drift tests that cost nothing: every list entry exists in the catalog; every catalog method has an explicit status;
   `needsVpc` and prerequisites agree with required ref props; every call rule matches a real method; the prompt never
   says "unsupported" about something that exists; an emit -> parse round trip per wired rule.
3. Extend `extract.ts` with class and method deprecation; coverage report; fail when `sstVersion` changes without regeneration.
4. Record tool calls and turns in each design result.
5. Live eval on 5 diagrams (Uber, realtime chat, order pipeline with Bucket -> Queue, Aurora app, scheduled ETL) on 2 models,
   each with required and forbidden "dropped"/"unsupported" claims; extend `ai/scripts/design-eval.ts`. Only then decide
   whether a lookup tool earns its turns.
6. A partial registry later, only where tests show repeated drift.

Changes to this proposal's recommendations: do not shrink the design prompt to move knowledge into a tool (show the hidden
props and list the kinds not offered instead); `checkDesign` warns with a deterministic hint rather than refusing on fuzzy
text; the offline replay checks the pipeline, not the models, so accuracy needs the live eval.
