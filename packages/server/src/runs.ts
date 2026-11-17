import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEV_STAGE } from "./config";
import type { Runner, Spawned, Stream } from "./runner";
import { StackError, type StackStore } from "./stacks";

export type RunKind = "prepare" | "diff" | "deploy" | "remove" | "state";
export type RunStatus = "running" | "succeeded" | "failed" | "cancelled";
export type RunSummary = {
  id: string;
  stackId: string;
  kind: RunKind;
  status: RunStatus;
  startedAt: string;
  endedAt?: string;
  exitCode?: number;
  profile?: string;
};

export const RUN_ID = /^[a-z0-9]+-[0-9a-f]{8}$/;
/** What a finished `state` run captured: the raw output of `sst state export`. */
export type Finished = { summary: RunSummary; stdout: string };

const MAX_LINES = 20_000;
const MAX_CAPTURE_BYTES = 20 * 1024 * 1024;
const KILL_GRACE_MS = 10_000;

/** Removes terminal colour and cursor codes, and keeps only the last redraw of a progress line. */
export function cleanLine(raw: string): string {
  const lastRedraw = raw.split("\r").pop() ?? "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI escape codes is the point
  return lastRedraw.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").trimEnd();
}

type Step = { cmd: string[]; capture?: boolean };

/**
 * The commands behind each kind of run. The SST binary comes from the stack's own install, so a run
 * never downloads a different SST than the project pins. Install steps are added when it is missing.
 */
export function stepsFor(kind: RunKind, projectDir: string): Step[] {
  const sst = join(projectDir, "node_modules", ".bin", "sst");
  const install: Step[] = [{ cmd: ["bun", "install"] }, { cmd: [sst, "install"] }];
  const ready = existsSync(sst) && existsSync(join(projectDir, ".sst", "platform"));
  const prepare = ready ? [] : install;
  switch (kind) {
    case "prepare":
      return install;
    case "diff":
      return [...prepare, { cmd: [sst, "diff", "--stage", DEV_STAGE] }];
    case "deploy":
      return [...prepare, { cmd: [sst, "deploy", "--stage", DEV_STAGE] }];
    case "remove":
      return [...prepare, { cmd: [sst, "remove", "--stage", DEV_STAGE] }];
    case "state":
      return [...prepare, { cmd: [sst, "state", "export", "--stage", DEV_STAGE], capture: true }];
  }
}

type Live = {
  summary: RunSummary;
  lines: string[];
  listeners: Set<(event: { line?: string; summary?: RunSummary }) => void>;
  child?: Spawned;
  cancelled: boolean;
};

export function createRunManager(options: {
  runner: Runner;
  store: StackStore;
  homeDir: string;
  /** Called when any run ends, after its summary is saved. Used to refresh the deployed state. */
  onFinished?: (finished: Finished) => void | Promise<void>;
}) {
  const live = new Map<string, Live>();
  const activeByStack = new Map<string, string>();
  const runsDir = (stackId: string) => join(options.homeDir, "stacks", stackId, "runs");

  async function save(run: Live): Promise<void> {
    const dir = runsDir(run.summary.stackId);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, `${run.summary.id}.json`),
      `${JSON.stringify(run.summary, null, 2)}\n`,
    );
    await writeFile(join(dir, `${run.summary.id}.log`), `${run.lines.join("\n")}\n`);
  }

  function push(run: Live, line: string): void {
    if (run.lines.length >= MAX_LINES) {
      if (run.lines.length === MAX_LINES)
        run.lines.push("[ezzo-low] log limit reached; further output is not kept");
      return;
    }
    run.lines.push(line);
    for (const listener of run.listeners) listener({ line });
  }

  async function execute(
    run: Live,
    steps: Step[],
    env: Record<string, string>,
    cwd: string,
  ): Promise<string> {
    let captured = "";
    for (const step of steps) {
      if (run.cancelled) break;
      const name = step.cmd[0]?.endsWith("/sst")
        ? `sst ${step.cmd.slice(1).join(" ")}`
        : step.cmd.join(" ");
      push(run, `$ ${name}`);
      const chunks: string[] = [];
      let bytes = 0;
      run.child = options.runner.start(step.cmd, { cwd, env }, (raw: string, stream: Stream) => {
        if (step.capture && stream === "stdout") {
          // The captured text is data for us (JSON), not something to show line by line.
          if (bytes < MAX_CAPTURE_BYTES) chunks.push(raw);
          bytes += raw.length + 1;
          return;
        }
        const line = cleanLine(raw);
        if (line) push(run, line);
      });
      const code = await run.child.exited;
      if (step.capture) captured = chunks.join("\n");
      if (run.cancelled) break;
      if (code !== 0) {
        push(run, `[ezzo-low] ${name} exited with code ${code}`);
        run.summary.exitCode = code;
        return captured;
      }
    }
    run.summary.exitCode = run.cancelled ? undefined : 0;
    return captured;
  }

  return {
    /** Starts a run in the background. Only one run per stack at a time. */
    async start(input: {
      stackId: string;
      kind: RunKind;
      profile?: string;
      region: string;
    }): Promise<RunSummary> {
      // Reading the stack proves it exists before anything is spawned.
      await options.store.read(input.stackId);
      if (activeByStack.has(input.stackId))
        throw new StackError("Another run is still in progress for this stack", 409);
      const id = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
      const summary: RunSummary = {
        id,
        stackId: input.stackId,
        kind: input.kind,
        status: "running",
        startedAt: new Date().toISOString(),
        ...(input.profile ? { profile: input.profile } : {}),
      };
      const run: Live = { summary, lines: [], listeners: new Set(), cancelled: false };
      live.set(id, run);
      activeByStack.set(input.stackId, id);

      const cwd = options.store.projectDir(input.stackId);
      const env: Record<string, string> = {
        AWS_PAGER: "",
        AWS_REGION: input.region,
        SST_TELEMETRY_DISABLED: "1",
      };
      if (input.profile) env.AWS_PROFILE = input.profile;
      push(
        run,
        `[ezzo-low] ${input.kind} stage=${DEV_STAGE} region=${input.region}${input.profile ? ` profile=${input.profile}` : ""}`,
      );

      void (async () => {
        let stdout = "";
        try {
          stdout = await execute(run, stepsFor(input.kind, cwd), env, cwd);
          summary.status = run.cancelled
            ? "cancelled"
            : summary.exitCode === 0
              ? "succeeded"
              : "failed";
        } catch (error) {
          push(run, `[ezzo-low] ${(error as Error).message}`);
          summary.status = "failed";
        }
        summary.endedAt = new Date().toISOString();
        activeByStack.delete(input.stackId);
        try {
          await save(run);
        } catch {
          // Losing the saved log is not worth failing the run over.
        }
        for (const listener of run.listeners) listener({ summary });
        try {
          await options.onFinished?.({ summary, stdout });
        } catch {
          // A failed follow-up must not change this run's result.
        }
      })();
      return summary;
    },

    /** Synchronous view of a live run, so a caller can read the backlog and subscribe in one step without missing a line. */
    peek(runId: string): { summary: RunSummary; lines: string[] } | undefined {
      const run = live.get(runId);
      return run ? { summary: run.summary, lines: [...run.lines] } : undefined;
    },

    /** The summary and every line so far, for a run that is live or was saved earlier. */
    async get(runId: string): Promise<{ summary: RunSummary; lines: string[] } | undefined> {
      const running = live.get(runId);
      if (running) return { summary: running.summary, lines: running.lines };
      if (!RUN_ID.test(runId)) return undefined;
      for (const stackId of await readdir(join(options.homeDir, "stacks")).catch(() => [])) {
        try {
          const dir = runsDir(stackId);
          const summary = JSON.parse(
            await readFile(join(dir, `${runId}.json`), "utf8"),
          ) as RunSummary;
          const log = await readFile(join(dir, `${runId}.log`), "utf8").catch(() => "");
          return { summary, lines: log ? log.replace(/\n$/, "").split("\n") : [] };
        } catch {
          // Not in this stack's folder; try the next.
        }
      }
      return undefined;
    },

    async list(stackId: string, limit = 20): Promise<RunSummary[]> {
      const dir = runsDir(stackId);
      const names = (await readdir(dir).catch(() => []))
        .filter((n) => n.endsWith(".json"))
        .sort()
        .reverse();
      const summaries: RunSummary[] = [];
      for (const name of names.slice(0, limit)) {
        const running = live.get(name.replace(/\.json$/, ""));
        if (running) summaries.push(running.summary);
        else summaries.push(JSON.parse(await readFile(join(dir, name), "utf8")) as RunSummary);
      }
      const activeId = activeByStack.get(stackId);
      const active = activeId ? live.get(activeId)?.summary : undefined;
      if (active && !summaries.some((s) => s.id === active.id)) summaries.unshift(active);
      return summaries;
    },

    /** Calls `listener` for each new line and once more with the final summary. Returns an unsubscribe function. */
    subscribe(
      runId: string,
      listener: (event: { line?: string; summary?: RunSummary }) => void,
    ): (() => void) | undefined {
      const run = live.get(runId);
      if (!run) return undefined;
      run.listeners.add(listener);
      return () => run.listeners.delete(listener);
    },

    /** Asks the process to stop; if it ignores that for ten seconds it is killed. */
    cancel(runId: string): boolean {
      const run = live.get(runId);
      if (run?.summary.status !== "running") return false;
      run.cancelled = true;
      push(run, "[ezzo-low] cancelling…");
      run.child?.kill("SIGINT");
      const timer = setTimeout(() => run.child?.kill("SIGKILL"), KILL_GRACE_MS);
      timer.unref?.();
      return true;
    },

    /** Stops every running process. Called when the server exits so nothing is left running unattended. */
    shutdown(): void {
      for (const run of live.values()) {
        if (run.summary.status === "running") {
          run.cancelled = true;
          run.child?.kill("SIGINT");
        }
      }
    },

    hasActiveRun: (stackId: string) => activeByStack.has(stackId),
  };
}

export type RunManager = ReturnType<typeof createRunManager>;
