/** How long a task has been running, for people to read: "7s", "1m 05s". Never rounds up into a longer time. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, "0")}s`;
}

/** A counter appears only once a wait is long enough to be noticed. */
export const SHOW_ELAPSED_AFTER_MS = 2000;
