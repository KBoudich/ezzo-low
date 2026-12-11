import { frontends } from "@ezzo-low/catalog";
import type { Files } from "@ezzo-low/graph";
import { astro } from "./astro";
import { nextjs } from "./nextjs";
import { reactRouter } from "./react-router";
import { reactVite } from "./react-vite";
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
  applyLook,
  DEFAULT_LOOK,
  FONT_VERSION,
  fontImports,
  fontPackagesIn,
  kitUpgrade,
  LOOKS,
  type Look,
  lookById,
  lookOf,
  themeCss,
  withFontDeps,
  withFontImports,
} from "./design";
export { nextjs } from "./nextjs";
export { reactRouter } from "./react-router";
export { ordersScreen, reactVite } from "./react-vite";
export type { Template } from "./types";

export const templates: Readonly<Record<string, Template>> = {
  [reactVite.id]: reactVite,
  [astro.id]: astro,
  [reactRouter.id]: reactRouter,
  [nextjs.id]: nextjs,
};

/** The starter for a frontend component kind, if we have one for its framework. */
export function templateFor(kind: string): Template | undefined {
  const id = frontends[kind]?.template;
  return id ? templates[id] : undefined;
}

/** A template's files placed under the site's folder in the project. */
export function filesAt(template: Template, path: string): Files {
  const root = path.replace(/^\.?\/+|\/+$/g, "");
  return Object.fromEntries(
    Object.entries(template.files).map(([p, contents]) => [root ? `${root}/${p}` : p, contents]),
  );
}
