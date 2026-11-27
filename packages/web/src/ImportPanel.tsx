import type { ImportReport } from "./importDiagram";

/** An image waiting for the person's yes before it leaves this machine. */
export type PendingImage = {
  name: string;
  dataUrl: string;
  mime: "image/png" | "image/jpeg" | "image/webp";
};

/**
 * Importing a picture. Before anything is sent: where it goes. After: what was understood, in three plain buckets, so
 * the person can see what became a component, what could not, and what could not be read.
 */
export function ImportPanel({
  pending,
  busy,
  model,
  endpoint,
  report,
  onSend,
  onCancel,
  onClose,
}: {
  pending?: PendingImage;
  busy: boolean;
  model: string;
  endpoint: string;
  report?: ImportReport;
  onSend: () => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  if (!pending && !report) return null;
  return (
    <section className="import-panel" aria-label="Import a diagram">
      {pending && (
        <>
          <strong>Read “{pending.name}”?</strong>
          <img
            className="import-preview"
            src={pending.dataUrl}
            alt={`Preview of ${pending.name}`}
          />
          <p>
            The image is sent to <b>{model}</b> at <b>{endpoint}</b> with your key, and nothing else
            is sent. The result is only a proposal: nothing changes until you accept it.
          </p>
          <div className="import-actions">
            <button type="button" className="primary" disabled={busy} onClick={onSend}>
              {busy ? "Reading…" : "Read it"}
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
            <strong>What was understood</strong>
            <button type="button" onClick={onClose} aria-label="Close this report">
              Close
            </button>
          </div>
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
      )}
    </section>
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
