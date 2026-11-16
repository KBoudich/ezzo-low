import { z } from "zod";
import { parseGithubId, verifyGithubOidcToken } from "../src/oidc";

/** Actions endpoint settings needed to request an ID token. */
export type ActionsTokenRequest = {
  requestUrl: string;
  requestToken: string;
  audience: string;
};

/** Returns an Actions OIDC token; throws for failed HTTP responses or an invalid response body. */
export async function requestActionsToken(
  request: ActionsTokenRequest,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const url = new URL(request.requestUrl);
  url.searchParams.set("audience", request.audience);
  const response = await fetcher(url, {
    headers: { Authorization: `Bearer ${request.requestToken}` },
  });
  if (!response.ok) throw new Error("OIDC endpoint rejected the request");
  const payload = z.object({ value: z.string().min(1) }).parse(await response.json());
  return payload.value;
}

if (import.meta.main) {
  const [argumentOwner, argumentRepo] = process.argv.slice(2);
  const env = z
    .object({
      ACTIONS_ID_TOKEN_REQUEST_URL: z.string().url(),
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: z.string().min(1),
      OIDC_AUDIENCE: z.string().min(1),
      OIDC_OWNER: z.string().optional(),
      OIDC_REPO: z.string().optional(),
      OIDC_OWNER_ID: z.string().optional(),
      OIDC_REPO_ID: z.string().optional(),
      GITHUB_REPOSITORY: z.string().optional(),
    })
    .safeParse(process.env);
  if (!env.success) {
    console.error("OIDC request environment is incomplete");
    process.exitCode = 1;
  } else {
    let runnerRepository: { owner: string; repo: string } | undefined;
    if (!argumentOwner && !argumentRepo && !env.data.OIDC_OWNER && !env.data.OIDC_REPO) {
      // GITHUB_REPOSITORY is the identity of this Actions runner, not an external security boundary.
      const match = /^([^/]+)\/([^/]+)$/.exec(env.data.GITHUB_REPOSITORY ?? "");
      if (match?.[1] && match[2]) runnerRepository = { owner: match[1], repo: match[2] };
    }
    const owner = argumentOwner ?? env.data.OIDC_OWNER ?? runnerRepository?.owner;
    const repo = argumentRepo ?? env.data.OIDC_REPO ?? runnerRepository?.repo;
    const ownerId =
      env.data.OIDC_OWNER_ID === undefined ? undefined : parseGithubId(env.data.OIDC_OWNER_ID);
    const repoId =
      env.data.OIDC_REPO_ID === undefined ? undefined : parseGithubId(env.data.OIDC_REPO_ID);
    if (
      !owner ||
      !repo ||
      Boolean(argumentOwner) !== Boolean(argumentRepo) ||
      (env.data.OIDC_OWNER_ID !== undefined && ownerId === undefined) ||
      (env.data.OIDC_REPO_ID !== undefined && repoId === undefined)
    ) {
      console.error("Expected owner and repository are required");
      process.exitCode = 1;
    } else {
      try {
        const value = await requestActionsToken({
          requestUrl: env.data.ACTIONS_ID_TOKEN_REQUEST_URL,
          requestToken: env.data.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
          audience: env.data.OIDC_AUDIENCE,
        });
        const claims = await verifyGithubOidcToken(value, {
          audience: env.data.OIDC_AUDIENCE,
          expected: {
            owner,
            repo,
            ...(ownerId === undefined ? {} : { ownerId }),
            ...(repoId === undefined ? {} : { repoId }),
          },
        });
        console.log(JSON.stringify(claims));
      } catch {
        // Keep endpoint errors and both credentials out of logs.
        console.error("OIDC token verification failed");
        process.exitCode = 1;
      }
    }
  }
}
