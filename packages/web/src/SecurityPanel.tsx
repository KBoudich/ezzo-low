import {
  blockingFindings,
  fixAllSecurityFindings,
  fixSecurityFinding,
  type SecurityFinding,
  securityFindings,
} from "@ezzo-low/catalog";
import { type Graph, type SecurityWaiver, WAIVER_CATEGORIES } from "@ezzo-low/graph";
import { useId, useMemo, useState } from "react";
import { addWaiver, removeWaiver, WAIVER_LABELS, waiverFor } from "./security";

/**
 * Zero trust, as the person sees it: what answers the internet without proof of who is asking, the cheapest fix for
 * each, and a way to accept one on purpose (with a reason that stays in the stack). A deploy is refused by the server
 * while any are left; this panel is how they are cleared.
 */
const EMPTY_FILES: Record<string, string> = {};

export function SecurityPanel({
  graph,
  files = EMPTY_FILES,
  apply,
}: {
  graph: Graph;
  /** Other project files; those under infra/ run on deploy, so they are checked too. */
  files?: Record<string, string>;
  apply: (g: Graph) => void;
}) {
  const findings = useMemo(() => securityFindings(graph, files), [graph, files]);
  const open = blockingFindings(findings);
  const warnings = findings.filter((f) => f.severity === "warn");
  const blocks = findings.filter((f) => f.severity === "block");
  const fixable = open.filter((f) => fixSecurityFinding(graph, f));
  const [accepting, setAccepting] = useState<string>();

  if (findings.length === 0)
    return (
      <section className="security" aria-label="Security">
        <h4>Security</h4>
        <p className="security-ok">Nothing in this design answers the internet without sign-in.</p>
      </section>
    );

  return (
    <section className="security" aria-label="Security">
      <h4>Security</h4>
      <p className={open.length > 0 ? "security-bad" : "security-ok"} role="status">
        {open.length > 0
          ? `${open.length} to fix before this can be deployed`
          : "Everything exposed is signed in or accepted on purpose"}
      </p>
      {fixable.length > 1 && (
        <button
          type="button"
          className="primary"
          onClick={() => apply(fixAllSecurityFindings(graph, fixable))}
        >
          Fix all ({fixable.length})
        </button>
      )}
      <ul className="security-list">
        {blocks.map((f) => (
          <FindingRow
            key={`${f.target}:${f.code}`}
            finding={f}
            graph={graph}
            accepting={accepting === `${f.target}:${f.code}`}
            setAccepting={(on) => setAccepting(on ? `${f.target}:${f.code}` : undefined)}
            apply={apply}
          />
        ))}
      </ul>
      {warnings.length > 0 && (
        <>
          <h5>Worth a look</h5>
          <ul className="security-list">
            {warnings.map((f) => (
              <li key={`${f.target}:${f.code}`} className="security-item warn">
                {f.message}
                <div className="security-fix">{f.fix}</div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function FindingRow({
  finding,
  graph,
  accepting,
  setAccepting,
  apply,
}: {
  finding: SecurityFinding;
  graph: Graph;
  accepting: boolean;
  setAccepting: (on: boolean) => void;
  apply: (g: Graph) => void;
}) {
  const fixed = fixSecurityFinding(graph, finding);
  const waiver = waiverFor(graph, finding);
  return (
    <li className={`security-item ${finding.waived ? "waived" : "open"}`}>
      <div>{finding.message}</div>
      {finding.waived && waiver ? (
        <div className="security-waiver">
          Accepted on purpose ({WAIVER_LABELS[waiver.category]}): {waiver.reason}{" "}
          <button type="button" onClick={() => apply(removeWaiver(graph, finding))}>
            Undo
          </button>
        </div>
      ) : (
        <>
          <div className="security-fix">{finding.fix}</div>
          {accepting ? (
            <AcceptForm
              onAccept={(category, reason) => {
                apply(addWaiver(graph, finding, category, reason));
                setAccepting(false);
              }}
              onCancel={() => setAccepting(false)}
            />
          ) : (
            <div className="security-actions">
              {fixed && (
                <button type="button" className="primary" onClick={() => apply(fixed)}>
                  {finding.code === "route-unauthenticated" ? "Add sign-in" : "Fix"}
                </button>
              )}
              <button type="button" onClick={() => setAccepting(true)}>
                Accept on purpose…
              </button>
            </div>
          )}
        </>
      )}
    </li>
  );
}

function AcceptForm({
  onAccept,
  onCancel,
}: {
  onAccept: (category: SecurityWaiver["category"], reason: string) => void;
  onCancel: () => void;
}) {
  const [category, setCategory] = useState<SecurityWaiver["category"]>("webhook-signed");
  const [reason, setReason] = useState("");
  const id = useId();
  return (
    <form
      className="security-form"
      onSubmit={(e) => {
        e.preventDefault();
        onAccept(category, reason);
      }}
    >
      <label htmlFor={`${id}-c`}>What is it</label>
      <select
        id={`${id}-c`}
        value={category}
        onChange={(e) => setCategory(e.target.value as SecurityWaiver["category"])}
      >
        {WAIVER_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {WAIVER_LABELS[c]}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-r`}>Why is it safe</label>
      <input
        id={`${id}-r`}
        type="text"
        placeholder="e.g. verifies the Stripe signature"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <div className="security-actions">
        <button type="submit" className="primary" disabled={!reason.trim()}>
          Accept
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
