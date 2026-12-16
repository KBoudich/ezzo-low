import { importRoomPrivateKey } from "@ezzo-low/collab/auth";
import { type CollabEnv, ProjectRoom, default as roomWorker } from "@ezzo-low/collab/worker";
import { createControlPlaneApp, createDurableObjectBroadcaster } from "./app";
import { createControlPlaneAuth } from "./auth";
import { createStripeBillingClient } from "./billing";
import { DrizzleControlPlaneStore, type DrizzlePgDb } from "./db/drizzleStore";
import { createGitHubAppMirror } from "./githubMirror";

export { ProjectRoom };

export interface ControlPlaneWorkerEnv extends CollabEnv {
  /** Base64url-encoded PKCS8 Ed25519 private key for minting 5-minute Room JWTs. */
  ROOM_JWT_PRIVATE_KEY: string;
  /** Secret used by self-hosted `better-auth` to sign session cookies. */
  BETTER_AUTH_SECRET: string;
  /** Public base URL of the Control Plane Worker (e.g. `https://api.ezzo.dev`). */
  BETTER_AUTH_URL: string;
  /** Comma-separated list of allowed frontend origins (e.g. `https://app.ezzo.dev`). */
  ALLOWED_ORIGINS?: string;
  /** Optional Stripe secret key (`sk_live_...` / `sk_test_...`) & price IDs for Checkout/Portal. */
  STRIPE_SECRET_KEY?: string;
  STRIPE_TEAM_PRICE_ID?: string;
  STRIPE_ENTERPRISE_PRICE_ID?: string;
  /** Optional Stripe webhook signing secret (`whsec_...`). */
  STRIPE_WEBHOOK_SECRET?: string;
  /** Optional GitHub App credentials for 1:1 PR mirroring & `Ezzo Governance` Check Runs. */
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  /** Optional GitHub/Google OAuth credentials for `better-auth`. */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Optional Cloudflare Hyperdrive binding pointing at Neon PostgreSQL. */
  HYPERDRIVE?: { connectionString: string };
  /** Fallback PostgreSQL connection string for local `wrangler dev`. */
  DATABASE_URL?: string;
  /** Signed Ed25519 Enterprise / SaaS license JWT (`ee/LICENSE.md`). Required on HTTPS deployments. */
  EZZO_ENTERPRISE_LICENSE?: string;
  /** Base64url SPKI Ed25519 public key used to verify `EZZO_ENTERPRISE_LICENSE`. */
  EZZO_LICENSE_PUBLIC_KEY?: string;
  /** Set to `"false"` only to explicitly disable license enforcement in non-prod sandboxes. */
  ENFORCE_ENTERPRISE_LICENSE?: string;
}

function applyCors(request: Request, response: Response, allowedOriginsRaw?: string): Response {
  const origin = request.headers.get("origin");
  if (!origin) return response;
  const allowed = (allowedOriginsRaw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowed.length > 0 && !allowed.includes(origin)) return response;

  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-credentials", "true");
  headers.set("access-control-allow-methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
  headers.set("access-control-allow-headers", "content-type,authorization");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Builds the unified Cloudflare Worker fetch handler that serves:
 * - `/projects/:id/*` -> `ProjectRoom` SQLite Durable Objects (Yjs CRDT + Awareness + 0x02 broadcast)
 * - `/api/auth/*`     -> Self-hosted MIT `better-auth` (sessions, OAuth, Organizations, RBAC)
 * - `/rpc/*` & `/webhooks/stripe` -> Hono RPC Control Plane (`DrizzleControlPlaneStore`)
 */
export function createControlPlaneWorker(connectDb: (env: ControlPlaneWorkerEnv) => DrizzlePgDb) {
  let cachedPrivateKey: CryptoKey | null = null;

  return {
    async fetch(request: Request, env: ControlPlaneWorkerEnv): Promise<Response> {
      const url = new URL(request.url);

      if (request.method === "OPTIONS") {
        return applyCors(request, new Response(null, { status: 204 }), env.ALLOWED_ORIGINS);
      }

      // 1. Direct real-time WebSocket & stats routing to SQLite Durable Objects
      if (url.pathname.startsWith("/projects/")) {
        return roomWorker.fetch(request, env);
      }

      const db = connectDb(env);
      const trustedOrigins = (env.ALLOWED_ORIGINS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const auth = createControlPlaneAuth({
        db,
        secret: env.BETTER_AUTH_SECRET,
        baseURL: env.BETTER_AUTH_URL,
        ...(trustedOrigins.length > 0 ? { trustedOrigins } : {}),
        ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
          ? { github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } }
          : {}),
        ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
          ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
          : {}),
      });

      // 2. Self-hosted MIT `better-auth` endpoints
      if (url.pathname.startsWith("/api/auth/")) {
        const authRes = await auth.handler(request);
        return applyCors(request, authRes, env.ALLOWED_ORIGINS);
      }

      // 3. Control Plane Hono RPC & Stripe Webhooks
      if (!cachedPrivateKey) {
        cachedPrivateKey = await importRoomPrivateKey(env.ROOM_JWT_PRIVATE_KEY);
      }

      const store = new DrizzleControlPlaneStore(db);
      const rooms = createDurableObjectBroadcaster(env.PROJECT_ROOMS, env.INTERNAL_API_SECRET);
      const billing = env.STRIPE_SECRET_KEY
        ? createStripeBillingClient({
            secretKey: env.STRIPE_SECRET_KEY,
            priceIds: {
              ...(env.STRIPE_TEAM_PRICE_ID ? { team: env.STRIPE_TEAM_PRICE_ID } : {}),
              ...(env.STRIPE_ENTERPRISE_PRICE_ID
                ? { enterprise: env.STRIPE_ENTERPRISE_PRICE_ID }
                : {}),
            },
          })
        : undefined;

      const githubMirror =
        env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY
          ? createGitHubAppMirror({
              appAuth: {
                appId: env.GITHUB_APP_ID,
                privateKeyPem: env.GITHUB_APP_PRIVATE_KEY,
              },
              getInstallationId: async () => {
                throw new Error(
                  "Connect an organization GitHub App installation ID before mirroring PRs",
                );
              },
            })
          : undefined;

      const enforceLicense =
        env.BETTER_AUTH_URL.startsWith("https://") && env.ENFORCE_ENTERPRISE_LICENSE !== "false";

      const app = createControlPlaneApp({
        store,
        roomSigningKey: cachedPrivateKey,
        rooms,
        license: {
          enforce: enforceLicense,
          ...(env.EZZO_ENTERPRISE_LICENSE ? { token: env.EZZO_ENTERPRISE_LICENSE } : {}),
          ...(env.EZZO_LICENSE_PUBLIC_KEY ? { publicKeyB64: env.EZZO_LICENSE_PUBLIC_KEY } : {}),
        },
        ...(billing ? { billing } : {}),
        ...(githubMirror ? { githubMirror } : {}),
        ...(env.STRIPE_WEBHOOK_SECRET ? { stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET } : {}),
        resolveActor: async (req) => {
          const session = await auth.api.getSession({ headers: req.headers });
          if (!session?.user) return null;
          return {
            userId: session.user.id,
            name: session.user.name || session.user.email || "User",
          };
        },
      });

      const res = await app.fetch(request);
      return applyCors(request, res, env.ALLOWED_ORIGINS);
    },
  };
}
