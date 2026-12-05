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
  const [cloud, setCloud] = useState<"aws" | "cloudflare">("aws");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string>();
  /** A stack the server refused to delete because it may still be deployed. */
  const [deployedStack, setDeployedStack] = useState<string>();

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
      onOpen((await api.createStack(name.trim(), template, cloud)).id);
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
            aria-label="State kept in"
            title="Where SST keeps this stack's state, and the cloud of its starter. Components from AWS and Cloudflare can be mixed in any stack: adding one from the other cloud adds its provider. The state location cannot be changed once the stack is deployed."
            value={cloud}
            onChange={(e) => setCloud(e.target.value as "aws" | "cloudflare")}
          >
            <option value="aws">State in AWS</option>
            <option value="cloudflare">State in Cloudflare</option>
          </select>
          <select
            aria-label="Start from"
            value={template}
            onChange={(e) => setTemplate(e.target.value as "empty" | "sample")}
          >
            <option value="sample">
              {cloud === "cloudflare"
                ? "Start from the links sample"
                : "Start from the orders sample"}
            </option>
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
                {deployedStack === stack.id ? (
                  <span className="confirm">
                    May still be deployed to dev. Deleting now leaves its AWS resources running.{" "}
                    <button type="button" onClick={() => onOpen(stack.id)}>
                      Open to remove
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() =>
                        void api
                          .deleteStack(stack.id, true)
                          .then(() => {
                            setDeployedStack(undefined);
                            return load();
                          })
                          .catch(fail)
                      }
                    >
                      Delete anyway
                    </button>
                    <button type="button" onClick={() => setDeployedStack(undefined)}>
                      Keep
                    </button>
                  </span>
                ) : confirmDelete === stack.id ? (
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
                            if (err instanceof ApiError && err.status === 409)
                              setDeployedStack(stack.id);
                            else fail(err);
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
          Deleting a stack removes its local folder only. A stack that may be deployed to dev is
          refused until you remove the dev stage from its Dev stage panel.
        </p>
      </div>
    </div>
  );
}
