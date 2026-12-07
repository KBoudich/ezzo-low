import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fixAllSecurityFindings, securityFindings } from "@ezzo-low/catalog";
import { SECURITY_SCRIPT_FILE } from "@ezzo-low/deploy";
import type { Graph } from "@ezzo-low/graph";
import { sample } from "@ezzo-low/graph/sample";
import { emitFile, INFRA_FILE } from "@ezzo-low/sync";
import { repositoryFiles } from "../src/app";
import { SECURITY_LOCK_FILE } from "../src/security-ci";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ezzo-ci-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const secured = (): Graph => fixAllSecurityFindings(sample, securityFindings(sample));

async function checkout(
  graph: Graph,
  edit?: (files: Record<string, string>) => void,
  userFiles: Record<string, string> = {},
) {
  const files = repositoryFiles(graph, emitFile(graph), userFiles, "main");
  edit?.(files);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

/** Runs the script exactly as the workflow does: node, from the repository root. */
async function runCheck() {
  const proc = Bun.spawn(["node", SECURITY_SCRIPT_FILE], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = await new Response(proc.stdout).text();
  return { code: await proc.exited, out };
}

describe("the security check a repository runs in CI", () => {
  test("passes for a stack whose routes are signed in", async () => {
    await checkout(secured());
    const r = await runCheck();
    expect(r.out).toContain("Security check passed");
    expect(r.code).toBe(0);
  });

  test("refuses a stack with an open route and says what to do", async () => {
    await checkout(sample);
    const r = await runCheck();
    expect(r.code).toBe(1);
    expect(r.out).toContain("route-unauthenticated");
    expect(r.out).toContain("Not deployed");
  });

  test("passes when a person accepted the finding on purpose", async () => {
    const waivers = securityFindings(sample).map((f) => ({
      target: f.target,
      code: f.code,
      about: f.about,
      category: "health-check" as const,
      reason: "probe",
    }));
    await checkout({ ...sample, security: { waivers } });
    expect((await runCheck()).code).toBe(0);
  });

  test("refuses code that was edited after the designer checked it", async () => {
    await checkout(secured(), (files) => {
      files[INFRA_FILE] =
        `${files[INFRA_FILE]}\nnew sst.aws.Function("Open", { handler: "h", url: true });\n`;
    });
    const r = await runCheck();
    expect(r.code).toBe(1);
    expect(r.out).toContain("Changed outside ezzo-low");
  });

  test("refuses a graph file that was edited to hide a finding", async () => {
    await checkout(sample, (files) => {
      const lock = files[SECURITY_LOCK_FILE];
      files["lowcode/app.graph.json"] = files["lowcode/app.graph.json"]!.replace(
        "POST /orders",
        "GET /x",
      );
      files[SECURITY_LOCK_FILE] = lock!;
    });
    expect((await runCheck()).code).toBe(1);
  });

  test("refuses when the lock is missing", async () => {
    await checkout(secured(), (files) => {
      delete files[SECURITY_LOCK_FILE];
    });
    const r = await runCheck();
    expect(r.code).toBe(1);
    expect(r.out).toContain("Security check missing");
  });

  test("refuses a change to sst.config.ts alone", async () => {
    await checkout(secured(), (files) => {
      files["sst.config.ts"] = `${files["sst.config.ts"]}\n// run() now also builds something\n`;
    });
    const r = await runCheck();
    expect(r.code).toBe(1);
    expect(r.out).toContain("sst.config.ts");
  });

  test("refuses a file added under infra/ after the check, and one the lock names that is gone", async () => {
    await checkout(secured(), undefined, { "infra/extra.ts": "export const x = 1;" });
    expect((await runCheck()).code).toBe(0);
    await writeFile(join(dir, "infra/other.ts"), "export const y = 1;");
    const added = await runCheck();
    expect(added.code).toBe(1);
    expect(added.out).toContain("infra/other.ts");
    await rm(join(dir, "infra/other.ts"));
    await rm(join(dir, "infra/extra.ts"));
    expect((await runCheck()).code).toBe(1);
  });

  test("an infra/ file that builds an open resource is refused even though the designer locked it", async () => {
    const open = 'new sst.aws.Function("Open", { handler: "h", url: true });\n';
    await checkout(secured(), undefined, { "infra/extra.ts": open });
    const r = await runCheck();
    expect(r.code).toBe(1);
    expect(r.out).toContain("unverifiable-exposure");
  });

  test("line endings do not decide the hash: a CRLF checkout still passes", async () => {
    await checkout(secured());
    for (const path of [INFRA_FILE, "lowcode/app.graph.json", "sst.config.ts"]) {
      const text = await Bun.file(join(dir, path)).text();
      await writeFile(join(dir, path), text.replace(/\n/g, "\r\n"));
    }
    expect((await runCheck()).code).toBe(0);
  });

  test("fails closed on a malformed lock or graph", async () => {
    await checkout(secured(), (files) => {
      files[SECURITY_LOCK_FILE] = "{ not json";
    });
    expect((await runCheck()).code).toBe(1);
    await checkout(secured());
    await writeFile(join(dir, "lowcode/app.graph.json"), "{ not json");
    expect((await runCheck()).code).toBe(1);
  });

  test("an outdated lock says so, and a missing infra/ is an error annotation, not a crash", async () => {
    await checkout(secured(), (files) => {
      files[SECURITY_LOCK_FILE] = JSON.stringify({ version: 1, code: "x", graph: "y" });
    });
    const old = await runCheck();
    expect(old.code).toBe(1);
    expect(old.out).toContain("older ezzo-low");
    await checkout(secured());
    await rm(join(dir, "infra"), { recursive: true });
    const missing = await runCheck();
    expect(missing.code).toBe(1);
    expect(missing.out).toContain("::error");
  });

  test("a nested file, a dotfile and a non-TypeScript file under infra/ are all part of the lock", async () => {
    await checkout(secured(), undefined, {
      "infra/sub/deep.ts": "export const a = 1;",
      "infra/.hidden": "x",
      "infra/data.json": "{}",
    });
    expect((await runCheck()).code).toBe(0);
    await writeFile(join(dir, "infra/data.json"), '{"changed":true}');
    expect((await runCheck()).out).toContain("infra/data.json");
  });

  test("the workflow runs it before installing, and only for a deploy", () => {
    const yaml = repositoryFiles(sample, emitFile(sample), {}, "main")[
      ".github/workflows/deploy.yml"
    ]!;
    const at = yaml.indexOf("name: Check security");
    expect(at).toBeGreaterThan(0);
    expect(yaml.slice(at, at + 200)).toContain("steps.context.outputs.action == 'deploy'");
    expect(at).toBeLessThan(yaml.indexOf("name: Install dependencies"));
  });
});
