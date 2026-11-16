import { expect, test } from "bun:test";
import { sstVersion } from "@ezzo-low/catalog";
import { sample } from "@ezzo-low/graph/sample";
import { INFRA_FILE, projectFiles } from "../src";

test("a graph becomes a complete SST project pinned to the catalog's SST version", () => {
  const files = projectFiles(sample);
  expect(Object.keys(files).sort()).toEqual([
    ".gitignore",
    "infra/app.ts",
    "lowcode/app.graph.json",
    "package.json",
    "packages/functions/src/cleanup.ts",
    "packages/functions/src/create-order.ts",
    "packages/functions/src/fulfil.ts",
    "sst.config.ts",
    "tsconfig.json",
  ]);
  expect(JSON.parse(files["package.json"]!).dependencies.sst).toBe(sstVersion);
  expect(files["packages/functions/src/fulfil.ts"]).toContain("export async function handler");
});

test("files the user owns are never overwritten", () => {
  const mine = { "packages/functions/src/fulfil.ts": "// my code", [INFRA_FILE]: "// hand-edited" };
  const files = projectFiles(sample, mine);
  expect(files["packages/functions/src/fulfil.ts"]).toBe("// my code");
  expect(files[INFRA_FILE]).toBe("// hand-edited");
  expect(files["sst.config.ts"]).toContain("$config");
});
