import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** What a GitHub token looks like (`github_pat_...`, `ghp_...`): letters, digits and underscores, no spaces. */
export const TOKEN_SHAPE = /^[A-Za-z0-9_]{20,300}$/;

const fileOf = (homeDir: string) => join(homeDir, "github-token");

/** The token saved by "Connect GitHub", if any. Read once when the server starts. */
export function loadSavedToken(homeDir: string): string | undefined {
  try {
    const token = readFileSync(fileOf(homeDir), "utf8").trim();
    return TOKEN_SHAPE.test(token) ? token : undefined;
  } catch {
    return undefined;
  }
}

/** Saves the token where only this user can read it. */
export async function saveToken(homeDir: string, token: string): Promise<void> {
  const path = fileOf(homeDir);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // Written privately under a new name, then moved over the old file. The token is never in a file that
  // others can read, and a link left at the old path is replaced instead of followed.
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${token}\n`, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function deleteToken(homeDir: string): Promise<void> {
  await rm(fileOf(homeDir), { force: true });
}
