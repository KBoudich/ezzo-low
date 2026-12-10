import type { Files } from "@ezzo-low/graph";

/** Keep the previous object when a live draft event carries the same files, so the screen does not redraw. */
export function keepDraft(prev: Files | undefined, next: Files): Files {
  if (!prev) return next;
  const keys = Object.keys(next);
  const same = keys.length === Object.keys(prev).length && keys.every((k) => prev[k] === next[k]);
  return same ? prev : next;
}
