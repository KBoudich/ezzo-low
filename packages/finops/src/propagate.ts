import type { Graph, Node, NodeUsageOverride, UsageProfile } from "@ezzo-low/graph";

export type NodeTraffic = {
  /** Monthly requests/invocations reaching this node. */
  requests: number;
  /** Average execution duration in ms. */
  durationMs: number;
  /** Storage in GB allocated/used by this node. */
  storageGb: number;
  /** Outbound internet egress in GB. */
  egressGb: number;
  /** Fraction of datastore ops that are writes (0..1). */
  writeRatio: number;
  /** Optional average capacity override (tasks / ACUs). */
  avgCapacity?: number;
  /** Human-readable notes explaining how traffic was derived. */
  notes: string[];
};

const ENTRY_KINDS = new Set([
  "aws.Router",
  "aws.ApiGatewayV2",
  "aws.ApiGatewayV1",
  "aws.ApiGatewayWebSocket",
  "aws.Alb",
  "aws.Nextjs",
  "aws.Astro",
  "aws.StaticSite",
  "cloudflare.Worker",
  "cloudflare.Astro",
  "cloudflare.StaticSiteV2",
]);

const COMPUTE_KINDS = new Set([
  "aws.Function",
  "aws.Service",
  "aws.Nextjs",
  "aws.Astro",
  "aws.Auth",
  "cloudflare.Worker",
  "cloudflare.Astro",
  "cloudflare.DurableObject",
]);

const STORAGE_KINDS = new Set([
  "aws.Bucket",
  "aws.Dynamo",
  "aws.Postgres",
  "aws.Mysql",
  "aws.Aurora",
  "aws.OpenSearch",
  "cloudflare.Bucket",
  "cloudflare.D1",
  "cloudflare.Kv",
]);

const MINUTES_PER_MONTH = 43_800; // 730 hours * 60

/**
 * Parses an SST/EventBridge `rate(...)` or 5/6-field `cron(...)` expression into approximate monthly runs.
 * Returns `undefined` when unparseable so callers can fall back gracefully.
 */
export function parseScheduleMonthlyRuns(raw: unknown): number | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  const rate = /^rate\(\s*(\d+)\s+(minute|minutes|hour|hours|day|days)\s*\)$/i.exec(s);
  if (rate) {
    const n = Math.max(1, Number(rate[1]));
    const unit = rate[2]!.toLowerCase();
    if (unit.startsWith("minute")) return Math.round(MINUTES_PER_MONTH / n);
    if (unit.startsWith("hour")) return Math.round(730 / n);
    if (unit.startsWith("day")) return Math.round(30.4 / n);
  }
  const inner = /^cron\((.+)\)$/i.exec(s)?.[1]?.trim() ?? s;
  const parts = inner.split(/\s+/);
  if (parts.length !== 5 && parts.length !== 6) return undefined;
  const [min, hour, dom] = parts;
  const stepOf = (field: string) => {
    const m = /^\*\/(\d+)$/.exec(field);
    return m ? Math.max(1, Number(m[1])) : undefined;
  };
  if (min === "*" && hour === "*") return MINUTES_PER_MONTH;
  const minStep = stepOf(min!);
  if (minStep && hour === "*") return Math.round(MINUTES_PER_MONTH / minStep);
  if (hour === "*") return 730;
  const hourStep = stepOf(hour!);
  if (hourStep) return Math.round(730 / hourStep);
  if (dom === "*" || dom === "?") return 30;
  return 1;
}

function cronRunsFor(node: Node): number {
  if (node.kind === "aws.CronV2" || node.kind === "aws.Cron") {
    return parseScheduleMonthlyRuns(node.props.schedule) ?? 30;
  }
  if (node.kind === "cloudflare.Cron") {
    const schedules = Array.isArray(node.props.schedules) ? node.props.schedules : [];
    if (schedules.length === 0) return 30;
    return schedules.reduce((sum, s) => sum + (parseScheduleMonthlyRuns(s) ?? 30), 0);
  }
  return 0;
}

/**
 * Propagates a high-level `UsageProfile` across the graph's topology (`graph.edges`),
 * honoring per-node overrides and exact cron schedules.
 */
export function propagateTraffic(
  graph: Pick<Graph, "nodes" | "edges">,
  profile: UsageProfile,
  overrides: Readonly<Record<string, NodeUsageOverride>> = {},
): Map<string, NodeTraffic> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, typeof graph.edges>();
  const incoming = new Map<string, typeof graph.edges>();
  for (const e of graph.edges) {
    outgoing.set(e.from, [...(outgoing.get(e.from) ?? []), e]);
    incoming.set(e.to, [...(incoming.get(e.to) ?? []), e]);
  }

  const out = new Map<string, NodeTraffic>();
  const storageNodes = graph.nodes.filter((n) => STORAGE_KINDS.has(n.kind));
  const perStorageGb = storageNodes.length > 0 ? profile.storageGb / storageNodes.length : 0;

  for (const n of graph.nodes) {
    const ov = overrides[n.id];
    out.set(n.id, {
      requests: ov?.monthlyRequests ?? 0,
      durationMs: ov?.avgDurationMs ?? profile.avgDurationMs,
      storageGb: ov?.storageGb ?? (STORAGE_KINDS.has(n.kind) ? perStorageGb : 0),
      egressGb: ov?.egressGb ?? 0,
      writeRatio: ov?.writeRatio ?? 0.25,
      ...(ov?.avgCapacity !== undefined ? { avgCapacity: ov.avgCapacity } : {}),
      notes: [],
    });
  }

  // 1. Identify root ingress nodes (entry kinds that are not fronted by another entry kind via route/url).
  const entryNodes = graph.nodes.filter((n) => {
    if (!ENTRY_KINDS.has(n.kind)) return false;
    const parents = (incoming.get(n.id) ?? []).filter(
      (e) =>
        (e.kind === "route" || e.kind === "url") && ENTRY_KINDS.has(byId.get(e.from)?.kind ?? ""),
    );
    return parents.length === 0;
  });

  // Fallback: if no explicit entry node exists, distribute across top-level compute nodes.
  const roots =
    entryNodes.length > 0
      ? entryNodes
      : graph.nodes.filter(
          (n) => COMPUTE_KINDS.has(n.kind) && (incoming.get(n.id)?.length ?? 0) === 0,
        );

  if (roots.length > 0 && profile.monthlyRequests > 0) {
    const share = profile.monthlyRequests / roots.length;
    const egressShare = profile.egressGb / roots.length;
    for (const r of roots) {
      const t = out.get(r.id)!;
      if (overrides[r.id]?.monthlyRequests === undefined) {
        t.requests += share;
        t.notes.push(`Entry point: ${Math.round(share).toLocaleString()} req/mo`);
      }
      if (overrides[r.id]?.egressGb === undefined) {
        t.egressGb += egressShare;
      }
    }
  }

  // 2. Propagate down route / url / subscribe edges (bounded passes for DAGs & cycles).
  const propagated = new Set<string>();
  for (let pass = 0; pass < 4; pass++) {
    for (const n of graph.nodes) {
      const t = out.get(n.id)!;
      if (t.requests <= 0) continue;
      const edges = outgoing.get(n.id) ?? [];
      const routeTargets = edges.filter((e) => e.kind === "route" || e.kind === "url");
      if (routeTargets.length > 0) {
        const split = t.requests / routeTargets.length;
        for (const e of routeTargets) {
          const key = `${e.id}:route`;
          if (propagated.has(key)) continue;
          propagated.add(key);
          const target = out.get(e.to);
          if (target && overrides[e.to]?.monthlyRequests === undefined) {
            target.requests += split;
            target.notes.push(`From ${n.name}: ${Math.round(split).toLocaleString()} req/mo`);
          }
          // If a Router fronts a Bucket, attribute egress to Router (CDN) rather than double-counting S3.
        }
      }
      const subTargets = edges.filter((e) => e.kind === "subscribe");
      if (subTargets.length > 0) {
        for (const e of subTargets) {
          const key = `${e.id}:sub`;
          if (propagated.has(key)) continue;
          propagated.add(key);
          const target = out.get(e.to);
          if (target && overrides[e.to]?.monthlyRequests === undefined) {
            // Consumers process events emitted by upstream queue/topic/stream/bucket.
            target.requests += t.requests;
            target.notes.push(
              `Subscribed to ${n.name}: ${Math.round(t.requests).toLocaleString()} events/mo`,
            );
          }
        }
      }
    }
  }

  // 3. Cron schedules add exact deterministic invocations to their scheduled compute targets.
  for (const n of graph.nodes) {
    if (n.kind !== "aws.CronV2" && n.kind !== "aws.Cron" && n.kind !== "cloudflare.Cron") continue;
    const runs = cronRunsFor(n);
    const t = out.get(n.id)!;
    if (overrides[n.id]?.monthlyRequests === undefined) {
      t.requests = runs;
      t.notes.push(`Schedule: ${runs.toLocaleString()} runs/mo`);
    }
    for (const e of outgoing.get(n.id) ?? []) {
      if (e.kind !== "schedule") continue;
      const target = out.get(e.to);
      if (target && overrides[e.to]?.monthlyRequests === undefined) {
        target.requests += runs;
        target.notes.push(`Scheduled by ${n.name}: ${runs.toLocaleString()} runs/mo`);
      }
    }
  }

  // 4. Link edges from compute -> datastores / queues / topics / buckets propagate downstream ops.
  for (const n of graph.nodes) {
    if (!COMPUTE_KINDS.has(n.kind)) continue;
    const src = out.get(n.id)!;
    if (src.requests <= 0) continue;
    for (const e of outgoing.get(n.id) ?? []) {
      if (e.kind !== "link") continue;
      const targetNode = byId.get(e.to);
      const target = out.get(e.to);
      if (!targetNode || !target || overrides[e.to]?.monthlyRequests !== undefined) continue;
      // Default fan-out: queues/topics receive ~25% of compute requests; datastores receive ~2 ops/req.
      const isEvent =
        targetNode.kind === "aws.Queue" ||
        targetNode.kind === "aws.SnsTopic" ||
        targetNode.kind === "aws.Bus" ||
        targetNode.kind === "aws.KinesisStream" ||
        targetNode.kind === "cloudflare.Queue";
      const mult = isEvent ? 0.25 : 2;
      const added = src.requests * mult;
      target.requests += added;
      target.notes.push(`Linked from ${n.name} (${mult}x)`);
      // If a queue/topic now has volume, propagate one hop to its subscribers.
      if (isEvent) {
        for (const sub of outgoing.get(targetNode.id) ?? []) {
          if (sub.kind !== "subscribe") continue;
          const subT = out.get(sub.to);
          if (subT && overrides[sub.to]?.monthlyRequests === undefined) {
            subT.requests += added;
            subT.notes.push(
              `Consumes ${targetNode.name}: ${Math.round(added).toLocaleString()} msgs/mo`,
            );
          }
        }
      }
    }
  }

  // 5. Egress fallback for buckets if no Router/CDN fronts them.
  const hasRouter = graph.nodes.some((n) => n.kind === "aws.Router");
  if (!hasRouter && profile.egressGb > 0) {
    const buckets = graph.nodes.filter(
      (n) => n.kind === "aws.Bucket" || n.kind === "cloudflare.Bucket",
    );
    if (buckets.length > 0) {
      const share = profile.egressGb / buckets.length;
      for (const b of buckets) {
        const t = out.get(b.id)!;
        if (overrides[b.id]?.egressGb === undefined && t.egressGb === 0) {
          t.egressGb = share;
          t.notes.push(`Direct egress share: ${share.toFixed(1)} GB/mo`);
        }
      }
    }
  }

  return out;
}
