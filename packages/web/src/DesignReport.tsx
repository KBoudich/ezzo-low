import type { ImportReport } from "./importDiagram";

/** A proposed connection to or from a Pulumi resource that needs the person's approval. */
export type PulumiLink = { from: string; to: string; why: string };

export type DesignData = NonNullable<ImportReport["design"]>;

/** Where a Pulumi link stands: it can only be made once the proposal is accepted, and the canvas can say it exists. */
export type LinkState = "waiting" | "ready" | "done";

const linkKey = (link: PulumiLink) => `${link.from}\u0000${link.to}\u0000${link.why}`;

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
}: {
  design: DesignData;
  /** Derived from the canvas, so it is right after a reload too. */
  linkState: (link: PulumiLink) => LinkState;
  onApproveLink?: (link: PulumiLink) => void;
  /** Present only on the newest report while the discussion is open. */
  onChallenge?: ((message: string) => void) | undefined;
  busy?: boolean;
}) {
  const challengeBusy = busy;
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
            {design.questions.map((q) => (
              <li key={`${q.question}-${q.default}`} className="import-item">
                <div className="import-question">{q.question}</div>
                <div className="import-assumed">assumed: {q.default}</div>
                {q.options.length > 0 &&
                  (onChallenge ? (
                    <div className="import-options">
                      {q.options.map((o) => (
                        <button
                          key={o}
                          type="button"
                          className="import-chip"
                          disabled={challengeBusy}
                          onClick={() => onChallenge(`${q.question} Answer: ${o}.`)}
                        >
                          {o}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="import-options">Options: {q.options.join(" · ")}</div>
                  ))}
              </li>
            ))}
          </ul>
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
