/** Self-heal: after an accepted proposal the preview may show errors; the assistant gets a bounded number of tries. */

import { HEAL_ROUNDS } from "@ezzo-low/ai";

// The fix request and its round limit live in @ezzo-low/ai, so frontend-eval sends the same text.
export { HEAL_ROUNDS, healMessage } from "@ezzo-low/ai";

/** How long the preview must stay unchanged (files and errors) before it counts as settled. */
export const HEAL_QUIET_MS = 3000;
/** A dev server in a WebContainer rebuilds more slowly than the in-page bundler, so it gets a longer quiet time. */
export const HEAL_QUIET_NODE_MS = 10000;
export const healQuietMs = (preview: "node" | "bundler" | string): number =>
  preview === "node" ? HEAL_QUIET_NODE_MS : HEAL_QUIET_MS;

/** The same set of errors, whatever their order or repeats. */
// Digits are dropped: a page that prints a counter or a random number in its error must not look like a new error each round.
export const errorSignature = (errors: string[]): string =>
  [...new Set(errors.map((e) => e.trim().replace(/\d+/g, "#")))].sort().join("\n");

export type HealStep =
  | { action: "fix"; round: number }
  | { action: "stop"; why: "clean" | "limit" | "same" };

/**
 * Decide after the preview has settled.
 * `round` is how many fixes were already accepted for this chain (0 after the person's own proposal),
 * `last` the errors the latest fix was asked to cure.
 */
export function nextHeal(s: { round: number; errors: string[]; last?: string }): HealStep {
  if (s.errors.length === 0) return { action: "stop", why: "clean" };
  if (s.round >= HEAL_ROUNDS) return { action: "stop", why: "limit" };
  if (s.last !== undefined && errorSignature(s.errors) === s.last)
    return { action: "stop", why: "same" };
  return { action: "fix", round: s.round + 1 };
}
