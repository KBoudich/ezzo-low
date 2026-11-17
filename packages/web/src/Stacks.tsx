import { useCallback, useEffect, useState } from "react";
import { ApiError, api, type StackMeta } from "./api";

/** Shown when the local server cannot be reached: the designer alone has nowhere to keep stacks. */
export function ServerDown({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="center">
      <div className="card">
        <h2>The local server is not running</h2>
        <p>
          The designer saves your stacks through a small server on this machine. Start everything
          with:
        </p>
        <pre className="cmd">bun run dev</pre>
        <button type="button" className="primary" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}

function ago(iso: string): string {
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

/** The home screen: every stack on this machine, and a way to start a new one. */
export function StackList({
  onOpen,
  onServerDown,
}: {
  onOpen: (id: string) => void;
  onServerDown: () => void;
}) {
  const [stacks, setStacks] = useState<StackMeta[]>();
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<"empty" | "sample">("sample");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string>();

  const fail = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 0) return onServerDown();
      setError(err instanceof Error ? err.message : String(err));
    },
    [onServerDown],
  );
  const load = useCallback(() => api.listStacks().then(setStacks).catch(fail), [fail]);
  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      onOpen((await api.createStack(name.trim(), template)).id);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center top">
      <div className="card wide">
        <h2>Stacks</h2>
        <p className="sub">
          Each stack is a real SST project folder on this machine. You can open it in your editor,
          and it keeps working without this app.
        </p>

        <form
          className="new-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <input
            type="text"
            aria-label="Stack name"
            placeholder="Name of a new stack, e.g. Orders API"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
          />
          <select
            aria-label="Start from"
            value={template}
            onChange={(e) => setTemplate(e.target.value as "empty" | "sample")}
          >
            <option value="sample">Start from the orders sample</option>
            <option value="empty">Start empty</option>
          </select>
          <button type="submit" className="primary" disabled={!name.trim() || busy}>
            Create
          </button>
        </form>
        {error && <div className="error">{error}</div>}

        {!stacks ? (
          <div className="sub">Loading…</div>
        ) : stacks.length === 0 ? (
          <div className="sub">No stacks yet. Create one above.</div>
        ) : (
          <ul className="stacks">
            {stacks.map((stack) => (
              <li key={stack.id}>
                <button type="button" className="open" onClick={() => onOpen(stack.id)}>
                  <b>{stack.name}</b>
                  <span className="sub">
                    {stack.id} · changed {ago(stack.updatedAt)}
                  </span>
                </button>
                {confirmDelete === stack.id ? (
                  <span className="confirm">
                    Delete the folder on disk?{" "}
                    <button
                      type="button"
                      className="danger"
                      onClick={() =>
                        void api
                          .deleteStack(stack.id)
                          .then(() => {
                            setConfirmDelete(undefined);
                            return load();
                          })
                          .catch((err) => {
                            setConfirmDelete(undefined);
                            fail(err);
                          })
                      }
                    >
                      Delete
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(undefined)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(stack.id)}
                    title="Delete this stack's folder"
                  >
                    Delete
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="sub fine">
          Deleting a stack removes its local folder only. If it was deployed to dev, remove the dev
          stage first from its Dev stage panel, or the AWS resources stay.
        </p>
      </div>
    </div>
  );
}
