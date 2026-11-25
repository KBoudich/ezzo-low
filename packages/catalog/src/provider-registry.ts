import { providerVersions } from "./providers/loaders";

/**
 * The providers the designer knows: the ones SST installs with the platform, with what a stack needs to use them.
 * `sst.config` pins each one's version (SST refuses a provider that is not SST's own without one, checked with
 * `sst install`), the deploy workflow takes the credentials from here, and the setup checklist explains how to get
 * them. A provider that is not listed here can still be used by writing it in code; it stays locked.
 */
export const PROVIDER_ORDER = ["aws", "cloudflare", "random", "tls", "vercel"] as const;
export type RegistryProvider = (typeof PROVIDER_ORDER)[number];

export type ProviderSpec = {
  name: RegistryProvider;
  /** How the provider is written for a person. */
  label: string;
  /** The version of its package, which `providers` in sst.config pins. */
  version: string;
  /** SST's own provider: `providers` accepts it without a version. */
  builtIn: boolean;
  /** aws signs in with a short-lived role; the others use secrets of the repository, or nothing. */
  auth: "oidc" | "secrets" | "none";
  /** Secrets the deploy needs, by the name of the environment variable the provider reads. */
  credentials: { env: string; what: string }[];
  /** How to get them, in the order to do it. */
  setup: string[];
  docs: string;
};

const docs = (name: string) => `https://www.pulumi.com/registry/packages/${name}/`;

export const PROVIDER_REGISTRY: Record<RegistryProvider, ProviderSpec> = {
  aws: {
    name: "aws",
    label: "AWS",
    version: providerVersions.aws,
    builtIn: true,
    auth: "oidc",
    credentials: [],
    setup: [],
    docs: docs("aws"),
  },
  cloudflare: {
    name: "cloudflare",
    label: "Cloudflare",
    version: providerVersions.cloudflare,
    builtIn: true,
    auth: "secrets",
    credentials: [
      { env: "CLOUDFLARE_API_TOKEN", what: "an API token" },
      { env: "CLOUDFLARE_DEFAULT_ACCOUNT_ID", what: "the account id" },
    ],
    setup: [
      "In Cloudflare, create an API token (My Profile, API Tokens) from the “Edit Cloudflare Workers” template. Add the permissions for what the stack uses: D1 or R2 edit, and DNS edit if you use a domain. SST also keeps this stack's state in Cloudflare, so the token must be allowed to use it.",
      "The account id is on the right of your account's Workers page.",
    ],
    docs: docs("cloudflare"),
  },
  random: {
    name: "random",
    label: "Random",
    version: providerVersions.random,
    builtIn: false,
    auth: "none",
    credentials: [],
    setup: [],
    docs: docs("random"),
  },
  tls: {
    name: "tls",
    label: "TLS",
    version: providerVersions.tls,
    builtIn: false,
    auth: "none",
    credentials: [],
    setup: [],
    docs: docs("tls"),
  },
  vercel: {
    name: "vercel",
    label: "Vercel",
    version: providerVersions.vercel,
    builtIn: false,
    auth: "secrets",
    credentials: [{ env: "VERCEL_API_TOKEN", what: "an access token" }],
    setup: [
      "In Vercel, create an access token (Account Settings, Tokens) and give it the scope the stack's team needs.",
    ],
    docs: docs("vercel"),
  },
};

/** Whether a name is a provider the registry knows. */
export const isRegistryProvider = (name: string): name is RegistryProvider =>
  (PROVIDER_ORDER as readonly string[]).includes(name);

/**
 * The secrets a deploy needs for these providers, without repeats, in the order the providers are listed. AWS is
 * not among them: it signs in with a role.
 */
export function credentialsFor(providers: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const name of providers)
    if (isRegistryProvider(name))
      for (const c of PROVIDER_REGISTRY[name].credentials) seen.add(c.env);
  return [...seen];
}
