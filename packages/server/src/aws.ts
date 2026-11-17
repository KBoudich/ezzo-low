import { z } from "zod";
import { exec, type Runner } from "./runner";

/** A profile name as the AWS CLI accepts it. No leading dash, so it can never be read as a flag. */
export const PROFILE = /^[A-Za-z0-9_][A-Za-z0-9_.@+=,-]{0,63}$/;

export type Identity = { account: string; arn: string; userId: string };

const IdentitySchema = z.object({
  Account: z.string().regex(/^\d{12}$/),
  Arn: z.string(),
  UserId: z.string(),
});

/** Names of the profiles the AWS CLI knows about. Only names are read, never credentials. */
export async function listProfiles(
  runner: Runner,
): Promise<{ cliAvailable: boolean; profiles: string[] }> {
  const result = await exec(runner, ["aws", "configure", "list-profiles"], { timeoutMs: 10_000 });
  if (result.code !== 0) return { cliAvailable: false, profiles: [] };
  const profiles = result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => PROFILE.test(line));
  return { cliAvailable: true, profiles };
}

/** Thrown when the profile cannot be used; the message is safe to show (it never contains credentials). */
export class AwsError extends Error {}

/** Asks AWS who the profile is. This is what the person confirms before anything is deployed. */
export async function identityFor(runner: Runner, profile: string): Promise<Identity> {
  if (!PROFILE.test(profile)) throw new AwsError("Invalid AWS profile name");
  const result = await exec(
    runner,
    ["aws", "sts", "get-caller-identity", "--profile", profile, "--output", "json"],
    {
      timeoutMs: 20_000,
      env: { AWS_PAGER: "" },
    },
  );
  if (result.timedOut) throw new AwsError("AWS did not answer in time");
  if (result.code !== 0) {
    // The CLI's own message says what is wrong (expired SSO session, unknown profile) and carries no secrets.
    const reason = result.stderr
      .split("\n")
      .find((l) => l.trim())
      ?.trim()
      .slice(0, 200);
    throw new AwsError(reason ?? "The AWS CLI could not use this profile");
  }
  let json: unknown;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    throw new AwsError("The AWS CLI answered with something unexpected");
  }
  const parsed = IdentitySchema.safeParse(json);
  if (!parsed.success) throw new AwsError("The AWS CLI answered with something unexpected");
  return { account: parsed.data.Account, arn: parsed.data.Arn, userId: parsed.data.UserId };
}
