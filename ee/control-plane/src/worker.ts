import { importRoomPrivateKey } from "@ezzo-low/collab/auth";
import { type CollabEnv, ProjectRoom, default as roomWorker } from "@ezzo-low/collab/worker";
import { createControlPlaneApp, createDurableObjectBroadcaster } from "./app";
import { createControlPlaneAuth } from "./auth";
import { DrizzleControlPlaneStore, type DrizzlePgDb } from "./db/drizzleStore";

export { ProjectRoom };

export interface ControlPlaneWorkerEnv extends CollabEnv {
  /** Base64url-encoded PKCS8 Ed25519 private key for minting 5-minute Room JWTs. */
  ROOM_JWT_PRIVATE_KEY: string;
  /** Secret used by self-hosted `better-auth` to sign session cookies. */
  BETTER_AUTH_SECRET: string;
  /** Public base URL of the Control Plane Worker (e.g. `https://api.ezzo.dev`). */
  BETTER_AUTH_URL: string;
  /** Optional Stripe webhook signing secret (`whsec_...`). */
  STRIPE_WEBHOOK_SECRET?: string;
  /** Optional GitHub/Google OAuth credentials for `better-auth`. */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Optional Cloudflare Hyperdrive binding pointing at Neon PostgreSQL. */
  HYPERDRIVE?: { connectionString: string };
  /** Fallback PostgreSQL connection string for local `wrangler dev`. */
  DATABASE_URL?: string;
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

      // 1. Direct real-time WebSocket & stats routing to SQLite Durable Objects
      if (url.pathname.startsWith("/projects/")) {
        return roomWorker.fetch(request, env);
      }

      const db = connectDb(env);
      const auth = createControlPlaneAuth({
        db,
        secret: env.BETTER_AUTH_SECRET,
        baseURL: env.BETTER_AUTH_URL,
        ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
          ? { github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } }
          : {}),
        ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
          ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
          : {}),
      });

      // 2. Self-hosted MIT `better-auth` endpoints
      if (url.pathname.startsWith("/api/auth/")) {
        return auth.handler(request);
      }

      // 3. Control Plane Hono RPC & Stripe Webhooks
      if (!cachedPrivateKey) {
        cachedPrivateKey = await importRoomPrivateKey(env.ROOM_JWT_PRIVATE_KEY);
      }

      const store = new DrizzleControlPlaneStore(db);
      const rooms = createDurableObjectBroadcaster(env.PROJECT_ROOMS, env.INTERNAL_API_SECRET);
      const app = createControlPlaneApp({
        store,
        roomSigningKey: cachedPrivateKey,
        rooms,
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

      return app.fetch(request);
    },
  };
}
