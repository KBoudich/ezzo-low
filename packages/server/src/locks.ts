import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exec, type Runner } from "./runner";
import { StackError } from "./stacks";

/**
 * A site's package-lock.json, for the in-browser preview. Inside WebContainer, npm has to download each
 * package's registry metadata before anything else, and for large packages (Astro's is 4.6 MB) that request
 * can stall for minutes. With a lockfile, npm goes straight to the exact package files: 283 packages in about
 * 7 s instead of minutes or never.
 *
 * The lockfile is worked out here with the person's own npm, resolution only: `--package-lock-only` installs
 * nothing and `--ignore-scripts` runs no package code. Kept per package.json, so it is made once per change of
 * dependencies.
 */
const MAX_PACKAGE_JSON = 64 * 1024;

export function createLockService(options: { homeDir: string; runner: Runner }) {
  const cacheDir = join(options.homeDir, "cache", "locks");
  const pending = new Map<string, Promise<string>>();

  async function make(packageJson: string): Promise<string> {
    const work = await mkdtemp(join(tmpdir(), "ezzo-lock-"));
    try {
      await writeFile(join(work, "package.json"), packageJson);
      const result = await exec(
        options.runner,
        [
          "npm",
          "install",
          "--package-lock-only",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--loglevel=error",
        ],
        { cwd: work, timeoutMs: 120_000, env: { npm_config_update_notifier: "false" } },
      );
      if (result.code !== 0)
        throw new StackError(
          `npm could not work out the packages: ${result.stderr.split("\n").filter(Boolean).slice(-1)[0]?.slice(0, 200) ?? "no answer"}`,
          409,
        );
      return await readFile(join(work, "package-lock.json"), "utf8");
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  return {
    async lockFor(packageJson: string): Promise<string> {
      if (packageJson.length > MAX_PACKAGE_JSON) throw new StackError("package.json is too large");
      try {
        JSON.parse(packageJson);
      } catch {
        throw new StackError("package.json is not valid JSON");
      }
      const key = createHash("sha256").update(packageJson).digest("hex").slice(0, 32);
      const file = join(cacheDir, `${key}.json`);
      const cached = await readFile(file, "utf8").catch(() => undefined);
      if (cached) return cached;
      // Two previews asking at once share one npm run.
      let job = pending.get(key);
      if (!job) {
        job = make(packageJson).then(async (lock) => {
          await mkdir(cacheDir, { recursive: true });
          await writeFile(file, lock);
          return lock;
        });
        pending.set(key, job);
        void job.finally(() => pending.delete(key)).catch(() => {});
      }
      return job;
    },
  };
}
