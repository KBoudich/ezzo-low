import { Busy } from "./Busy";
import { ImportModelSelect, type ModelInfo, readsImages } from "./settings";

/** An image waiting for the person's yes before it leaves this machine. */
export type PendingImage = {
  name: string;
  dataUrl: string;
  mime: "image/png" | "image/jpeg" | "image/webp";
};

/**
 * Importing a picture: the one step that happens before anything leaves this machine, where it goes and who reads it.
 * What comes back (the design, the discussion, Accept and Discard) lives in the Assistant conversation.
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
  onSend,
  onCancel,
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
  onSend: () => void;
  onCancel: () => void;
}) {
  if (!pending) return null;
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
            The result arrives in the Assistant chat as a proposal you can discuss; nothing changes
            until you accept it.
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
              {busy ? <Busy label="Reading and designing…" /> : "Read it"}
            </button>
            <button type="button" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
          </div>
        </>
      )}
    </section>
  );
}
