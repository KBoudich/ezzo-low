import type { ProviderClass, ProviderIndex } from "./provider-types";
import { providerLoaders } from "./providers/loaders";

/**
 * The resources of the providers SST bundles, for the picker and the inspector. Everything is loaded on demand: the
 * index of a provider (a few hundred KB for aws) when someone searches, and one module's resources (about 15 KB)
 * when one of them is opened.
 */
export const PROVIDER_NAMES = Object.keys(providerLoaders) as ProviderName[];
export type ProviderName = keyof typeof providerLoaders;

export type ProviderHit = { ctor: string; description: string; provider: string };

// A dynamic JSON import comes back as the module, with the data under `default`.
const data = <T>(module: unknown): T => ((module as { default?: T }).default ?? module) as T;

const indexes = new Map<string, Promise<ProviderIndex>>();
export function loadProviderIndex(provider: ProviderName): Promise<ProviderIndex> {
  let known = indexes.get(provider);
  if (!known) {
    known = providerLoaders[provider].index().then((m) => data<ProviderIndex>(m));
    indexes.set(provider, known);
  }
  return known;
}

const modules = new Map<string, Promise<Record<string, ProviderClass>>>();

/** The arguments and outputs of one resource, or undefined if the index does not know it. */
export async function loadProviderClass(ctor: string): Promise<ProviderClass | undefined> {
  const [provider, ...rest] = ctor.split(".");
  if (!provider || !(provider in providerLoaders)) return undefined;
  const loaders = providerLoaders[provider as ProviderName].modules as Record<
    string,
    () => Promise<unknown>
  >;
  // `aws.s3.BucketV2` is in module "s3"; `cloudflare.Record` has no module.
  const module = rest.length > 1 ? rest[0]! : "";
  const load = loaders[module];
  if (!load) return undefined;
  const key = `${provider}/${module}`;
  let known = modules.get(key);
  if (!known) {
    known = load().then((m) => data<Record<string, ProviderClass>>(m));
    modules.set(key, known);
  }
  return (await known)[ctor];
}

/**
 * The resources that match what was typed, best first: an exact class name, then a class name that starts with it,
 * then any constructor path containing every word, then the description. `provider.module.Class` works too.
 */
export function searchClasses(classes: ProviderHit[], query: string, limit = 30): ProviderHit[] {
  const words = query
    .toLowerCase()
    .split(/[\s.]+/)
    .filter(Boolean);
  if (words.length === 0) return [];
  const typed = query.trim().toLowerCase();
  const scored: { hit: ProviderHit; score: number }[] = [];
  for (const hit of classes) {
    const ctor = hit.ctor.toLowerCase();
    const name = ctor.split(".").at(-1) ?? ctor;
    const description = hit.description.toLowerCase();
    let score = -1;
    if (ctor === typed) score = 0;
    else if (name === typed) score = 1;
    else if (words.every((w) => ctor.includes(w)))
      score = name.startsWith(words.at(-1) ?? "") ? 2 : 3;
    else if (words.every((w) => ctor.includes(w) || description.includes(w))) score = 4;
    if (score >= 0) scored.push({ hit, score });
  }
  return scored
    .sort(
      (a, b) =>
        a.score - b.score ||
        a.hit.ctor.length - b.hit.ctor.length ||
        a.hit.ctor.localeCompare(b.hit.ctor),
    )
    .slice(0, limit)
    .map((s) => s.hit);
}

/** Searches every bundled provider. */
export async function searchProviders(query: string, limit = 30): Promise<ProviderHit[]> {
  const all = await Promise.all(PROVIDER_NAMES.map(loadProviderIndex));
  const hits = all.flatMap((index) =>
    index.classes.map((c) => ({ ...c, provider: index.provider })),
  );
  return searchClasses(hits, query, limit);
}
