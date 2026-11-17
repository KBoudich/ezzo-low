/** Where a line of process output came from. */
export type Stream = "stdout" | "stderr";

export type StartOptions = { cwd?: string; env?: Record<string, string | undefined> };

/** A running child process. `exited` resolves with the exit code (or -1 if it could not start). */
export type Spawned = { exited: Promise<number>; kill(signal?: "SIGINT" | "SIGKILL"): void };

/**
 * Starts processes. Everything that runs a command goes through this, so tests substitute a fake
 * and the server never needs a real `sst` or `aws` to be tested.
 */
export type Runner = {
  start(
    cmd: string[],
    options: StartOptions,
    onLine: (line: string, stream: Stream) => void,
  ): Spawned;
};

/** Splits a byte stream into lines, passing each complete line (and a final partial one) on. */
async function pumpLines(
  stream: ReadableStream<Uint8Array> | null,
  emit: (line: string) => void,
): Promise<void> {
  if (!stream) return;
  const decoder = new TextDecoder();
  let pending = "";
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    let newline = pending.indexOf("\n");
    while (newline >= 0) {
      emit(pending.slice(0, newline).replace(/\r$/, ""));
      pending = pending.slice(newline + 1);
      newline = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending) emit(pending);
}

/** The real runner, on Bun.spawn. Child processes get no stdin: nothing here is interactive. */
export const bunRunner: Runner = {
  start(cmd, options, onLine) {
    let child: ReturnType<typeof Bun.spawn>;
    try {
      const env = Object.fromEntries(
        Object.entries({ ...process.env, ...options.env }).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      child = Bun.spawn(cmd, {
        cwd: options.cwd,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (error) {
      onLine(`Could not start ${cmd[0]}: ${(error as Error).message}`, "stderr");
      return { exited: Promise.resolve(-1), kill() {} };
    }
    const out = pumpLines(child.stdout as ReadableStream<Uint8Array>, (l) => onLine(l, "stdout"));
    const err = pumpLines(child.stderr as ReadableStream<Uint8Array>, (l) => onLine(l, "stderr"));
    const exited = Promise.all([out, err, child.exited]).then(([, , code]) => code);
    return {
      exited,
      kill(signal = "SIGINT") {
        child.kill(signal);
      },
    };
  },
};

export type ExecResult = { code: number; stdout: string; stderr: string; timedOut: boolean };

/** Runs a short command to completion with a time limit and returns what it printed. */
export function exec(
  runner: Runner,
  cmd: string[],
  options: StartOptions & { timeoutMs?: number } = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    let timedOut = false;
    const child = runner.start(cmd, options, (line, stream) =>
      (stream === "stdout" ? stdout : stderr).push(line),
    );
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs ?? 15_000);
    child.exited.then((code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.join("\n"), stderr: stderr.join("\n"), timedOut });
    });
  });
}
