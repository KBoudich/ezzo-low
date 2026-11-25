import { PROVIDER_ORDER, type RegistryProvider } from "./provider-registry";

/**
 * Pulumi resources that are not SST components: `new aws.dynamodb.Table("Orders", { ... })`. They can be added
 * and edited on the canvas, but only in the narrow form where the whole statement is a constructor call with plain
 * values, from a provider SST already ships (so its version is the one the `sst` package pins).
 *
 * A node's kind is `pulumi:` followed by the constructor, e.g. `pulumi:aws.dynamodb.Table`, so it can never be
 * mistaken for a catalog kind such as `aws.Function`.
 */

/** The providers the registry knows (see provider-registry.ts): each is a global in an infra file once it is in `providers`. */
export const PULUMI_PROVIDERS = PROVIDER_ORDER;
export type PulumiProvider = RegistryProvider;

export const PULUMI_PREFIX = "pulumi:";

/** `aws.dynamodb.Table`, `cloudflare.Record`: a provider, any lower-case modules, then a capitalised class. */
const CONSTRUCTOR = new RegExp(
  `^(${PROVIDER_ORDER.join("|")})(\\.[a-z][A-Za-z0-9]*)*\\.[A-Z][A-Za-z0-9]*$`,
);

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

/** `aws, cloudflare and tls`. */
const list = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Checks what a person typed, and says what is wrong in words. A near miss comes with the corrected name. */
export function checkPulumiClass(
  text: string,
): { ok: true; kind: string } | { ok: false; reason: string; suggestion?: string } {
  const ctor = text.trim();
  if (ctor === "") return { ok: false, reason: "Type the class, for example aws.dynamodb.Table." };
  if (ctor.startsWith("sst."))
    return { ok: false, reason: "That is an SST component. Pick it from the list on the left." };
  const provider = ctor.split(".")[0];
  if (!PULUMI_PROVIDERS.some((p) => p === provider))
    return {
      ok: false,
      reason: `Only ${list(PULUMI_PROVIDERS)} resources can be added here: they are the providers SST ships.`,
    };
  const kind = pulumiKindOf(ctor);
  if (kind) return { ok: true, kind };
  // A class always starts with a capital letter and a module never does: `aws.s3.bucketV2` is `aws.s3.BucketV2`.
  const parts = ctor.split(".");
  const last = parts.at(-1) ?? "";
  const fixed = [...parts.slice(0, -1), last.charAt(0).toUpperCase() + last.slice(1)].join(".");
  // Only where the shape is clear: a module before the class (aws.s3.bucketV2), or any Cloudflare class
  // (cloudflare.record). `aws.s3` alone is a module with no class, not a class named S3.
  const clear = parts.length >= 3 || (provider === "cloudflare" && parts.length === 2);
  if (clear && fixed !== ctor && pulumiKindOf(fixed))
    return {
      ok: false,
      reason: `The class name starts with a capital letter: ${last} should be ${fixed.split(".").at(-1)}.`,
      suggestion: fixed,
    };
  return {
    ok: false,
    reason:
      "Write it as provider.module.Class, for example aws.dynamodb.Table: modules in lower case, the class capitalised.",
  };
}

/**
 * Whether an argument's name suggests a secret: a password, a token, a key. The provider's type files do not say
 * which arguments are secret, so this is a guess from the name, used only to warn. Whatever is typed into a field is
 * written into the infra file as plain text, and from there into git.
 */
const SECRET_NAME =
  /pass(word|wd)|secret|token|private.?key|api.?key|access.?key|credential|auth.?key|connection.?string/i;
/** `passwordLength`, `secretName`, `tokenEnabled`, `masterUserSecretKmsKeyId`: about a secret, not one. */
const NOT_A_SECRET = /(length|enabled|arn|name|policy|path|count|version|ids?)$/i;

export const looksSecret = (argName: string): boolean =>
  SECRET_NAME.test(argName) && !NOT_A_SECRET.test(argName);

/**
 * Whether a field should carry the warning: its name looks secret and it holds text. A true/false switch, a choice
 * or a number (`manageMasterUserPassword`) cannot hold a password.
 */
export const warnsAboutSecret = (arg: { name: string; control: string }): boolean =>
  looksSecret(arg.name) && !["switch", "select", "number"].includes(arg.control);

/**
 * The outputs of a Pulumi resource a linked function may be given: all but the ones whose names look secret. The
 * type files cannot say which outputs are secret, so this is a guess from the name; a person can still choose
 * one by writing it in code. `id` is on every resource, so it is what a link exposes until the person chooses.
 */
export const linkableOutputs = (outputs: { name: string }[]): string[] =>
  outputs.map((o) => o.name).filter((name) => !looksSecret(name));

export const DEFAULT_LINK_OUTPUTS = ["id"] as const;
