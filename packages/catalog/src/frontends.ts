/**
 * The frontend components SST ships. `env` is the variable a frontend of that framework can
 * read in the browser, which is how it learns the URL of the API it is connected to.
 * `template` names a starter project (see @ezzo-low/templates) when one exists; `instead` says why one does not.
 */
export type Frontend = { framework: string; env: string; template?: string; instead?: string };

/**
 * The designer writes React and Astro sites only, by design: one design kit (React components, or the same look as
 * CSS classes for Astro), one set of rules and checks. Sites in other languages are deployed but written elsewhere.
 */
const OTHER_LANGUAGE =
  "The designer writes React and Astro sites only, so this one is deployed as usual but its pages are written outside the designer.";

export const frontends: Readonly<Record<string, Frontend>> = {
  "aws.StaticSite": {
    framework: "Static site (Vite)",
    env: "VITE_API_URL",
    template: "react-vite",
  },
  "aws.Astro": { framework: "Astro", env: "PUBLIC_API_URL", template: "astro" },
  "aws.Nextjs": { framework: "Next.js", env: "NEXT_PUBLIC_API_URL", template: "nextjs" },
  "aws.Nuxt": { framework: "Nuxt", env: "NUXT_PUBLIC_API_URL", instead: OTHER_LANGUAGE },
  "aws.React": { framework: "React Router", env: "VITE_API_URL", template: "react-router" },
  // Remix 2 continues as React Router 7 (framework mode), which SST deploys as aws.React and which has a starter.
  "aws.Remix": {
    framework: "Remix",
    env: "VITE_API_URL",
    instead:
      "Remix now continues as React Router 7: for a site the designer writes, add a React Router site instead. This one is deployed as usual, but its pages are written outside the designer.",
  },
  "aws.SolidStart": { framework: "SolidStart", env: "VITE_API_URL", instead: OTHER_LANGUAGE },
  "aws.SvelteKit": { framework: "SvelteKit", env: "PUBLIC_API_URL", instead: OTHER_LANGUAGE },
  "aws.TanStackStart": {
    framework: "TanStack Start",
    env: "VITE_API_URL",
    template: "tanstack-start",
  },
  "aws.Analog": { framework: "Analog", env: "VITE_API_URL", instead: OTHER_LANGUAGE },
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
  "cloudflare.Astro": { framework: "Astro", env: "PUBLIC_API_URL", template: "astro-cloudflare" },
  "cloudflare.ReactRouter": {
    framework: "React Router",
    env: "VITE_API_URL",
    template: "react-router-cloudflare",
  },
  "cloudflare.TanStackStart": {
    framework: "TanStack Start",
    env: "VITE_API_URL",
    template: "tanstack-start-cloudflare",
  },
};

export const isFrontend = (kind: string) => kind in frontends;

/** The variable a frontend reads the sign-in server's URL from: its API variable with AUTH for API. */
export const authEnvOf = (kind: string): string | undefined =>
  frontends[kind]?.env.replace(/_API_URL$/, "_AUTH_URL");

/** What the designer says about a frontend it has no starter for; undefined when it has one. */
export function noStarterNote(kind: string): string | undefined {
  const f = frontends[kind];
  if (!f || f.template) return undefined;
  return (
    f.instead ??
    `${f.framework} has no starter yet; it is deployed as usual, but its pages are written outside the designer.`
  );
}
