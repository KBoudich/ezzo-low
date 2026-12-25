import { useCallback, useEffect, useState } from "react";
import { ApiError, type StackMeta, type Starter } from "./api";
import { useWorkspaceBackend } from "./workspaceBackend";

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

const QUICKSTART_SAMPLES: ReadonlyArray<{
  starter: Starter;
  name: string;
  label: string;
  detail: string;
}> = [
  {
    starter: "orders",
    name: "Orders API",
    label: "Orders API (AWS)",
    detail:
      "ApiGatewayV2, Lambda, DynamoDB, S3, SQS & Cron — includes a live security finding to fix",
  },
  {
    starter: "links",
    name: "Links App",
    label: "Links App (Cloudflare)",
    detail: "Worker, KV & StaticSite — zero AWS account needed",
  },
  {
    starter: "hybrid",
    name: "Hybrid Edge + AWS",
    label: "Hybrid (Cloudflare + AWS)",
    detail: "Cloudflare edge Worker + KV in front of the AWS Orders backend",
  },
];

/** The home screen: every stack on this machine, and a way to start a new one. */
export function StackList({
  onOpen,
  onServerDown,
}: {
  onOpen: (id: string) => void;
  onServerDown: () => void;
}) {
  const { api, mode } = useWorkspaceBackend();
  const [stacks, setStacks] = useState<StackMeta[]>();
  const [name, setName] = useState("");
  const [starter, setStarter] = useState<Starter>("orders");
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
  const load = useCallback(() => api.listStacks().then(setStacks).catch(fail), [api, fail]);
  useEffect(() => {
    void load();
  }, [load]);

  const createWith = async (stackName: string, stackStarter: Starter) => {
    if (!stackName.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      onOpen((await api.createStack(stackName.trim(), stackStarter)).id);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const create = () => createWith(name, starter);

  return (
    <div className="center top">
      <div className="card wide">
        <h2>Stacks</h2>
        <p className="sub">
          {mode === "cloud"
            ? "Each stack is saved in your Ezzo Cloud workspace and synced in real time with your team."
            : "Each stack is a real SST project folder on this machine. You can open it in your editor, and it keeps working without this app."}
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
            aria-label="Starter"
            title="What the new stack starts with. AWS and Cloudflare can both be turned on or off on the canvas."
            value={starter}
            onChange={(e) => setStarter(e.target.value as Starter)}
          >
            <option value="orders">Orders (AWS)</option>
            <option value="links">Links (Cloudflare)</option>
            <option value="hybrid">Hybrid (AWS + Cloudflare)</option>
            <option value="empty">Empty</option>
          </select>
          <button type="submit" className="primary" disabled={!name.trim() || busy}>
            Create
          </button>
        </form>
        {error && <div className="error">{error}</div>}

        {!stacks ? (
          <div className="sub">Loading…</div>
        ) : stacks.length === 0 ? (
          <div className="quickstart-samples">
            <div className="sub">
              Try a sample stack in 1 click (offline — no sign-in, AWS keys, or AI key required):
            </div>
            <div className="sample-grid">
              {QUICKSTART_SAMPLES.map((s) => (
                <button
                  key={s.starter}
                  type="button"
                  className="sample-card"
                  disabled={busy}
                  onClick={() => void createWith(s.name, s.starter)}
                >
                  <b>{s.label}</b>
                  <span className="sub">{s.detail}</span>
                </button>
              ))}
            </div>
          </div>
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
                    title={mode === "cloud" ? "Delete this stack" : "Delete this stack's folder"}
                  >
                    Delete
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="sub fine">
          {mode === "cloud"
            ? "Deleting a stack removes it from this Ezzo Cloud workspace. Already-deployed cloud resources stay untouched until removed."
            : "Deleting a stack removes its local folder only. A stack that may be deployed to dev is refused until you remove the dev stage from its Dev stage panel."}
        </p>
      </div>
    </div>
  );
}
