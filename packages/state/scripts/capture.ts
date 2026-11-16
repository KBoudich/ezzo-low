import { readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

if (!Bun.argv.includes("--yes"))
  throw new Error("Refusing to run SST capture without explicit --yes");
const root = path.resolve(import.meta.dir, "..");
const app = path.join(root, "fixtures-app");
const fixtures = path.join(root, "test/fixtures");
// Where SST keeps its own downloaded files; it appears in logs and must not leak into fixtures.
// Built from the home directory so no username is written into this repository.
const sstInstallDir = path.join(homedir(), "Library", "Application Support", "sst");
const configPath = path.join(app, "sst.config.ts");
let config = await readFile(configPath, "utf8");
if (!/name:\s*"ezzo-state-fixture"/.test(config) || !/home:\s*"local"/.test(config))
  throw new Error(
    "Fixture assertion failed: capture is restricted to ezzo-state-fixture with home: local",
  );
const original = config;
let removed = false;

async function run(
  args: string[],
  name: string,
  extraEnv: Record<string, string> = {},
  allowFailure = false,
): Promise<number> {
  const proc = Bun.spawn(["bunx", "--package", "sst@4.17.2", "sst", ...args], {
    cwd: app,
    env: { ...process.env, ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  let finished = false;
  let eventLogText: string | undefined;
  let eventLogId: string | undefined;
  const eventLogWatcher = (async () => {
    const sstLog = path.join(app, ".sst/log/sst.log");
    while (!finished) {
      const diagnostics = await readFile(sstLog, "utf8").catch(() => "");
      const eventPath = /--event-log ([^\s"\\]+)/.exec(diagnostics)?.[1];
      if (eventPath) {
        eventLogId = /\/([a-f0-9]{24})\/eventlog\.json$/.exec(eventPath)?.[1] ?? eventLogId;
        eventLogText = await readFile(eventPath, "utf8").catch(() => eventLogText);
      }
      await Bun.sleep(40);
    }
    const diagnostics = await readFile(sstLog, "utf8").catch(() => "");
    const eventPath = /--event-log ([^\s"\\]+)/.exec(diagnostics)?.[1];
    if (eventPath) {
      eventLogId = /\/([a-f0-9]{24})\/eventlog\.json$/.exec(eventPath)?.[1] ?? eventLogId;
      eventLogText = await readFile(eventPath, "utf8").catch(() => eventLogText);
    }
  })();
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  finished = true;
  await eventLogWatcher;
  const output = stdout + stderr;
  const sanitized = output
    .replaceAll(app, "[fixture-app]")
    .replaceAll(sstInstallDir, "[sst-install]")
    .replace(/[ \t]+\n/g, "\n")
    .trimEnd();
  await writeFile(path.join(fixtures, name), `${sanitized}\n`);
  if (eventLogText) {
    const prefix = name.replace(/-pulumi\.log$/, "");
    if (!eventLogId)
      throw new Error(`sst.log exposed an event log without an update ID for ${name}`);
    const eventFile = `${prefix}--${eventLogId}.ndjson`;
    const eventSanitized = eventLogText
      .replaceAll(app, "[fixture-app]")
      .replaceAll(sstInstallDir, "[sst-install]");
    await writeFile(path.join(fixtures, eventFile), eventSanitized);
  }
  if (code !== 0 && !allowFailure)
    throw new Error(`SST command failed (${code}): ${args.join(" ")}`);
  return code;
}

async function sanitizeSnapshot(source: string, target: string): Promise<unknown> {
  const raw = JSON.parse(await readFile(path.join(fixtures, source), "utf8")) as Record<
    string,
    unknown
  >;
  const clean = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "sourcePosition" && key !== "stackTrace")
        .map(([key, entry]) => [key, clean(entry)]),
    );
  };
  const result = clean(raw);
  await writeFile(path.join(fixtures, target), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

try {
  await run(["deploy", "--stage", "fixture"], "deploy-pulumi.log");
  await run(["refresh", "--stage", "fixture"], "refresh-pulumi.log");
  config = config.replace("length: 10,", "length: 9,");
  await writeFile(configPath, config);
  await run(["deploy", "--stage", "fixture"], "changed-deploy-pulumi.log");
  const exportCode = await run(["state", "export", "--stage", "fixture"], "state-export.raw.json");
  if (exportCode !== 0) throw new Error("Unable to export successful fixture state");
  const snapshot = (await sanitizeSnapshot("state-export.raw.json", "state-snapshot.json")) as {
    latest: { resources: { type: string; outputs?: Record<string, unknown> }[] };
  };
  await unlink(path.join(fixtures, "state-export.raw.json"));
  const stack = snapshot.latest.resources.find(
    (resource) => resource.type === "pulumi:pulumi:Stack",
  );
  await writeFile(
    path.join(fixtures, "outputs.json"),
    `${JSON.stringify(stack?.outputs ?? {}, null, 2)}\n`,
  );
  await run(
    ["deploy", "--stage", "fixture"],
    "failed-deploy-pulumi.log",
    { FIXTURE_FAIL: "1" },
    true,
  );
  await run(["state", "export", "--stage", "fixture"], "failed-state-export.raw.json", {}, true);
  try {
    await sanitizeSnapshot("failed-state-export.raw.json", "failed-state-snapshot.json");
    await unlink(path.join(fixtures, "failed-state-export.raw.json"));
  } catch {
    /* A failed update may leave no exportable snapshot; retain its command output. */
  }
  await run(["remove", "--stage", "fixture"], "remove-pulumi.log", {}, true);
  removed = true;
  await run(["state", "export", "--stage", "fixture"], "removed-state-export.txt", {}, true);
} finally {
  await writeFile(configPath, original);
  if (!removed) {
    try {
      await run(["remove", "--stage", "fixture"], "remove-pulumi.log", {}, true);
    } catch {
      // Preserve the original capture error; the cleanup command's result remains in its log.
    }
  }
}
