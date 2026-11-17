import { homedir } from "node:os";
import { join } from "node:path";

/** The only stage the local server will deploy to. Production belongs to the GitHub flow. */
export const DEV_STAGE = "dev";

export type Config = {
  /** Where stacks and run logs live. */
  homeDir: string;
  /** Port the API listens on (loopback only). */
  port: number;
  /** Port the designer's dev server uses; its origin is allowed to call the API. */
  webPort: number;
  /** A GitHub token that may run workflows in the user's repository. Without it, cloud previews are off. */
  githubToken?: string;
  /** Public address GitHub can reach, e.g. https://ezzo.example. Turns on the deploy-report endpoint. */
  publicUrl?: string;
};

/** Reads settings from the environment; every one has a default that works on a laptop. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const port = Number(env.EZZO_LOW_PORT ?? 5190);
  const webPort = Number(env.EZZO_LOW_WEB_PORT ?? 5199);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("EZZO_LOW_PORT is not a valid port");
  if (!Number.isInteger(webPort) || webPort < 1 || webPort > 65535) {
    throw new Error("EZZO_LOW_WEB_PORT is not a valid port");
  }
  const githubToken = env.EZZO_LOW_GITHUB_TOKEN?.trim();
  const publicUrl = env.EZZO_LOW_PUBLIC_URL?.trim();
  if (publicUrl && !/^https:\/\/[^/\s]+\/?$/.test(publicUrl))
    throw new Error("EZZO_LOW_PUBLIC_URL must be an https origin such as https://ezzo.example");
  return {
    homeDir: env.EZZO_LOW_HOME?.trim() || join(homedir(), ".ezzo-low"),
    port,
    webPort,
    ...(githubToken ? { githubToken } : {}),
    ...(publicUrl ? { publicUrl } : {}),
  };
}
