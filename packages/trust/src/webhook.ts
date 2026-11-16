import { z } from "zod";

/** Raw bytes and header values used to authenticate a GitHub webhook. */
export type WebhookSignatureInput = {
  secret: string;
  body: Uint8Array;
  signatureHeader: string | null | undefined;
};

/** Checks the GitHub HMAC-SHA256 over the exact received body bytes; malformed input returns false. */
export async function verifyWebhookSignature(input: WebhookSignatureInput): Promise<boolean> {
  try {
    const { secret, body, signatureHeader } = input;
    if (secret.length === 0 || !signatureHeader?.startsWith("sha256=")) return false;
    const hex = signatureHeader.slice(7);
    if (hex.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(hex)) return false;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const rawBody = new Uint8Array(body);
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, rawBody));
    let difference = 0;
    // Compare every digest byte: WebCrypto has no timingSafeEqual, so avoid an early exit.
    for (let index = 0; index < digest.length; index += 1)
      difference |= (digest[index] ?? 0) ^ Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    return difference === 0;
  } catch {
    return false;
  }
}

const repo = z
  .object({
    id: z.number(),
    name: z.string(),
    full_name: z.string(),
    owner: z.object({ login: z.string(), id: z.number() }).passthrough(),
  })
  .passthrough();
const run = z
  .object({
    id: z.number(),
    name: z.string().optional(),
    status: z.string(),
    conclusion: z.string().nullable().optional(),
    head_branch: z.string().optional(),
    head_sha: z.string().optional(),
    run_number: z.number().optional(),
    run_attempt: z.number().optional(),
    repository: repo.optional(),
  })
  .passthrough();
const job = z
  .object({
    id: z.number(),
    run_id: z.number(),
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullable().optional(),
    steps: z
      .array(
        z
          .object({
            name: z.string(),
            status: z.string(),
            conclusion: z.string().nullable().optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();
const pr = z
  .object({
    number: z.number(),
    state: z.string(),
    merged: z.boolean().optional(),
    head: z.object({ ref: z.string(), sha: z.string() }).passthrough(),
    base: z.object({ ref: z.string() }).passthrough(),
  })
  .passthrough();
const schemas = {
  workflow_run: z.object({ action: z.string(), workflow_run: run, repository: repo }).passthrough(),
  workflow_job: z.object({ action: z.string(), workflow_job: job, repository: repo }).passthrough(),
  push: z
    .object({ ref: z.string(), before: z.string(), after: z.string(), repository: repo })
    .passthrough(),
  pull_request: z
    .object({ action: z.string(), number: z.number(), pull_request: pr, repository: repo })
    .passthrough(),
  installation: z
    .object({
      action: z.string(),
      installation: z
        .object({
          id: z.number(),
          account: z.object({ login: z.string(), id: z.number() }).passthrough().optional(),
        })
        .passthrough(),
    })
    .passthrough(),
  installation_repositories: z
    .object({
      action: z.string(),
      installation: z.object({ id: z.number() }).passthrough(),
      repositories_added: z.array(repo).optional(),
      repositories_removed: z.array(repo).optional(),
    })
    .passthrough(),
};

type ParsedKnownWebhook = {
  [Name in keyof typeof schemas]: { kind: Name; payload: z.infer<(typeof schemas)[Name]> };
}[keyof typeof schemas];

/** Parses supported GitHub webhook envelopes; unknown names return ignored and malformed known payloads throw ZodError. */
export function parseWebhookEvent(
  eventName: string,
  payload: unknown,
): { kind: "ignored" } | ParsedKnownWebhook {
  const schema = Object.hasOwn(schemas, eventName)
    ? schemas[eventName as keyof typeof schemas]
    : undefined;
  if (!schema) return { kind: "ignored" };
  // The own-key check pairs this event name with its schema; TypeScript loses that map correlation.
  return {
    kind: eventName as keyof typeof schemas,
    payload: schema.parse(payload),
  } as ParsedKnownWebhook;
}
