/**
 * Typechecks the code generated for the sample graph against SST's real types.
 * Slower than unit tests and needs SST's platform sources (`bun run catalog:extract`
 * installs them), so it is a separate check.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sample } from "@ezzo-low/graph/sample";
import { projectFiles } from "../src";

const sstProject = join(import.meta.dir, "../../catalog/sst-project");
if (!existsSync(join(sstProject, ".sst/platform"))) {
  console.error("SST platform sources are missing. Run `bun run catalog:extract` first.");
  process.exit(1);
}
const dir = join(sstProject, "generated-check");
rmSync(dir, { recursive: true, force: true });
const files = projectFiles(sample);
for (const [path, contents] of Object.entries(files)) {
  if (!path.startsWith("infra/") && !path.startsWith("packages/")) continue;
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), contents);
}
writeFileSync(
  join(dir, "tsconfig.json"),
  JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    },
    include: ["../sst.config.ts", "infra", "packages"],
  }),
);
// SST's own sources are pulled in through its type references and may not typecheck cleanly
// under our TypeScript version. Only errors in the generated files count.
let output = "";
try {
  execFileSync("bunx", ["tsc", "-p", dir], { cwd: sstProject, encoding: "utf8", stdio: "pipe" });
} catch (err) {
  output = String((err as { stdout?: string }).stdout ?? err);
}
rmSync(dir, { recursive: true, force: true });
const ours = output.split("\n").filter((line) => line.includes("generated-check/"));
if (ours.length) {
  console.error(ours.join("\n"));
  process.exit(1);
}
console.log("generated SST code typechecks");
