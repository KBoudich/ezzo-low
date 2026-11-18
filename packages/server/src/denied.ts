/** One AWS action a deploy was refused, as AWS's own message names it. */
export type DeniedAction = {
  /** For example `s3:CreateBucket`. */
  action: string;
  resource?: string;
  /** Why AWS refused: the role's permissions, or the permissions boundary, or an organisation policy. */
  because?: "role" | "boundary" | "organisation";
};

const MAX_LOG_CHARS = 2 * 1024 * 1024;
const MAX_DENIED = 15;
// "User: arn:... is not authorized to perform: s3:CreateBucket on resource: arn:aws:s3:::name because ..."
const DENIED =
  /is not authorized to perform:\s*([a-z0-9-]{2,40}:[A-Za-z0-9*]{1,60})(?:\s+on resource:\s*"?([^\s"]{1,300})"?)?([^\n]{0,200})/g;
// Terminal colour codes: ESC, "[", digits and semicolons, "m". Built from a string so the escape is explicit.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/**
 * Reads the AWS actions a failed deploy was refused out of its log. This is how a scoped role is tuned:
 * the panel shows exactly what was denied instead of a generic failure. Only the action, the resource name
 * and the reason are kept; nothing else from the log is stored.
 */
export function deniedActionsFrom(log: string): DeniedAction[] {
  const text = log.slice(0, MAX_LOG_CHARS).replace(ANSI, "");
  const found = new Map<string, DeniedAction>();
  for (const match of text.matchAll(DENIED)) {
    const [, action, resource, rest = ""] = match;
    if (!action) continue;
    const because = /permissions boundary/i.test(rest)
      ? "boundary"
      : /service control policy|resource control policy/i.test(rest)
        ? "organisation"
        : /identity-based policy|no .* policy allows/i.test(rest)
          ? "role"
          : undefined;
    const key = `${action}|${resource ?? ""}`;
    if (!found.has(key))
      found.set(key, {
        action,
        ...(resource ? { resource } : {}),
        ...(because ? { because } : {}),
      });
    if (found.size >= MAX_DENIED) break;
  }
  return [...found.values()];
}
