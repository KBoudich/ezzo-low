import { handleAiByokRequest } from "@ezzo-low/ai/byok";
import { importRoomPrivateKey } from "@ezzo-low/collab/auth";
import { type CollabEnv, ProjectRoom, default as roomWorker } from "@ezzo-low/collab/worker";
import { and, eq } from "drizzle-orm";
import { createControlPlaneApp, createDurableObjectBroadcaster } from "./app";
import { createControlPlaneAuth } from "./auth";
import { createStripeBillingClient } from "./billing";
import { baAccount } from "./db/authSchema";
import { DrizzleControlPlaneStore, type DrizzlePgDb } from "./db/drizzleStore";
import { createGitHubAppMirror } from "./githubMirror";
import {
  createUserGitClient,
  type GitProviderKind,
  type GitTokenResolver,
  parseOAuthScopes,
} from "./gitProvider";
import { PreviewSandbox, type PreviewSandboxMeta } from "./previewContainer";
import { createContainerSandboxOrchestrator } from "./sandbox";

export { PreviewSandbox, ProjectRoom };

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
  /** GitHub & GitLab OAuth credentials for `better-auth` (OAuth-only authentication). */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITLAB_CLIENT_ID?: string;
  GITLAB_CLIENT_SECRET?: string;
  /** Optional self-hosted GitLab issuer URL (defaults to https://gitlab.com). */
  GITLAB_ISSUER?: string;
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
  /** Optional comma-separated signup email/domain allowlist (e.g. `you@gmail.com,*@ezzo.app`). */
  SIGNUP_ALLOWLIST?: string;
  /** Optional shared invite code required via `x-ezzo-invite-code` header on email signup. */
  SIGNUP_INVITE_CODE?: string;
  /** Set to `"true"` to disable public email/password sign-ups entirely. */
  SIGNUP_DISABLED?: string;
  /** Optional Cloudflare Containers Durable Object binding for ephemeral SSR preview sandboxes. */
  PREVIEW_SANDBOX?: DurableObjectNamespace;
  /** Optional dedicated secret for AES-256-GCM encryption of user AI key HttpOnly cookies (defaults to BETTER_AUTH_SECRET). */
  AI_KEY_ENCRYPTION_SECRET?: string;
  /** Optional Cloudflare Turnstile widget sitekey (public) & secret (private) for bot protection. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  /** Optional first-operator email to auto-bootstrap `platform_admins` when the table is empty. */
  PLATFORM_ADMIN_SEED_EMAIL?: string;
  /** Optional public Amazon S3 base URL hosting static parameterized CFN OIDC templates. */
  CFN_TEMPLATE_S3_BASE_URL?: string;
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
  headers.set(
    "access-control-allow-headers",
    "content-type,authorization,cf-turnstile-response,x-ezzo-invite-code,x-title,x-ezzo-low,x-api-key,anthropic-version,anthropic-beta,anthropic-dangerous-direct-browser-access",
  );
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
        ...(env.SIGNUP_ALLOWLIST ? { signupAllowlist: env.SIGNUP_ALLOWLIST } : {}),
        ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
          ? { github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } }
          : {}),
        ...(env.GITLAB_CLIENT_ID && env.GITLAB_CLIENT_SECRET
          ? {
              gitlab: {
                clientId: env.GITLAB_CLIENT_ID,
                clientSecret: env.GITLAB_CLIENT_SECRET,
                ...(env.GITLAB_ISSUER ? { issuer: env.GITLAB_ISSUER } : {}),
              },
            }
          : {}),
      });

      // 2. Public auth UI capability config (non-sensitive)
      if (url.pathname === "/api/auth/config" && request.method === "GET") {
        const res = Response.json({
          turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
          inviteRequired: Boolean(env.SIGNUP_INVITE_CODE?.trim()),
          passwordAuthEnabled: false,
          providers: {
            github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
            gitlab: Boolean(env.GITLAB_CLIENT_ID && env.GITLAB_CLIENT_SECRET),
          },
        });
        return applyCors(request, res, env.ALLOWED_ORIGINS);
      }

      // 2b. Self-hosted MIT `better-auth` endpoints (OAuth-only: GitHub & GitLab)
      if (url.pathname.startsWith("/api/auth/")) {
        if (
          request.method === "POST" &&
          (url.pathname === "/api/auth/sign-up/email" || url.pathname === "/api/auth/sign-in/email")
        ) {
          return applyCors(
            request,
            Response.json(
              {
                message: "Password authentication is disabled. Sign in with GitHub or GitLab.",
                error: "Password authentication is disabled. Sign in with GitHub or GitLab.",
              },
              { status: 403 },
            ),
            env.ALLOWED_ORIGINS,
          );
        }

        const authRes = await auth.handler(request);
        return applyCors(request, authRes, env.ALLOWED_ORIGINS);
      }

      // 2c. BYOK AI Key Management (AES-256-GCM HttpOnly cookie), OpenRouter OAuth PKCE & Streaming Proxy
      if (url.pathname.startsWith("/rpc/ai/")) {
        const isCallback = url.pathname === "/rpc/ai/oauth/openrouter/callback";
        if (!isCallback) {
          const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
          if (!session?.user) {
            return applyCors(
              request,
              Response.json({ error: "Unauthorized" }, { status: 401 }),
              env.ALLOWED_ORIGINS,
            );
          }
        }
        const isHttps = env.BETTER_AUTH_URL.startsWith("https://");
        const aiRes = await handleAiByokRequest(request, {
          prefix: "/rpc/ai",
          secret: env.AI_KEY_ENCRYPTION_SECRET || env.BETTER_AUTH_SECRET,
          allowLocalhost: false,
          secureCookie: isHttps,
          sameSite: isHttps ? "None" : "Lax",
          allowedReturnOrigins: trustedOrigins,
          defaultReturnUrl: trustedOrigins[0] ?? env.BETTER_AUTH_URL,
          publicBaseUrl: env.BETTER_AUTH_URL,
        });
        if (aiRes) return applyCors(request, aiRes, env.ALLOWED_ORIGINS);
      }

      // 2d. Auth-gated SSR Preview Sandbox Proxy (/rpc/sandboxes/:sessionId/preview/*
      //     + root-relative dev-server assets like /@vite/*, /src/*, /node_modules/*, /_next/*).
      // Blocks public/unauthenticated access so ephemeral preview containers cannot be abused as free hosting.
      const isControlPlaneRoute =
        url.pathname === "/health" ||
        url.pathname.startsWith("/api/") ||
        url.pathname.startsWith("/rpc/") ||
        url.pathname.startsWith("/rooms/") ||
        url.pathname.startsWith("/webhooks/");

      const previewMatch = /^\/rpc\/sandboxes\/([^/]+)\/preview(\/.*)?$/.exec(url.pathname);
      let previewSessionId: string | null = previewMatch
        ? decodeURIComponent(previewMatch[1]!)
        : null;
      const previewInnerPath: string = previewMatch ? previewMatch[2] || "/" : url.pathname;

      if (!previewSessionId && !isControlPlaneRoute && env.PREVIEW_SANDBOX) {
        // Resolve sessionId from short-lived HttpOnly cookie or Referer for root-relative SSR/Vite assets.
        const cookieHeader = request.headers.get("Cookie") ?? "";
        const cookieMatch = /(?:^|;\s*)ezzo_preview_sbx=([^;]+)/.exec(cookieHeader);
        if (cookieMatch?.[1]) {
          previewSessionId = decodeURIComponent(cookieMatch[1]);
        } else {
          const referer = request.headers.get("Referer") ?? "";
          const refMatch = /\/rpc\/sandboxes\/([^/]+)\/preview\//.exec(referer);
          if (refMatch?.[1]) {
            previewSessionId = decodeURIComponent(refMatch[1]);
          }
        }
      }

      if (previewSessionId) {
        if (!env.PREVIEW_SANDBOX) {
          return applyCors(
            request,
            Response.json(
              { error: "Remote preview sandboxes are not configured" },
              { status: 503 },
            ),
            env.ALLOWED_ORIGINS,
          );
        }
        const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
        if (!session?.user) {
          return new Response("Sign in to Ezzo Cloud to view this preview.", { status: 401 });
        }
        const stub = env.PREVIEW_SANDBOX.get(env.PREVIEW_SANDBOX.idFromName(previewSessionId));
        const metaRes = await stub.fetch("https://sandbox.internal/_do/meta");
        if (!metaRes.ok) {
          return new Response(
            "Preview session expired or stopped. Click Start in the Workbench to launch a fresh preview.",
            { status: metaRes.status === 410 ? 410 : 404 },
          );
        }
        const { meta } = (await metaRes.json()) as { meta: PreviewSandboxMeta };
        const previewStore = new DrizzleControlPlaneStore(db);
        const membership = await previewStore.getMembership(meta.orgId, session.user.id);
        if (!membership) {
          return new Response("Forbidden: you are not a member of this workspace.", {
            status: 403,
          });
        }
        const forwardUrl = new URL(previewInnerPath + url.search, "https://sandbox.internal");
        const proxied = await stub.fetch(new Request(forwardUrl.toString(), request));
        if (!previewMatch) return proxied;

        // Bind short-lived HttpOnly cookie so root-relative assets (/@vite/client, /src/*, /node_modules/*, /_next/*)
        // requested by the preview iframe route back to this authenticated sandbox session.
        const isHttps = env.BETTER_AUTH_URL.startsWith("https://");
        const headers = new Headers(proxied.headers);
        headers.append(
          "Set-Cookie",
          `ezzo_preview_sbx=${encodeURIComponent(previewSessionId)}; Path=/; HttpOnly; Max-Age=1200; SameSite=${isHttps ? "None; Secure" : "Lax"}`,
        );
        return new Response(proxied.body, {
          status: proxied.status,
          statusText: proxied.statusText,
          headers,
        });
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

      const gitTokens: GitTokenResolver = {
        async getLinkedProviders(userId) {
          const rows = await db
            .select({ providerId: baAccount.providerId, accessToken: baAccount.accessToken })
            .from(baAccount)
            .where(eq(baAccount.userId, userId));
          const out: GitProviderKind[] = [];
          for (const r of rows) {
            if ((r.providerId === "github" || r.providerId === "gitlab") && r.accessToken) {
              out.push(r.providerId);
            }
          }
          return out;
        },
        async getAccessToken(userId, provider) {
          const rows = await db
            .select({
              id: baAccount.id,
              accessToken: baAccount.accessToken,
            })
            .from(baAccount)
            .where(and(eq(baAccount.userId, userId), eq(baAccount.providerId, provider)))
            .limit(1);
          const row = rows[0];
          if (!row) return null;
          try {
            // Better Auth's `/get-access-token` matches `selection.accountId` against `account.id`
            // (the Better Auth row primary key), NOT the upstream provider's `accountId`.
            const res = await auth.api.getAccessToken({
              body: { accountId: row.id, userId },
            });
            if (res?.accessToken) return res.accessToken;
          } catch {
            // Fall back to stored access token if Better Auth refresh is unavailable
          }
          return row.accessToken ?? null;
        },
        async getAccountScopes(userId, provider) {
          const rows = await db
            .select({ scope: baAccount.scope })
            .from(baAccount)
            .where(and(eq(baAccount.userId, userId), eq(baAccount.providerId, provider)))
            .limit(1);
          return parseOAuthScopes(rows[0]?.scope);
        },
      };

      const userGitClient = createUserGitClient({
        ...(env.GITLAB_ISSUER ? { gitlabBaseUrl: env.GITLAB_ISSUER } : {}),
      });

      const enforceLicense =
        env.BETTER_AUTH_URL.startsWith("https://") && env.ENFORCE_ENTERPRISE_LICENSE !== "false";

      const snapshotsR2 = env.SNAPSHOTS as
        | {
            get(key: string): Promise<{ json(): Promise<unknown> } | null>;
            put(
              key: string,
              value: string,
              opts?: { httpMetadata?: { contentType?: string } },
            ): Promise<unknown>;
            delete(key: string): Promise<void>;
          }
        | undefined;

      const app = createControlPlaneApp({
        store,
        ...(snapshotsR2
          ? {
              userFilesStore: {
                async get(stackId) {
                  try {
                    const obj = await snapshotsR2.get(`stacks/${stackId}/user-files.json`);
                    if (!obj) return {};
                    const parsed = await obj.json();
                    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
                      ? (parsed as Record<string, string>)
                      : {};
                  } catch {
                    return {};
                  }
                },
                async put(stackId, files) {
                  await snapshotsR2.put(
                    `stacks/${stackId}/user-files.json`,
                    JSON.stringify(files),
                    {
                      httpMetadata: { contentType: "application/json; charset=utf-8" },
                    },
                  );
                },
                async delete(stackId) {
                  await snapshotsR2.delete(`stacks/${stackId}/user-files.json`);
                },
              },
              chatsStore: {
                async get(stackId) {
                  try {
                    const obj = await snapshotsR2.get(`stacks/${stackId}/chats.json`);
                    if (!obj) return [];
                    const parsed = await obj.json();
                    return Array.isArray(parsed) ? parsed : [];
                  } catch {
                    return [];
                  }
                },
                async put(stackId, chats) {
                  await snapshotsR2.put(`stacks/${stackId}/chats.json`, JSON.stringify(chats), {
                    httpMetadata: { contentType: "application/json; charset=utf-8" },
                  });
                },
                async delete(stackId) {
                  await snapshotsR2.delete(`stacks/${stackId}/chats.json`);
                },
              },
              previewStateStore: {
                async get(stackId) {
                  try {
                    const obj = await snapshotsR2.get(`stacks/${stackId}/preview-state.json`);
                    if (!obj) return null;
                    const parsed = await obj.json();
                    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
                      ? (parsed as Record<string, unknown>)
                      : null;
                  } catch {
                    return null;
                  }
                },
                async put(stackId, state) {
                  if (state === null) {
                    await snapshotsR2.delete(`stacks/${stackId}/preview-state.json`);
                    return;
                  }
                  await snapshotsR2.put(
                    `stacks/${stackId}/preview-state.json`,
                    JSON.stringify(state),
                    {
                      httpMetadata: { contentType: "application/json; charset=utf-8" },
                    },
                  );
                },
                async delete(stackId) {
                  await snapshotsR2.delete(`stacks/${stackId}/preview-state.json`);
                },
              },
            }
          : {}),
        roomSigningKey: cachedPrivateKey,
        rooms,
        gitTokens,
        userGitClient,
        license: {
          enforce: enforceLicense,
          ...(env.EZZO_ENTERPRISE_LICENSE ? { token: env.EZZO_ENTERPRISE_LICENSE } : {}),
          ...(env.EZZO_LICENSE_PUBLIC_KEY ? { publicKeyB64: env.EZZO_LICENSE_PUBLIC_KEY } : {}),
        },
        ...(billing ? { billing } : {}),
        ...(env.PREVIEW_SANDBOX
          ? {
              sandbox: createContainerSandboxOrchestrator({
                namespace: env.PREVIEW_SANDBOX,
                controlPlaneBaseUrl: env.BETTER_AUTH_URL,
              }),
            }
          : {}),
        ...(githubMirror ? { githubMirror } : {}),
        ...(env.STRIPE_WEBHOOK_SECRET ? { stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET } : {}),
        ...(env.PLATFORM_ADMIN_SEED_EMAIL
          ? { platformAdminSeedEmail: env.PLATFORM_ADMIN_SEED_EMAIL }
          : {}),
        ...(env.CFN_TEMPLATE_S3_BASE_URL
          ? { cfnTemplateS3BaseUrl: env.CFN_TEMPLATE_S3_BASE_URL }
          : {}),
        resolveActor: async (req) => {
          const session = await auth.api.getSession({ headers: req.headers });
          if (!session?.user) return null;
          return {
            userId: session.user.id,
            name: session.user.name || session.user.email || "User",
            ...(session.user.email ? { email: session.user.email } : {}),
          };
        },
      });

      const res = await app.fetch(request);
      return applyCors(request, res, env.ALLOWED_ORIGINS);
    },
  };
}
