import { useEffect, useState } from "react";
import type { ImportReport } from "./importDiagram";

/** A proposed connection to or from a Pulumi resource that needs the person's approval. */
export type PulumiLink = { from: string; to: string; why: string };

export type DesignData = NonNullable<ImportReport["design"]>;

/** Where a Pulumi link stands: it can only be made once the proposal is accepted, and the canvas can say it exists. */
export type LinkState = "waiting" | "ready" | "done";

const linkKey = (link: PulumiLink) => `${link.from}\u0000${link.to}\u0000${link.why}`;

/** Stable key for an open question in a design report. */
export const questionKey = (q: Pick<DesignData["questions"][number], "question" | "default">) =>
  `${q.question}\u0000${q.default}`;

/** Toggles a chosen option for one open question without affecting any other question's selection. */
export function toggleQuestionAnswer(
  selected: Record<string, string>,
  key: string,
  option: string,
): Record<string, string> {
  if (selected[key] === option) {
    const { [key]: _drop, ...rest } = selected;
    return rest;
  }
  return { ...selected, [key]: option };
}

/** Formats all staged open-question answers in question order as one revision prompt. */
export function formatQuestionAnswers(
  questions: DesignData["questions"],
  selected: Record<string, string>,
): string {
  const lines: string[] = [];
  for (const q of questions) {
    const answer = selected[questionKey(q)];
    if (answer) lines.push(`${q.question} Answer: ${answer}.`);
  }
  if (lines.length <= 1) return lines[0] ?? "";
  return lines.map((line) => `- ${line}`).join("\n");
}

/**
 * What the designer decided, shown as part of the conversation: cost, decisions, what it became, Pulumi links waiting
 * for approval, what was not built, questions (clickable once the discussion can take an answer), trade-offs.
 */
export function DesignReport({
  design,
  linkState,
  onApproveLink,
  onChallenge,
  busy = false,
  initialSelected,
}: {
  design: DesignData;
  /** Derived from the canvas, so it is right after a reload too. */
  linkState: (link: PulumiLink) => LinkState;
  onApproveLink?: (link: PulumiLink) => void;
  /** Present only on the newest report while the discussion is open. */
  onChallenge?: ((message: string) => void) | undefined;
  busy?: boolean;
  initialSelected?: Record<string, string>;
}) {
  const challengeBusy = busy;
  const [selected, setSelected] = useState<Record<string, string>>(() => initialSelected ?? {});
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new design resets staged answers
  useEffect(() => {
    setSelected(initialSelected ?? {});
  }, [design, initialSelected]);
  const selectedCount = design.questions.filter((q) => !!selected[questionKey(q)]).length;
  // Left out on purpose with something taking its place, or simply not built: different things to tell the person.
  const replaced = design.dropped.filter((d) => d.instead);
  const notBuilt = design.dropped.filter((d) => !d.instead);
  return (
    <div className="import-body">
      <div className="import-summary">
        <p className="import-summary-text">{design.summary}</p>
        {design.variant && (
          <span className="import-badge import-variant">
            <span className="sr-only">Variant: </span>
            {design.variant}
          </span>
        )}
      </div>

      <div className="import-cost">
        <h4>Cost</h4>
        {design.cost && <p className="import-cost-line">{design.cost}</p>}
        {design.idleCost.length > 0 ? (
          <ul className="import-bullets" aria-label="Bills while idle">
            {design.idleCost.map((w) => (
              <li key={`${w.name}-${w.kind}`}>
                <b>{w.name}</b> ({w.kind}) bills while idle: {w.reason}
              </li>
            ))}
          </ul>
        ) : (
          <p className="import-note">
            Nothing in the SST components of this design bills while idle.
          </p>
        )}
      </div>

      {design.decisions.length > 0 && (
        <details className="import-section">
          <summary>Key decisions ({design.decisions.length})</summary>
          <ul className="import-bullets" aria-label="Key decisions">
            {design.decisions.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </details>
      )}

      <details className="import-section import-bucket">
        <summary>What it became ({design.components.length})</summary>
        {design.components.length ? (
          <ul className="import-list import-components" aria-label="What it became">
            {design.components.map((c) => (
              <li key={`${c.name}-${c.kind}`} className="import-item">
                <div className="import-component-head">
                  <b className="import-component-name">{c.name}</b>
                  <code className="import-component-kind">{c.kind}</code>
                  <span
                    className={`import-badge ${c.pulumi ? "import-badge-pulumi" : "import-badge-sst"}`}
                  >
                    {c.pulumi ? "Pulumi" : "SST"}
                  </span>
                </div>
                {c.why && <div className="import-why">{c.why}</div>}
                {c.caveat && <div className="import-caveat-note">{c.caveat}</div>}
              </li>
            ))}
          </ul>
        ) : (
          <p>No components proposed.</p>
        )}
      </details>

      {design.pulumiLinks.length > 0 && (
        <details open className="import-section import-approvals">
          <summary>Needs your approval ({design.pulumiLinks.length})</summary>
          <p className="import-note">
            Linking a Pulumi resource lets the connected function use it.
          </p>
          <ApprovalList
            links={design.pulumiLinks}
            linkState={linkState}
            onApproveLink={onApproveLink}
          />
        </details>
      )}

      {replaced.length > 0 && (
        <details className="import-section">
          <summary>Replaced on purpose ({replaced.length})</summary>
          <ul className="import-list" aria-label="Replaced on purpose">
            {replaced.map((d) => (
              <li key={`${d.what}-${d.why}`} className="import-item">
                <div>
                  <b>{d.what}</b> → {d.instead}
                </div>
                {d.why && <div className="import-why">{d.why}</div>}
                {d.loss && <div className="import-loss">Lost: {d.loss}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {notBuilt.length > 0 && (
        <details className="import-section">
          <summary>Not built ({notBuilt.length})</summary>
          <ul className="import-list" aria-label="Not built">
            {notBuilt.map((d) => (
              <li key={`${d.what}-${d.why}`} className="import-item">
                <div>
                  <b>{d.what}</b>
                  {d.why ? `: ${d.why}` : ""}
                </div>
                {d.loss && <div className="import-loss">Lost: {d.loss}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {design.questions.length > 0 && (
        <details className="import-section">
          <summary>Questions ({design.questions.length})</summary>
          <ul className="import-list" aria-label="Questions">
            {design.questions.map((q) => {
              const qKey = questionKey(q);
              const chosen = selected[qKey];
              return (
                <li key={qKey} className="import-item">
                  <div className="import-question">{q.question}</div>
                  <div className="import-assumed">assumed: {q.default}</div>
                  {q.options.length > 0 &&
                    (onChallenge ? (
                      <div className="import-options">
                        {q.options.map((o) => {
                          const isSelected = chosen === o;
                          return (
                            <button
                              key={o}
                              type="button"
                              className={`import-chip${isSelected ? " selected" : ""}`}
                              aria-pressed={isSelected}
                              disabled={challengeBusy}
                              onClick={() =>
                                setSelected((cur) => toggleQuestionAnswer(cur, qKey, o))
                              }
                            >
                              {o}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="import-options">Options: {q.options.join(" · ")}</div>
                    ))}
                </li>
              );
            })}
          </ul>
          {onChallenge && selectedCount > 0 && (
            <div className="import-answers-bar">
              <button
                type="button"
                className="primary"
                disabled={challengeBusy}
                onClick={() => {
                  const prompt = formatQuestionAnswers(design.questions, selected);
                  if (prompt) onChallenge(prompt);
                }}
              >
                Update design ({selectedCount} {selectedCount === 1 ? "answer" : "answers"})
              </button>
              <button type="button" disabled={challengeBusy} onClick={() => setSelected({})}>
                Clear
              </button>
            </div>
          )}
        </details>
      )}

      {design.tradeoffs.length > 0 && (
        <details className="import-section">
          <summary>Trade-offs ({design.tradeoffs.length})</summary>
          <ul className="import-bullets" aria-label="Trade-offs">
            {design.tradeoffs.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </details>
      )}

      {design.remaining.length > 0 && (
        <details open className="import-section import-warning">
          <summary>Still incomplete ({design.remaining.length})</summary>
          <ul className="import-bullets" aria-label="Still incomplete">
            {design.remaining.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function ApprovalList({
  links,
  linkState,
  onApproveLink,
}: {
  links: PulumiLink[];
  linkState: (link: PulumiLink) => LinkState;
  onApproveLink?: ((link: PulumiLink) => void) | undefined;
}) {
  return (
    <ul className="import-list" aria-label="Pulumi links needing approval">
      {links.map((link) => {
        const key = linkKey(link);
        const state = linkState(link);
        const done = state === "done";
        return (
          <li key={key} className={`import-link-row${done ? " approved" : ""}`}>
            <div className="import-link-body">
              <div className="import-link-title">
                <b>{link.from}</b> → <b>{link.to}</b>
              </div>
              {link.why && <div className="import-why">{link.why}</div>}
            </div>
            <button
              type="button"
              className="import-approve-btn"
              disabled={done || state === "waiting" || !onApproveLink}
              title={
                state === "waiting"
                  ? "Accept the proposal first: the link is made on the canvas."
                  : undefined
              }
              aria-label={
                done ? `Linked ${link.from} to ${link.to}` : `Link ${link.from} to ${link.to}`
              }
              onClick={() => onApproveLink?.(link)}
            >
              {done ? "Linked" : "Link them"}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
