import { askForFiles } from "@ezzo-low/ai";
import type { Files, Node as GNode } from "@ezzo-low/graph";
import { BundlerRuntime, type PreviewRuntime } from "@ezzo-low/preview";
import type { Template } from "@ezzo-low/templates";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SettingsForm, useSettings } from "./settings";

/** Files the assistant wants to write. Shown in the editor and the preview before being accepted. */
type FileProposal = { files: Files; rejected: string[] };
type Message = { role: "user" | "assistant" | "error"; text: string; list?: string[] };
type PreviewState = "idle" | "starting" | "running" | "failed";

async function createRuntime(template: Template): Promise<PreviewRuntime> {
  if (template.preview === "bundler") return new BundlerRuntime();
  // Loaded only when a project needs a real dev server, so nobody else downloads it.
  const { WebContainerRuntime } = await import("@ezzo-low/preview/webcontainer");
  return new WebContainerRuntime();
}

export function Workbench({
  node,
  template,
  files,
  onWrite,
  onClose,
}: {
  node: GNode;
  template: Template;
  /** The site's files, relative to its folder. */
  files: Files;
  onWrite: (changed: Files) => void;
  onClose: () => void;
}) {
  const settings = useSettings();
  const [proposal, setProposal] = useState<FileProposal>();
  const [open, setOpen] = useState(() =>
    template.ai.context.at(-1)! in files ? template.ai.context.at(-1)! : Object.keys(files)[0]!,
  );
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [showSettings, setShowSettings] = useState(() => !settings.apiKey);
  const [preview, setPreview] = useState<PreviewState>("idle");
  const [log, setLog] = useState<string[]>([]);

  // What the editor and the preview show: the project plus anything proposed and not yet decided.
  const shown = useMemo(() => ({ ...files, ...proposal?.files }), [files, proposal]);
  const paths = useMemo(() => Object.keys(shown).sort(), [shown]);
  const readOnly = open === template.ai.apiClient || !!proposal;

  // ---- preview
  const frame = useRef<HTMLIFrameElement>(null);
  const runtime = useRef<PreviewRuntime>(undefined);
  const sent = useRef<Files>({});
  const latest = useRef(shown);
  latest.current = shown;
  const addLog = useCallback((line: string) => setLog((l) => [...l.slice(-80), line]), []);

  const start = useCallback(async () => {
    if (!frame.current) return;
    setPreview("starting");
    setLog([]);
    try {
      await runtime.current?.stop();
      runtime.current = await createRuntime(template);
      sent.current = { ...latest.current };
      await runtime.current.start(sent.current, frame.current, addLog);
      setPreview("running");
    } catch (err) {
      addLog(String(err));
      setPreview("failed");
    }
  }, [template, addLog]);

  // A client-side project previews instantly, so start it straight away. One that needs a dev
  // server takes a while and downloads a runtime, so that waits for the user to ask.
  useEffect(() => {
    if (template.preview === "bundler") void start();
    return () => void runtime.current?.stop();
  }, [template, start]);

  // Push edits (typed or proposed) into the running preview shortly after they stop.
  useEffect(() => {
    if (preview !== "running") return;
    const timer = window.setTimeout(() => {
      const changed: Files = {};
      for (const [path, contents] of Object.entries(shown)) {
        if (sent.current[path] !== contents) changed[path] = contents;
      }
      if (Object.keys(changed).length === 0) return;
      sent.current = { ...shown };
      runtime.current?.update(changed).catch((err) => addLog(String(err).split("\n")[0]!));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [shown, preview, addLog]);

  // ---- assistant
  const end = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolling follows these on purpose
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, proposal, busy]);

  const send = async () => {
    const request = draft.trim();
    if (!request || busy) return;
    if (!settings.apiKey) return setShowSettings(true);
    setProposal(undefined);
    setDraft("");
    setMessages((m) => [...m, { role: "user", text: request }]);
    setBusy(true);
    try {
      const answer = await askForFiles({ ...settings, template, files, request });
      const changed = Object.entries(answer.files).filter(([p, c]) => files[p] !== c);
      if (changed.length === 0) {
        setMessages((m) => [
          ...m,
          {
            role: "error",
            text: "The model did not write any file I could use.",
            list: answer.rejected,
          },
        ]);
      } else {
        setProposal({ files: Object.fromEntries(changed), rejected: answer.rejected });
        setOpen(changed[0]![0]);
        setMessages((m) => [
          ...m,
          {
            role: "assistant",
            text: "Proposed files (shown in the editor and the preview):",
            list: changed.map(([p]) => `${p in files ? "Change" : "Add"} ${p}`),
          },
        ]);
      }
    } catch (err) {
      setMessages((m) => [...m, { role: "error", text: String(err).replace(/^Error: /, "") }]);
    } finally {
      setBusy(false);
    }
  };

  const status =
    preview === "running"
      ? "Running"
      : preview === "starting"
        ? "Starting…"
        : preview === "failed"
          ? "Failed to start"
          : "Not started";

  return (
    <div className="workbench">
      <div className="wb-bar">
        <button type="button" onClick={onClose}>
          ← Canvas
        </button>
        <b>{node.name}</b>
        <span className="pill">{template.label}</span>
        <span className="pill">{String(node.props.path)}</span>
      </div>

      <nav className="wb-files" aria-label="Files">
        {paths.map((path) => (
          <button
            type="button"
            key={path}
            className={path === open ? "on" : ""}
            style={{ paddingLeft: 10 + 10 * (path.split("/").length - 1) }}
            onClick={() => setOpen(path)}
            title={path}
          >
            {path.split("/").at(-1)}
            {proposal && path in proposal.files && <span className="tag">proposed</span>}
            {path === template.ai.apiClient && <span className="tag">generated</span>}
          </button>
        ))}
      </nav>

      <div className="wb-editor">
        <div className="bar">
          <span>{open}</span>
          <span>
            {open === template.ai.apiClient
              ? "generated from the canvas routes · read-only"
              : proposal
                ? "proposal · accept or discard to edit"
                : "editable"}
          </span>
        </div>
        <textarea
          aria-label={`Contents of ${open}`}
          spellCheck={false}
          readOnly={readOnly}
          value={shown[open] ?? ""}
          onChange={(e) => onWrite({ [open]: e.target.value })}
        />
      </div>

      <div className="wb-right">
        <div className="wb-preview">
          <div className="bar">
            <span>Preview · {status}</span>
            <button type="button" onClick={() => void start()} disabled={preview === "starting"}>
              {preview === "idle" ? "Start" : "Restart"}
            </button>
          </div>
          {preview === "idle" && template.preview === "node" && (
            <div className="wb-note">
              {template.label} needs a dev server. Starting the preview runs one inside this browser
              tab with WebContainers (a StackBlitz runtime, not open source). The first start
              installs the project's packages and can take a minute.
            </div>
          )}
          <iframe ref={frame} title="Preview" className={preview === "idle" ? "hidden" : ""} />
          {(preview === "starting" || preview === "failed") && (
            <pre className="wb-log">{log.slice(-12).join("\n")}</pre>
          )}
        </div>

        <div className="chat">
          <div className="chat-log">
            {messages.length === 0 && (
              <div className="sub">
                Ask for a screen or a change, for example "a page that lists orders with a form to
                add one". The assistant can call your API through the generated client, which has a
                function per route on the canvas.
              </div>
            )}
            {messages.map((m, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the log is append-only
              <div key={i} className={`msg ${m.role}`}>
                {m.text}
                {m.list && (
                  <ul>
                    {m.list.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
            {busy && <div className="msg assistant">Writing…</div>}
            {proposal && (
              <div className="proposal">
                {proposal.rejected.length > 0 && (
                  <div className="sub">Not allowed, left out: {proposal.rejected.join("; ")}</div>
                )}
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    onWrite(proposal.files);
                    setProposal(undefined);
                  }}
                >
                  Accept
                </button>
                <button type="button" onClick={() => setProposal(undefined)}>
                  Discard
                </button>
              </div>
            )}
            <div ref={end} />
          </div>
          {showSettings && <SettingsForm />}
          <form
            className="chat-input"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <textarea
              aria-label="Message to the assistant"
              placeholder={
                settings.apiKey ? "Describe a screen or a change" : "Add an API key first"
              }
              value={draft}
              rows={2}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="chat-actions">
              <button type="button" onClick={() => setShowSettings((s) => !s)}>
                {showSettings ? "Hide settings" : settings.model}
              </button>
              <button type="submit" className="primary" disabled={busy || !draft.trim()}>
                Send
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
