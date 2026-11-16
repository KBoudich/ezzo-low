import { z } from "zod";
import { verifyGithubOidcToken } from "../src/oidc";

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
  const env = z
    .object({
      ACTIONS_ID_TOKEN_REQUEST_URL: z.string().url(),
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: z.string().min(1),
      OIDC_AUDIENCE: z.string().min(1),
    })
    .safeParse(process.env);
  if (!env.success) {
    console.error("OIDC request environment is incomplete");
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
      });
      console.log(JSON.stringify(claims));
    } catch {
      // Keep endpoint errors and both credentials out of logs.
      console.error("OIDC token verification failed");
      process.exitCode = 1;
    }
  }
}
