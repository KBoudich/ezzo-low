/**
 * Proves that a generated project typechecks on a fresh checkout, the way a CI job runs it:
 * install dependencies, run `sst install` (which writes SST's type definitions), then `tsc`.
 * Slower than the unit tests and needs the network (npm and SST's provider plugins), but no
 * cloud credentials, so it is a separate check. Run: `bun run --filter=@ezzo-low/sync check:fresh`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sample } from "@ezzo-low/graph/sample";
import { projectFiles } from "../src";

const dir = mkdtempSync(join(tmpdir(), "ezzo-fresh-"));
for (const [path, contents] of Object.entries(projectFiles(sample))) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), contents);
}

function run(label: string, command: string, args: string[]): void {
  try {
    execFileSync(command, args, { cwd: dir, stdio: "pipe", encoding: "utf8" });
    console.log(`ok   ${label}`);
  } catch (error) {
    const out = error as { stdout?: string; stderr?: string };
    console.error(`FAIL ${label}\n${`${out.stdout ?? ""}${out.stderr ?? ""}`.slice(0, 2000)}`);
    rmSync(dir, { recursive: true, force: true });
    process.exit(1);
  }
}

run("bun install", "bun", ["install"]);
// Without this step tsc fails with "Cannot find name 'sst'": the type files do not exist yet.
run("sst install", "bunx", ["sst", "install"]);
run("tsc --noEmit", "bunx", ["tsc", "--noEmit"]);
rmSync(dir, { recursive: true, force: true });
console.log("a freshly generated project typechecks");
