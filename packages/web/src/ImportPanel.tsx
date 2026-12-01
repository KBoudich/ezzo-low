import { useState } from "react";
import type { ImportReport } from "./importDiagram";
import { ImportModelSelect, type ModelInfo, readsImages } from "./settings";

/** An image waiting for the person's yes before it leaves this machine. */
export type PendingImage = {
  name: string;
  dataUrl: string;
  mime: "image/png" | "image/jpeg" | "image/webp";
};

/** A proposed connection to or from a Pulumi resource that needs the person's approval. */
export type PulumiLink = { from: string; to: string; why: string };

type DesignReport = NonNullable<ImportReport["design"]>;

const EMPTY_APPROVED: ReadonlySet<string> = new Set();

const linkKey = (link: PulumiLink) => `${link.from}\u0000${link.to}\u0000${link.why}`;

/**
 * Importing a picture. Before anything is sent: where it goes. After: either a designer's SST proposal (components,
 * Pulumi links waiting for approval, what was dropped, open questions, trade-offs, and anything still incomplete) or,
 * for draw.io and the literal fallback, the three plain buckets.
 */
export function ImportPanel({
  pending,
  busy,
  readModel,
  designModel,
  models,
  onReadModel,
  onDesignModel,
  error,
  endpoint,
  report,
  onSend,
  onCancel,
  onClose,
  onApproveLink,
  canApprove = true,
  conversation = [],
  onChallenge,
  challengeBusy = false,
  onAccept,
  onDiscard,
  accepting = false,
}: {
  pending?: PendingImage;
  busy: boolean;
  /** Reads the image. */
  readModel: string;
  /** Designs the SST system from what was read (text only; the image is not sent to it). */
  designModel: string;
  models: ModelInfo[];
  onReadModel: (id: string) => void;
  onDesignModel: (id: string) => void;
  /** Why the last attempt failed, in words, shown here so the person can change a model and try again. */
  error?: string;
  endpoint: string;
  report?: ImportReport;
  onSend: () => void;
  onCancel: () => void;
  onClose: () => void;
  /** Returns false when the canvas refused the link, so the row is not marked as approved. */
  onApproveLink?: (link: PulumiLink) => boolean | undefined;
  /** Links can only be made once the proposal is accepted and the components exist on the canvas. */
  canApprove?: boolean;
  /** What the person said about the design and what the architect answered, oldest first. */
  conversation?: { role: "user" | "architect"; text: string }[];
  /** Challenge the design: the architect revises it and the proposal is replaced. Absent once the proposal is accepted. */
  onChallenge?: (message: string) => void;
  challengeBusy?: boolean;
  /** While the proposal is pending, the decision lives here, next to what it decides. */
  onAccept?: () => void;
  onDiscard?: () => void;
  accepting?: boolean;
}) {
  if (!pending && !report) return null;
  const sees = readsImages(models, readModel);
  return (
    <section className="import-panel" aria-label="Import a diagram">
      {pending && (
        <>
          <h3 className="import-title">Read “{pending.name}”?</h3>
          <img
            className="import-preview"
            src={pending.dataUrl}
            alt={`Preview of ${pending.name}`}
          />
          <ImportModelSelect
            label="Reads the image"
            value={readModel}
            onChange={onReadModel}
            vision
            models={models}
          />
          {sees === false && (
            <p className="import-warn" role="alert">
              This model only takes text. Pick one marked “sees images”.
            </p>
          )}
          {sees === undefined && (
            <p className="import-note">
              The endpoint does not say whether this model reads images. If it cannot, you will be
              told.
            </p>
          )}
          <ImportModelSelect
            label="Designs the system"
            value={designModel}
            onChange={onDesignModel}
            models={models}
          />
          <p>
            The image is sent to <b>{readModel}</b> at <b>{endpoint}</b> with your key. What it
            reads is then sent as text to <b>{designModel}</b>, not the image. Nothing else is sent.
            The result is only a proposal: nothing changes until you accept it.
          </p>
          {error && (
            <p className="import-warn" role="alert">
              {error}
            </p>
          )}
          <div className="import-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || sees === false}
              onClick={onSend}
            >
              {busy ? "Reading and designing…" : "Read it"}
            </button>
            <button type="button" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
          </div>
        </>
      )}
      {!pending && report && (
        <>
          <div className="import-head">
            <h3 className="import-title">What was understood</h3>
            <button type="button" onClick={onClose} aria-label="Close this report">
              Close
            </button>
          </div>
          {report.design ? (
            <DesignProposal
              design={report.design}
              onApproveLink={onApproveLink}
              canApprove={canApprove}
              conversation={conversation}
              onChallenge={onChallenge}
              challengeBusy={challengeBusy}
              onAccept={onAccept}
              onDiscard={onDiscard}
              accepting={accepting}
            />
          ) : (
            <LegacyReport report={report} />
          )}
        </>
      )}
    </section>
  );
}

function DesignProposal({
  design,
  onApproveLink,
  canApprove,
  conversation,
  onChallenge,
  challengeBusy,
  onAccept,
  onDiscard,
  accepting,
}: {
  design: DesignReport;
  onApproveLink?: (link: PulumiLink) => boolean | undefined;
  canApprove: boolean;
  conversation: { role: "user" | "architect"; text: string }[];
  onChallenge?: (message: string) => void;
  challengeBusy: boolean;
  onAccept?: (() => void) | undefined;
  onDiscard?: (() => void) | undefined;
  accepting: boolean;
}) {
  return (
    <>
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
              onApproveLink={onApproveLink}
              canApprove={canApprove}
            />
          </details>
        )}

        {design.dropped.length > 0 && (
          <details className="import-section">
            <summary>Not built ({design.dropped.length})</summary>
            <ul className="import-list" aria-label="Not built">
              {design.dropped.map((d) => (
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
      <div className="import-foot">
        {onAccept && onDiscard && (
          <div className="import-decide">
            <span className="import-count">
              {design.components.length} to add
              {design.dropped.length ? `, ${design.dropped.length} not built` : ""}. Not applied
              yet.
            </span>
            <button type="button" className="primary" disabled={accepting} onClick={onAccept}>
              Accept
            </button>
            <button type="button" disabled={accepting} onClick={onDiscard}>
              Discard
            </button>
          </div>
        )}
        <Challenge conversation={conversation} onChallenge={onChallenge} busy={challengeBusy} />
      </div>
    </>
  );
}

const SUGGESTIONS = ["Make it cheaper", "Why not Lambda?", "What would break at 10x?"];

/** Talk to the architect about the design: each message revises the proposal. Only while the proposal is pending. */
function Challenge({
  conversation,
  onChallenge,
  busy,
}: {
  conversation: { role: "user" | "architect"; text: string }[];
  onChallenge?: (message: string) => void;
  busy: boolean;
}) {
  const [text, setText] = useState("");
  const send = (message: string) => {
    const t = message.trim();
    if (!t || busy || !onChallenge) return;
    onChallenge(t);
    setText("");
  };
  return (
    <div className="import-challenge">
      {conversation.length > 0 && (
        <ol className="import-chat" aria-label="Conversation about the design">
          {conversation.map((m, i) => (
            // The conversation only grows and turns repeat ("Make it cheaper" twice), so the position is the identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: append-only list
            <li key={`${i}-${m.role}`} className={`import-turn import-turn-${m.role}`}>
              <b>{m.role === "user" ? "You" : "Architect"}</b>
              <span>{m.text}</span>
            </li>
          ))}
        </ol>
      )}
      {onChallenge ? (
        <>
          <div className="import-options">
            {SUGGESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                className="import-chip"
                disabled={busy}
                onClick={() => send(q)}
              >
                {q}
              </button>
            ))}
          </div>
          <form
            className="import-ask"
            onSubmit={(e) => {
              e.preventDefault();
              send(text);
            }}
          >
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Ask, push back, or change a decision…"
              aria-label="Challenge the design"
              disabled={busy}
            />
            <button type="submit" disabled={busy || !text.trim()}>
              {busy ? "Thinking…" : "Ask"}
            </button>
          </form>
        </>
      ) : (
        <p className="import-note">
          Accepted. To keep challenging, undo the import, or ask the Assistant for further changes.
        </p>
      )}
    </div>
  );
}

function ApprovalList({
  links,
  onApproveLink,
  canApprove,
}: {
  links: PulumiLink[];
  onApproveLink?: (link: PulumiLink) => boolean | undefined;
  canApprove: boolean;
}) {
  const [approved, setApproved] = useState<{
    forLinks: PulumiLink[];
    keys: ReadonlySet<string>;
  }>(() => ({ forLinks: links, keys: EMPTY_APPROVED }));
  const approvedKeys = approved.forLinks === links ? approved.keys : EMPTY_APPROVED;

  const approve = (link: PulumiLink) => {
    const key = linkKey(link);
    if (approvedKeys.has(key)) return;
    if (onApproveLink?.(link) === false) return;
    setApproved((prev) => {
      const next = new Set(prev.forLinks === links ? prev.keys : undefined);
      next.add(key);
      return { forLinks: links, keys: next };
    });
  };

  return (
    <ul className="import-list" aria-label="Pulumi links needing approval">
      {links.map((link) => {
        const key = linkKey(link);
        const done = approvedKeys.has(key);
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
              disabled={done || !canApprove}
              title={
                canApprove
                  ? undefined
                  : "Accept the proposal first: the link is made on the canvas."
              }
              aria-label={
                done ? `Linked ${link.from} to ${link.to}` : `Link ${link.from} to ${link.to}`
              }
              onClick={() => approve(link)}
            >
              {done ? "Linked" : "Link them"}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function LegacyReport({ report }: { report: ImportReport }) {
  return (
    <>
      <Bucket
        title={`Becomes a component (${report.mapped.length})`}
        empty="Nothing could be mapped."
      >
        {report.mapped.map((m) => (
          <li key={`${m.label}-${m.kind}`}>
            <b>{m.label}</b> → {m.kind}
            {m.caveat && <span className="import-caveat"> (a substitution: {m.note})</span>}
          </li>
        ))}
      </Bucket>
      {report.unsupported.length > 0 && (
        <Bucket title={`Not supported, kept as notes (${report.unsupported.length})`} empty="">
          {report.unsupported.map((u) => (
            <li key={`${u.label}-${u.note}`}>
              <b>{u.label}</b>: {u.note}
            </li>
          ))}
        </Bucket>
      )}
      {report.unreadable.length > 0 && (
        <Bucket title={`Could not be read (${report.unreadable.length})`} empty="">
          {report.unreadable.map((u) => (
            <li key={u}>{u}</li>
          ))}
        </Bucket>
      )}
      {report.refused.length > 0 && (
        <Bucket title={`Refused by the canvas rules (${report.refused.length})`} empty="">
          {report.refused.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </Bucket>
      )}
      {report.advice.length > 0 && (
        <Bucket title="Advice" empty="">
          {report.advice.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </Bucket>
      )}
    </>
  );
}

function Bucket({
  title,
  empty,
  children,
}: {
  title: string;
  empty: string;
  children: React.ReactNode[];
}) {
  return (
    <div className="import-bucket">
      <h4>{title}</h4>
      {children.length ? <ul>{children}</ul> : <p>{empty}</p>}
    </div>
  );
}
