import { frontends } from "@ezzo-low/catalog";
import type { Files } from "@ezzo-low/graph";
import { astro } from "./astro";
import { astroCloudflare, reactRouterCloudflare, tanstackStartCloudflare } from "./cloudflare";
import { applyLook } from "./design";
import { nextjs } from "./nextjs";
import { reactRouter } from "./react-router";
import { reactVite } from "./react-vite";
import { tanstackStart } from "./tanstack-start";
import type { Template } from "./types";

export {
  apiClientSource,
  authClientSource,
  type ClientFunction,
  clientFunctions,
} from "./api-client";
export { apiContractSource, type ContractRoute } from "./api-contract";
export { astro } from "./astro";
export {
  astroCloudflare,
  reactRouterCloudflare,
  SST_WRANGLER_CHECK,
  tanstackStartCloudflare,
  WORKERS_RULE,
  WRANGLER_MAIN,
  wranglerConfigFor,
} from "./cloudflare";
export {
  applyLook,
  contrast,
  DEFAULT_LOOK,
  dealLooks,
  FONT_VERSION,
  fontImports,
  fontPackagesIn,
  hasData,
  hasLayout,
  hasMotion,
  kitUpgrade,
  LOOKS,
  type Look,
  lookById,
  lookOf,
  lookSubject,
  MOTION_CSS,
  OVERUSED_FONTS,
  oklch,
  REDUCED_MOTION,
  TELLS,
  tellsOf,
  themeCss,
  withFontDeps,
  withFontImports,
} from "./design";
export { nextjs } from "./nextjs";
export { reactRouter } from "./react-router";
export { ordersScreen, reactVite } from "./react-vite";
export {
  changeNotes,
  type DesignNote,
  designFixRequest,
  designNotes,
  layoutUses,
  type SlopFinding,
  slopCounts,
  slopFindings,
} from "./slop";
export { tanstackStart } from "./tanstack-start";
export type { Template } from "./types";

export const templates: Readonly<Record<string, Template>> = {
  [reactVite.id]: reactVite,
  [astro.id]: astro,
  [reactRouter.id]: reactRouter,
  [nextjs.id]: nextjs,
  [astroCloudflare.id]: astroCloudflare,
  [reactRouterCloudflare.id]: reactRouterCloudflare,
  [tanstackStart.id]: tanstackStart,
  [tanstackStartCloudflare.id]: tanstackStartCloudflare,
};

/** The starter for a frontend component kind, if we have one for its framework. */
export function templateFor(kind: string): Template | undefined {
  const id = frontends[kind]?.template;
  return id ? templates[id] : undefined;
}

/** A template's files placed under the site's folder in the project, in the given look if there is one. */
export function filesAt(template: Template, path: string, look?: string): Files {
  const root = path.replace(/^\.?\/+|\/+$/g, "");
  const files = look
    ? { ...template.files, ...applyLook(template.kit, template.files, look) }
    : template.files;
  return Object.fromEntries(
    Object.entries(files).map(([p, contents]) => [root ? `${root}/${p}` : p, contents]),
  );
}
