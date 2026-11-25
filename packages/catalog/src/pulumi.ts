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

/** A line of `include` that grants everything: a wildcard action or resource. Warned about, never written by the designer. */
export const grantsEverything = (include: string): boolean =>
  /(["'`])\*\1|\b[a-z0-9-]+:\*(["'`])/i.test(include);

/** Escapes a JavaScript identifier (which may contain `$`) for use inside a regular expression. */
const escapeIdent = (name: string) => name.replace(/[$]/g, "\\$");

/**
 * Checks an `include` that someone else (the assistant) proposes, and returns it rebuilt from what was read.
 * It is code that ends up in the infra file, so it is not trusted as text: only one shape is accepted,
 *
 *     [sst.aws.permission({ actions: ["s3:GetObject", ...], resources: [res.arn, $interpolate`${res.arn}/*`] }), ...]
 *
 * with exact action names (no wildcard) and, as resources, only this resource's own ARN or the objects inside it.
 * Anything else (a comment, a call, another variable, a second statement) is refused, and what is written is the
 * rebuilt text, never the proposed one.
 */
export function checkProposedInclude(
  text: string,
  resource: string,
): { ok: true; include: string } | { ok: false; reason: string } {
  const objects = `$interpolate\`\${${resource}.arn}/*\``;
  const shape = `An include is a list of sst.aws.permission({ actions: [...], resources: [...] }), with exact action names such as "s3:GetObject" and, as resources, only this resource's ARN (${resource}.arn) or the objects inside it (${objects}).`;
  const t = text.trim();
  if (t.length === 0 || t.length > 2000)
    return { ok: false, reason: `Not a usable include. ${shape}` };

  const v = escapeIdent(resource);
  const own = `${v}\\.arn`;
  const objectsRe = `\\$interpolate\`\\$\\{${own}\\}\\/\\*\``;
  // The one `*` allowed is "every object inside this resource"; any other is a wildcard.
  if (t.replace(new RegExp(objectsRe, "g"), "").includes("*"))
    return { ok: false, reason: `That grants everything with a wildcard. ${shape}` };

  const action = `(?:"[a-z0-9-]+:[A-Za-z0-9]+"|'[a-z0-9-]+:[A-Za-z0-9]+')`;
  const ref = `(?:${own}|${objectsRe})`;
  const list = (item: string) => `\\[\\s*(${item}(?:\\s*,\\s*${item})*)\\s*,?\\s*\\]`;
  const element = new RegExp(
    `^sst\\.aws\\.permission\\(\\{\\s*actions:\\s*${list(action)}\\s*,\\s*resources:\\s*${list(ref)}\\s*,?\\s*\\}\\)`,
  );
  const inner = t.match(/^\[([\s\S]*)\]$/)?.[1];
  if (inner === undefined)
    return { ok: false, reason: `It must be a list in square brackets. ${shape}` };

  const built: string[] = [];
  let rest = inner.trim();
  while (rest.length > 0) {
    const m = rest.match(element);
    if (!m) return { ok: false, reason: `Not a shape that can be accepted. ${shape}` };
    const actions = [
      ...new Set([...m[1]!.matchAll(/["']([a-z0-9-]+:[A-Za-z0-9]+)["']/g)].map((a) => a[1]!)),
    ];
    const resources = [
      ...new Set(
        m[2]!
          .split(/\s*,\s*(?=\S)/)
          .map((r) => r.trim())
          .filter(Boolean)
          .map((r) => (r.startsWith("$interpolate") ? objects : `${resource}.arn`)),
      ),
    ];
    built.push(
      `sst.aws.permission({ actions: [${actions.map((a) => JSON.stringify(a)).join(", ")}], resources: [${resources.join(", ")}] })`,
    );
    rest = rest.slice(m[0].length).replace(/^\s*,?\s*/, "");
  }
  if (built.length === 0) return { ok: false, reason: `It lists no permission. ${shape}` };
  return { ok: true, include: `[${built.join(", ")}]` };
}
