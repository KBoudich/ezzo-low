import type { Graph } from "@ezzo-low/graph";

export type CloudflarePermissionType = "read" | "edit";

export interface CloudflarePermissionSpec {
  /** Official Cloudflare API token template key (`permissionGroupKeys[].key`). */
  key: string;
  type: CloudflarePermissionType;
  /** Human-readable permission group label matching Cloudflare's dashboard. */
  label: string;
  /** Plain-English explanation of why this stack needs this permission. */
  reason: string;
  /** Stack component names (or "SST state") that triggered this permission. */
  components: string[];
}

export interface CloudflareTokenPlan {
  tokenName: string;
  permissions: CloudflarePermissionSpec[];
  /**
   * Account-owned API token template URL (recommended: service principal, not tied to an individual user).
   * Reference: https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/
   */
  accountTokenUrl: string;
  /** User-owned API token template URL fallback (for non-Superadmin members). */
  userTokenUrl: string;
}

const MAX_TOKEN_NAME = 64;

function sanitizeTokenName(stackName: string): string {
  const clean = stackName
    .trim()
    .replace(/[^A-Za-z0-9 _.-]+/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, MAX_TOKEN_NAME - 10);
  return `ezzo-low ${clean || "deploy"}`.trim();
}

/**
 * Derives the exact, least-privilege Cloudflare API token permissions required by a stack graph
 * and builds official pre-filled Cloudflare dashboard template URLs (account-owned & user-owned).
 */
export function cloudflareTokenPlan(
  graph: Graph,
  options: { stackName?: string; accountId?: string } = {},
): CloudflareTokenPlan {
  const byKey = new Map<string, CloudflarePermissionSpec>();
  const add = (
    key: string,
    type: CloudflarePermissionType,
    label: string,
    reason: string,
    component: string,
  ) => {
    const existing = byKey.get(key);
    if (existing) {
      if (type === "edit") existing.type = "edit";
      if (!existing.components.includes(component)) existing.components.push(component);
      return;
    }
    byKey.set(key, { key, type, label, reason, components: [component] });
  };

  const cfNodes = graph.nodes.filter((n) => n.kind.startsWith("cloudflare."));
  const usesCfHome = graph.app.home === "cloudflare";

  if (usesCfHome) {
    add(
      "workers_r2",
      "edit",
      "Workers R2 Storage: Edit",
      "Stores encrypted SST deployment state in your Cloudflare R2 state bucket.",
      "SST state (home: cloudflare)",
    );
  }

  for (const n of cfNodes) {
    switch (n.kind) {
      case "cloudflare.Worker":
      case "cloudflare.StaticSite":
      case "cloudflare.DurableObject":
      case "cloudflare.Cron":
      case "cloudflare.Auth":
        add(
          "workers_scripts",
          "edit",
          "Workers Scripts: Edit",
          "Deploys and updates Cloudflare Workers, StaticSites, Cron triggers, and Durable Objects.",
          n.name,
        );
        add(
          "workers_observability",
          "read",
          "Workers Observability: Read",
          "Reads live Worker execution logs in Ezzo Low's Logs tab.",
          n.name,
        );
        break;
      case "cloudflare.Kv":
        add(
          "workers_kv_storage",
          "edit",
          "Workers KV Storage: Edit",
          "Creates and binds Cloudflare KV namespaces.",
          n.name,
        );
        break;
      case "cloudflare.Bucket":
        add(
          "workers_r2",
          "edit",
          "Workers R2 Storage: Edit",
          "Creates and manages Cloudflare R2 object storage buckets.",
          n.name,
        );
        break;
      case "cloudflare.D1":
        add(
          "d1",
          "edit",
          "D1: Edit",
          "Creates and manages Cloudflare D1 SQLite databases.",
          n.name,
        );
        break;
      case "cloudflare.Queue":
        add(
          "queues",
          "edit",
          "Queues: Edit",
          "Creates and manages Cloudflare Queues and consumer bindings.",
          n.name,
        );
        break;
      default:
        add(
          "workers_scripts",
          "edit",
          "Workers Scripts: Edit",
          "Deploys and manages Cloudflare Developer Platform resources.",
          n.name,
        );
        break;
    }

    if (n.props && typeof n.props.domain === "string" && n.props.domain.trim().length > 0) {
      add(
        "workers_routes",
        "edit",
        "Workers Routes: Edit",
        "Attaches custom domain routes to Workers and StaticSites.",
        n.name,
      );
      add(
        "dns",
        "edit",
        "DNS: Edit",
        "Creates DNS records for custom domains configured on Cloudflare components.",
        n.name,
      );
      add(
        "zone",
        "read",
        "Zone: Read",
        "Looks up your Cloudflare zone ID for custom domain routing.",
        n.name,
      );
    }
  }

  // Fallback when called on a stack with Cloudflare enabled but no Cloudflare nodes yet.
  if (byKey.size === 0) {
    add(
      "workers_scripts",
      "edit",
      "Workers Scripts: Edit",
      "Deploys Cloudflare Workers and Developer Platform resources.",
      "Cloudflare provider",
    );
  }

  add(
    "account_settings",
    "read",
    "Account Settings: Read",
    "Allows SST to verify your target Cloudflare Account ID during deploy.",
    "SST deploy",
  );

  const permissions = [...byKey.values()];
  const encodedPermissions = encodeURIComponent(
    JSON.stringify(permissions.map(({ key, type }) => ({ key, type }))),
  );
  const tokenName = sanitizeTokenName(options.stackName ?? graph.app.name);
  const encodedName = encodeURIComponent(tokenName);
  const rawAccountId = options.accountId?.trim() ?? "";
  const validAccountId = /^[a-f0-9]{32}$/i.test(rawAccountId) ? rawAccountId : undefined;

  const accountTokenUrl = validAccountId
    ? `https://dash.cloudflare.com/${validAccountId}/api-tokens?permissionGroupKeys=${encodedPermissions}&name=${encodedName}`
    : `https://dash.cloudflare.com/?to=${encodeURIComponent(`/:account/api-tokens?permissionGroupKeys=${encodedPermissions}&name=${encodedName}`)}`;
  const userTokenUrl = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodedPermissions}&accountId=${validAccountId ?? "*"}&zoneId=all&name=${encodedName}`;

  return {
    tokenName,
    permissions,
    accountTokenUrl,
    userTokenUrl,
  };
}
