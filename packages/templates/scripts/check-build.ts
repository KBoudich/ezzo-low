/**
 * Installs and builds each starter for real, to prove the templates work with the
 * framework versions they pin. Slow and needs the network, so it is not part of `bun run check`.
 * Usage: bun run check:build [template id]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { templates, wranglerConfigFor } from "../src";

const only = process.argv[2];
let failed = false;
for (const t of Object.values(templates)) {
  if (only && t.id !== only) continue;
  const dir = join(import.meta.dir, "../out", t.id);
  rmSync(dir, { recursive: true, force: true });
  for (const [path, contents] of Object.entries(t.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  // A Cloudflare site builds against the wrangler config SST writes for a deploy (a Worker entry, its default
  // compatibility date and nodejs_compat), passed in SST_WRANGLER_PATH. Written outside the site, as SST does.
  const env = { ...process.env };
  const config = wranglerConfigFor(t.id, dir);
  if (config) {
    const wrangler = join(dir, "..", `${t.id}.wrangler.json`);
    writeFileSync(wrangler, JSON.stringify(config));
    env.SST_WRANGLER_PATH = wrangler;
  }
  const run = (cmd: string, args: string[]) =>
    execFileSync(cmd, args, { cwd: dir, encoding: "utf8", stdio: "pipe", env });
  const started = Date.now();
  try {
    run("npm", ["install", "--no-audit", "--no-fund"]);
    run("npm", ["run", "build"]);
    console.log(`BUILDS  ${t.id}  ${Math.round((Date.now() - started) / 1000)} s`);
  } catch (err) {
    failed = true;
    const e = err as { stdout?: string; stderr?: string };
    console.log(
      `FAILS   ${t.id}\n${`${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim().split("\n").slice(-25).join("\n")}`,
    );
  }
}
if (failed) process.exitCode = 1;
