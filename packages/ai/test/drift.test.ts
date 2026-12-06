import { describe, expect, test } from "bun:test";
import { components } from "@ezzo-low/catalog";
import { CLOUDFLARE_KINDS, DESIGN_KINDS, designSystemPrompt } from "../src/design";
import { cloudflarePlaybook, playbook } from "../src/playbook";
import { CLOUDFLARE_PALETTE, OFFERED, systemPrompt, WIDE } from "../src/prompt";
import { kindHints, visionSystemPrompt } from "../src/vision";

const known = (kind: string) => components.has(kind);
const unknown = (kinds: Iterable<string>) => [...kinds].filter((k) => !known(k));

describe("the lists the models are given only name things the catalog has", () => {
  test("reader hints", () => expect(unknown(Object.keys(kindHints))).toEqual([]));
  test("designer kinds", () => expect(unknown(DESIGN_KINDS)).toEqual([]));
  test("designer Cloudflare kinds", () => {
    expect(unknown(CLOUDFLARE_KINDS)).toEqual([]);
    expect(CLOUDFLARE_KINDS.length).toBeGreaterThan(5);
    const unhinted = CLOUDFLARE_KINDS.filter((k) => !(k in kindHints));
    expect(unhinted, `add a line to kindHints: ${unhinted.join(", ")}`).toEqual([]);
  });
  test("canvas assistant palettes", () =>
    expect(unknown([...OFFERED, ...WIDE, ...CLOUDFLARE_PALETTE])).toEqual([]));

  test("every kind the designer may use says what it is for, so the reader and designer agree", () => {
    const missing = DESIGN_KINDS.filter((k) => !(k in kindHints));
    expect(
      missing,
      `add a line to kindHints in packages/ai/src/vision.ts: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  test("every kind named in the prompts exists", () => {
    const text = [
      playbook,
      cloudflarePlaybook,
      designSystemPrompt(["aws", "cloudflare"]),
      visionSystemPrompt(),
      systemPrompt([...WIDE, ...CLOUDFLARE_PALETTE]),
    ].join("\n");
    const named = new Set(text.match(/\b(?:aws|cloudflare)\.[A-Z][A-Za-z0-9]*\b/g) ?? []);
    expect(unknown(named)).toEqual([]);
  });

  test("a kind the playbook recommends is one the designer is allowed to use", () => {
    const recommended = new Set(playbook.match(/\baws\.[A-Z][A-Za-z0-9]*\b/g) ?? []);
    const blocked = [...recommended].filter((k) => !DESIGN_KINDS.includes(k));
    expect(blocked, `in the playbook but not in DESIGN_KINDS: ${blocked.join(", ")}`).toEqual([]);
  });
});

/**
 * The items a prompt calls unsupported. Anything that is a component, or a prop of one, is not unsupported: it is how
 * the app already builds it (a WAF is the Router's waf option).
 */
export function claimedUnsupported(prompt: string): string[] {
  const claims: string[] = [];
  for (const m of prompt.matchAll(/([^.\n]*?)\b(?:is|are) unsupported/g)) {
    const list = m[1]!.split(":").pop()!;
    claims.push(
      ...list
        .split(/,| and /)
        .map((x) => x.trim())
        .filter(Boolean),
    );
  }
  return claims;
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const exists = (claim: string) => {
  const c = words(claim);
  for (const [kind, e] of components) {
    if (words(kind.split(".")[1] ?? "") === c) return true;
    if (e.props.some((p) => words(p.name) === c)) return true;
  }
  return false;
};

/** Deprecated components still offered, each with the reason it cannot be replaced yet. Remove a line when it is fixed. */
const STILL_OFFERED_DEPRECATED: Record<string, string> = {};

describe("a deprecated component is not offered to the models unless that is a recorded exception", () => {
  test("reader hints, designer kinds and palettes", () => {
    const offered = new Set([
      ...Object.keys(kindHints),
      ...DESIGN_KINDS,
      ...CLOUDFLARE_KINDS,
      ...OFFERED,
      ...WIDE,
      ...CLOUDFLARE_PALETTE,
    ]);
    const bad = [...offered].filter(
      (k) => components.get(k)?.deprecated === true && !(k in STILL_OFFERED_DEPRECATED),
    );
    expect(bad, `deprecated in SST but offered: ${bad.join(", ")}`).toEqual([]);
  });

  test("an exception that is no longer offered or no longer deprecated is removed", () => {
    const offered = new Set([
      ...Object.keys(kindHints),
      ...DESIGN_KINDS,
      ...CLOUDFLARE_KINDS,
      ...OFFERED,
      ...WIDE,
      ...CLOUDFLARE_PALETTE,
    ]);
    for (const k of Object.keys(STILL_OFFERED_DEPRECATED)) {
      expect(offered.has(k), `${k} is no longer offered: delete its exception`).toBe(true);
      expect(
        components.get(k)?.deprecated,
        `${k} is no longer deprecated: delete its exception`,
      ).toBe(true);
    }
  });
});

describe("a prompt never calls unsupported something the app can build", () => {
  test("the detector finds a WAF claim (so the check below is not vacuous)", () => {
    const bad = "A near-neighbour is not a match: WAF, Firehose and Athena are unsupported.";
    expect(claimedUnsupported(bad).filter(exists)).toEqual(["WAF"]);
  });

  test("none of the unsupported claims in the prompts is a component or a prop", () => {
    const text = [playbook, designSystemPrompt(), visionSystemPrompt()].join("\n");
    const claims = claimedUnsupported(text);
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.filter(exists)).toEqual([]);
  });
});
