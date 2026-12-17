#!/usr/bin/env bun
/**
 * Open-Core & OSS Licensing Guardrail.
 *
 * Verifies five invariants on every PR:
 *  1. Every workspace under `packages/*` declares `"license": "MIT"`.
 *  2. Every workspace under `ee/*` declares `"license": "LicenseRef-ELv2"`.
 *  3. No source or test file under `packages/*` imports from `ee/*` or `@ezzo-low/ee-*`.
 *  4. No workspace or source file under `ee/*` depends on or imports StackBlitz WebContainers.
 *  5. No tracked source/config/doc file contains hardcoded `/Users/<name>/` local paths.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const errors: string[] = [];

function checkWorkspaceLicenses(dir: "packages" | "ee", expectedLicense: string) {
  for (const entry of readdirSync(join(root, dir))) {
    const pkgPath = join(root, dir, entry, "package.json");
    try {
      if (!statSync(pkgPath).isFile()) continue;
    } catch {
      continue;
    }
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      name?: string;
      license?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    if (pkg.license !== expectedLicense) {
      errors.push(
        `${dir}/${entry}/package.json: expected license "${expectedLicense}", found "${pkg.license ?? "<missing>"}"`,
      );
    }
    if (dir === "packages") {
      for (const dep of [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ]) {
        if (dep.startsWith("@ezzo-low/ee-")) {
          errors.push(
            `${dir}/${entry}/package.json: MIT package must not depend on EE package "${dep}"`,
          );
        }
      }
    }
    if (dir === "ee") {
      for (const dep of [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ]) {
        if (dep === "@webcontainer/api") {
          errors.push(
            `${dir}/${entry}/package.json: commercial EE package must not depend on "${dep}"`,
          );
        }
      }
    }
  }
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === ".wrangler" || entry === ".git") {
      continue;
    }
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, out);
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

checkWorkspaceLicenses("packages", "MIT");
checkWorkspaceLicenses("ee", "LicenseRef-ELv2");

const eeImportPattern = /\bfrom\s+["'](@ezzo-low\/ee-|(?:\.\.\/)+ee\/)/;
for (const file of walkFiles(join(root, "packages"))) {
  const content = readFileSync(file, "utf8");
  if (eeImportPattern.test(content)) {
    errors.push(`${file.slice(root.length + 1)}: MIT package imports from ee/*`);
  }
}

const webcontainerImportPattern =
  /(?:\bfrom\s+|import\s*\(\s*)["'](@webcontainer\/api|@ezzo-low\/preview\/webcontainer)["']/;
for (const file of walkFiles(join(root, "ee"))) {
  const content = readFileSync(file, "utf8");
  if (webcontainerImportPattern.test(content)) {
    errors.push(
      `${file.slice(root.length + 1)}: EE commercial package must not import StackBlitz WebContainer`,
    );
  }
}

// Check tracked files via `git grep` for hardcoded macOS local home paths
const proc = Bun.spawnSync(
  ["git", "grep", "-n", "-E", "/Users/[A-Za-z0-9._-]+/", "--", ":!bun.lock", ":!*.lock"],
  { cwd: root, stdout: "pipe", stderr: "pipe" },
);
if (proc.exitCode === 0) {
  const lines = proc.stdout.toString().trim().split("\n").filter(Boolean);
  for (const line of lines) {
    if (line.startsWith("scripts/check-oss-boundary.ts:")) continue;
    errors.push(`Hardcoded local home path found: ${line}`);
  }
}

if (errors.length > 0) {
  console.error("FAIL: Open-core / OSS boundary check failed:\n");
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log("PASS: Open-core boundary, package licenses, and path hygiene verified.");
