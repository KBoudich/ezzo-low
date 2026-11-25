/**
 * Pulumi resources that are not SST components: `new aws.dynamodb.Table("Orders", { ... })`. They can be added
 * and edited on the canvas, but only in the narrow form where the whole statement is a constructor call with plain
 * values, from a provider SST already ships (so its version is the one the `sst` package pins).
 *
 * A node's kind is `pulumi:` followed by the constructor, e.g. `pulumi:aws.dynamodb.Table`, so it can never be
 * mistaken for a catalog kind such as `aws.Function`.
 */

/** Providers SST bundles and exposes as globals in an infra file. Another provider needs a pinned version first. */
export const PULUMI_PROVIDERS = ["aws", "cloudflare"] as const;
export type PulumiProvider = (typeof PULUMI_PROVIDERS)[number];

export const PULUMI_PREFIX = "pulumi:";

/** `aws.dynamodb.Table`, `cloudflare.Record`: a provider, any lower-case modules, then a capitalised class. */
const CONSTRUCTOR = /^(aws|cloudflare)(\.[a-z][A-Za-z0-9]*)*\.[A-Z][A-Za-z0-9]*$/;

export const isPulumiKind = (kind: string) => kind.startsWith(PULUMI_PREFIX);

/** `pulumi:aws.dynamodb.Table` -> `aws.dynamodb.Table` */
export const pulumiCtorOf = (kind: string): string | undefined =>
  isPulumiKind(kind) ? kind.slice(PULUMI_PREFIX.length) : undefined;

/** The kind for a constructor as written in code, or undefined if it is not an allowed Pulumi resource. */
export function pulumiKindOf(ctor: string): string | undefined {
  return CONSTRUCTOR.test(ctor) ? `${PULUMI_PREFIX}${ctor}` : undefined;
}

/** Which provider's credentials a Pulumi kind needs at deploy time. */
export function pulumiProviderOf(kind: string): PulumiProvider | undefined {
  const ctor = pulumiCtorOf(kind);
  const provider = ctor?.split(".")[0];
  return PULUMI_PROVIDERS.find((p) => p === provider);
}

/** The class's own name, for a node's label: `Table`. */
export const pulumiClassOf = (kind: string): string | undefined =>
  pulumiCtorOf(kind)?.split(".").at(-1);

/** Checks what a person typed, and says what is wrong in words. */
export function checkPulumiClass(
  text: string,
): { ok: true; kind: string } | { ok: false; reason: string } {
  const ctor = text.trim();
  if (ctor === "") return { ok: false, reason: "Type the class, for example aws.dynamodb.Table." };
  if (ctor.startsWith("sst."))
    return { ok: false, reason: "That is an SST component. Pick it from the list on the left." };
  const provider = ctor.split(".")[0];
  if (!PULUMI_PROVIDERS.some((p) => p === provider))
    return {
      ok: false,
      reason: `Only ${PULUMI_PROVIDERS.join(" and ")} resources can be added here: they are the providers SST ships.`,
    };
  const kind = pulumiKindOf(ctor);
  if (!kind)
    return {
      ok: false,
      reason:
        "Write it as provider.module.Class, for example aws.dynamodb.Table: modules in lower case, the class capitalised.",
    };
  return { ok: true, kind };
}
