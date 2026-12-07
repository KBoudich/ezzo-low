import type { SecurityFinding } from "@ezzo-low/catalog";
import type { Graph, SecurityWaiver } from "@ezzo-low/graph";

export const WAIVER_LABELS: Record<SecurityWaiver["category"], string> = {
  "webhook-signed": "Webhook that verifies a signature",
  "health-check": "Health check",
  "oauth-callback": "Sign-in callback",
  "public-read": "Public read-only content",
  other: "Other",
};

/**
 * A person accepts one finding on purpose. Only the designer's panel calls this: the assistant's operations have no way
 * to write a waiver. A blank reason is refused, so a waiver always says why.
 */
export function addWaiver(
  g: Graph,
  finding: Pick<SecurityFinding, "target" | "code" | "about">,
  category: SecurityWaiver["category"],
  reason: string,
): Graph {
  const text = reason.trim();
  if (!text) return g;
  const rest = (g.security?.waivers ?? []).filter(
    (w) => !(w.target === finding.target && w.code === finding.code),
  );
  return {
    ...g,
    security: {
      waivers: [
        ...rest,
        {
          target: finding.target,
          code: finding.code,
          about: finding.about,
          category,
          reason: text,
        },
      ],
    },
  };
}

/** Takes a waiver back. The section goes when none is left, so a stack that never used it stays as it was. */
export function removeWaiver(g: Graph, finding: Pick<SecurityFinding, "target" | "code">): Graph {
  const left = (g.security?.waivers ?? []).filter(
    (w) => !(w.target === finding.target && w.code === finding.code),
  );
  if (left.length > 0) return { ...g, security: { waivers: left } };
  const { security: _drop, ...rest } = g;
  return rest;
}

export const waiverFor = (g: Graph, f: Pick<SecurityFinding, "target" | "code">) =>
  g.security?.waivers.find((w) => w.target === f.target && w.code === f.code);
