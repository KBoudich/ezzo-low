import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { isEmailAllowlisted } from "./authGuard";
import {
  baAccount,
  baInvitation,
  baMember,
  baOrganization,
  baSession,
  baUser,
  baVerification,
} from "./db/authSchema";
import { GIT_IDENTITY_SCOPES } from "./gitProvider";

/**
 * Self-hosted MIT `better-auth` access control statements matching Ezzo Cloud RBAC:
 * `owner`, `admin`, `architect`, `builder`, `reviewer`.
 *
 * Uses only MIT-licensed `better-auth` core + plugins on our own PostgreSQL/Drizzle DB
 * (zero dependency on Better Auth's paid managed cloud/dashboard).
 */
export const statements = {
  organization: ["update", "delete"],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
  stack: ["read", "edit", "protect", "delete", "deploy"],
  proposal: ["create", "edit", "merge", "vote_binding", "vote_advisory"],
  challenge: ["create", "resolve_blocking", "accept_risk"],
  securityWaiver: ["approve"],
  comment: ["create", "resolve"],
} as const;

export const ac = createAccessControl(statements);

export const roles = {
  owner: ac.newRole({
    organization: ["update", "delete"],
    member: ["create", "update", "delete"],
    invitation: ["create", "cancel"],
    stack: ["read", "edit", "protect", "delete", "deploy"],
    proposal: ["create", "edit", "merge", "vote_binding", "vote_advisory"],
    challenge: ["create", "resolve_blocking", "accept_risk"],
    securityWaiver: ["approve"],
    comment: ["create", "resolve"],
  }),
  admin: ac.newRole({
    organization: ["update"],
    member: ["create", "update", "delete"],
    invitation: ["create", "cancel"],
    stack: ["read", "edit", "protect", "delete", "deploy"],
    proposal: ["create", "edit", "merge", "vote_binding", "vote_advisory"],
    challenge: ["create", "resolve_blocking", "accept_risk"],
    securityWaiver: ["approve"],
    comment: ["create", "resolve"],
  }),
  architect: ac.newRole({
    stack: ["read", "edit", "deploy"],
    proposal: ["create", "edit", "merge", "vote_binding", "vote_advisory"],
    challenge: ["create", "resolve_blocking", "accept_risk"],
    securityWaiver: ["approve"],
    comment: ["create", "resolve"],
  }),
  builder: ac.newRole({
    stack: ["read", "edit"],
    proposal: ["create", "edit", "vote_advisory"],
    challenge: ["create"],
    comment: ["create", "resolve"],
  }),
  reviewer: ac.newRole({
    stack: ["read"],
    proposal: ["vote_advisory"],
    challenge: ["create"],
    comment: ["create"],
  }),
};

export interface AuthFactoryOptions {
  /** Drizzle PostgreSQL database instance (e.g. StackGres PG16 via Hyperdrive or direct URL). */
  db?: Parameters<typeof drizzleAdapter>[0];
  /** Optional custom Better Auth database adapter (used in tests with memoryAdapter). */
  database?: Parameters<typeof betterAuth>[0]["database"];
  secret: string;
  baseURL: string;
  /** Allowed frontend origins (e.g. `["https://low.ezzo.app"]`) for cross-origin CSRF & cookies. */
  trustedOrigins?: string[];
  /** Optional comma-separated allowlist enforced on OAuth sign-ups (e.g. `you@gmail.com,*@ezzo.app`). */
  signupAllowlist?: string;
  github?: { clientId: string; clientSecret: string };
  gitlab?: { clientId: string; clientSecret: string; issuer?: string };
}

/** Creates the self-hosted MIT `better-auth` instance mounted on the Cloudflare Worker Hono app. */
export function createControlPlaneAuth(options: AuthFactoryOptions) {
  const isHttps = options.baseURL.startsWith("https://");
  return betterAuth({
    secret: options.secret,
    baseURL: options.baseURL,
    ...(options.trustedOrigins && options.trustedOrigins.length > 0
      ? { trustedOrigins: options.trustedOrigins }
      : {}),
    database:
      options.database ??
      drizzleAdapter(options.db!, {
        provider: "pg",
        schema: {
          user: baUser,
          session: baSession,
          account: baAccount,
          verification: baVerification,
          organization: baOrganization,
          member: baMember,
          invitation: baInvitation,
        },
      }),
    // OAuth-only (GitHub & GitLab) — password registration is disabled to eliminate bot signups
    emailAndPassword: { enabled: false },
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ["github", "gitlab"],
      },
    },
    socialProviders: {
      ...(options.github
        ? {
            github: {
              ...options.github,
              // Least-privilege identity-only scopes on initial sign-in; repo/workflow access
              // is requested incrementally only when connecting a repository or GitHub App.
              disableDefaultScope: true,
              scope: [...GIT_IDENTITY_SCOPES.github],
            },
          }
        : {}),
      ...(options.gitlab
        ? {
            gitlab: {
              ...options.gitlab,
              // Least-privilege identity-only scope on initial sign-in; `api` scope is
              // requested incrementally only when connecting a GitLab repository.
              disableDefaultScope: true,
              scope: [...GIT_IDENTITY_SCOPES.gitlab],
            },
          }
        : {}),
    },
    ...(options.signupAllowlist?.trim()
      ? {
          databaseHooks: {
            user: {
              create: {
                before: async (user) => {
                  if (!isEmailAllowlisted(user.email, options.signupAllowlist!)) {
                    throw new Error(
                      "This email is not on the invite allowlist for this environment.",
                    );
                  }
                },
              },
            },
          },
        }
      : {}),
    ...(isHttps
      ? {
          advanced: {
            defaultCookieAttributes: {
              sameSite: "none" as const,
              secure: true,
              httpOnly: true,
            },
          },
        }
      : {}),
    plugins: [
      organization({
        ac,
        roles,
        creatorRole: "owner",
        cancelPendingInvitationsOnReInvite: true,
      }),
    ],
  });
}
