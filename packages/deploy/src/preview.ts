import { STAGE_MAX_LENGTH, validateStage } from "./stage";

/** Prefix of every stage the designer's "Test in cloud" button deploys. */
export const PREVIEW_PREFIX = "preview-";
/** How long a preview may stay deployed before it is removed. */
export const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
/** A remove that failed is retried no sooner than this. */
export const PREVIEW_REMOVE_RETRY_MS = 30 * 60 * 1000;
/** After this many failed removes in a row, automatic removal stops and a person has to look. */
export const PREVIEW_MAX_REMOVE_TRIES = 5;

/**
 * The stage name for one person's preview: `preview-` plus their GitHub login, cut down to what a
 * stage name allows. A login that sanitises to nothing falls back to "me". Never throws.
 */
export function previewStage(login: string): string {
  const room = STAGE_MAX_LENGTH - PREVIEW_PREFIX.length;
  const suffix = login
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, room)
    .replace(/-+$/g, "");
  return validateStage(`${PREVIEW_PREFIX}${suffix || "me"}`);
}

/** True for stages this feature owns. Anything else (`production`, `dev`, `pr-12`) is never auto-removed. */
export const isPreviewStage = (stage: string): boolean =>
  stage.startsWith(PREVIEW_PREFIX) && stage.length > PREVIEW_PREFIX.length;

/** Whether a preview deployed at `startedAt` (ISO) is past its time limit. An unreadable date counts as expired. */
export function isPreviewExpired(
  startedAt: string,
  now: number = Date.now(),
  ttlMs: number = PREVIEW_TTL_MS,
): boolean {
  const started = Date.parse(startedAt);
  return Number.isNaN(started) || now - started >= ttlMs;
}
