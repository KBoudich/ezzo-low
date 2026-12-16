#!/usr/bin/env bun
import { resolve } from "node:path";
import { connectLocalDirectory } from "./connect";

function arg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}

const stackId = arg("--stack");
const projectDir = resolve(arg("--dir") ?? process.cwd());
const controlPlaneUrl = arg("--url") ?? process.env.EZZO_CLOUD_URL ?? "http://127.0.0.1:8787";
const branch = arg("--branch") ?? "main";
const apiKey = arg("--token") ?? process.env.EZZO_API_KEY;

if (!stackId) {
  console.error(
    "Usage: ezzo-connect --stack <stackId> [--dir <path>] [--url <controlPlaneUrl>] [--branch main|proposal:<id>] [--token <apiKey>]",
  );
  process.exit(1);
}

const bridge = await connectLocalDirectory({
  projectDir,
  controlPlaneUrl,
  stackId,
  branch,
  ...(apiKey ? { headers: { authorization: `Bearer ${apiKey}` } } : {}),
  onLog: (line) => console.log(line),
});

console.log(`Connected ${projectDir} <-> ${controlPlaneUrl} (stack=${stackId}, branch=${branch})`);
process.on("SIGINT", () => {
  bridge.stop();
  process.exit(0);
});
