/**
 * The frontend components SST ships. `env` is the variable a frontend of that framework can
 * read in the browser, which is how it learns the URL of the API it is connected to.
 * `template` names a starter project (see @ezzo-low/templates) when one exists.
 */
export type Frontend = { framework: string; env: string; template?: string };

export const frontends: Readonly<Record<string, Frontend>> = {
  "aws.StaticSite": {
    framework: "Static site (Vite)",
    env: "VITE_API_URL",
    template: "react-vite",
  },
  "aws.Astro": { framework: "Astro", env: "PUBLIC_API_URL", template: "astro" },
  "aws.Nextjs": { framework: "Next.js", env: "NEXT_PUBLIC_API_URL", template: "nextjs" },
  "aws.Nuxt": { framework: "Nuxt", env: "NUXT_PUBLIC_API_URL" },
  "aws.React": { framework: "React Router", env: "VITE_API_URL", template: "react-router" },
  "aws.Remix": { framework: "Remix", env: "VITE_API_URL" },
  "aws.SolidStart": { framework: "SolidStart", env: "VITE_API_URL" },
  "aws.SvelteKit": { framework: "SvelteKit", env: "PUBLIC_API_URL" },
  "aws.TanStackStart": { framework: "TanStack Start", env: "VITE_API_URL" },
  "aws.Analog": { framework: "Analog", env: "VITE_API_URL" },
  "cloudflare.StaticSite": {
    framework: "Static site (Vite)",
    env: "VITE_API_URL",
    template: "react-vite",
  },
  "cloudflare.StaticSiteV2": {
    framework: "Static site (Vite)",
    env: "VITE_API_URL",
    template: "react-vite",
  },
  // Needs the Cloudflare adapter instead of astro-sst; no starter yet.
  "cloudflare.Astro": { framework: "Astro", env: "PUBLIC_API_URL" },
  // Needs the Cloudflare adapter instead of SST's own server wrapper; no starter yet.
  "cloudflare.ReactRouter": { framework: "React Router", env: "VITE_API_URL" },
  "cloudflare.TanStackStart": { framework: "TanStack Start", env: "VITE_API_URL" },
};

export const isFrontend = (kind: string) => kind in frontends;

/** The variable a frontend reads the sign-in server's URL from: its API variable with AUTH for API. */
export const authEnvOf = (kind: string): string | undefined =>
  frontends[kind]?.env.replace(/_API_URL$/, "_AUTH_URL");
