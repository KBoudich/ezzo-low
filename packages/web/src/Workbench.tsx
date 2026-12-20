import { type Draft, runAgent, siteHas } from "@ezzo-low/ai";
import type { Files, Node as GNode, Graph } from "@ezzo-low/graph";
import { BundlerRuntime, type PreviewRuntime } from "@ezzo-low/preview";
import {
  applyLook,
  changeNotes,
  type DesignNote,
  dealLooks,
  designFixRequest,
  kitUpgrade,
  LOOKS,
  lookById,
  lookOf,
  lookSubject,
  type Template,
} from "@ezzo-low/templates";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as Y from "yjs";
import { errorText, LiveView, pastMessages, useAgentTurn } from "./agentTurn";
import { Busy } from "./Busy";
import { MessageView } from "./Chat";
import { CodeEditor } from "./CodeEditor";
import { type ConversationHandle, message } from "./conversation";
import { diffStat, lineDiff } from "./diff";
import { keepDraft } from "./draft-files";
import { errorSignature, HEAL_ROUNDS, healMessage, healQuietMs, nextHeal } from "./heal";
import { buildRequest, changeRequest, isBlankSite, pendingPlanOf, STARTERS } from "./plan";
import { SettingsForm, useAiConnection, useSettings } from "./settings";
import { useWorkspaceBackend } from "./workspaceBackend";

/** Files the assistant wants to write. Shown in the editor and the preview before being accepted. */
export type FileProposal = {
  files: Files;
  rejected: string[];
  request: string;
  /** The assistant message that proposed it; absent for a change made from the toolbar. */
  messageId?: string;
  /** The proposed paths as they were when the request was sent. */
  base: Files;
};
type PreviewState = "idle" | "starting" | "running" | "failed";

/**
 * Layer a toolbar change (switching the look, adding or updating the kit) onto whatever is on screen.
 * Any file put back to what is already saved in `saved` drops out; if nothing differs from `saved`,
 * the open proposal clears (`undefined`).
 */
export function mergeToolbarProposal(
  saved: Files,
  current: FileProposal | undefined,
  changed: Files,
  request: string,
): FileProposal | undefined {
  const merged: Files = { ...current?.files, ...changed };
  for (const p of Object.keys(merged)) {
    if (merged[p] === saved[p]) delete merged[p];
  }
  const paths = Object.keys(merged);
  if (paths.length === 0) return undefined;
  const keepRequest =
    current !== undefined &&
    (current.messageId !== undefined || !current.request.startsWith("Switch the look to "));
  return {
    files: merged,
    rejected: current?.rejected ?? [],
    request: keepRequest ? current.request : request,
    ...(current?.messageId ? { messageId: current.messageId } : {}),
    base: Object.fromEntries(paths.map((p) => [p, saved[p] ?? ""])),
  };
}

async function createRuntime(
  template: Template,
  backend: ReturnType<typeof useWorkspaceBackend>,
  stackId: string,
  siteName: string,
): Promise<PreviewRuntime> {
  if (template.preview === "bundler") return new BundlerRuntime();
  if (backend.createNodePreviewRuntime) {
    return backend.createNodePreviewRuntime({ stackId, siteName });
  }
  // Local MIT solo mode only: loaded lazily when a project needs a real dev server.
  const { WebContainerRuntime } = await import("@ezzo-low/preview/webcontainer");
  return new WebContainerRuntime((packageJson) => backend.api.previewLockfile(packageJson));
}

export function Workbench({
  stackId,
  node,
  graph,
  template,
  files,
  conversation,
  siteName,
  getCollabFileText,
  onWrite,
  onAccept,
  goBack,
  onClose,
}: {
  /** Optional shared `Y.Text` lookup when running in collaborative Cloud mode. */
  getCollabFileText?: (path: string) => Y.Text | undefined;
  /** Accepting a proposal: the caller keeps a point to go back to, then writes the files. */
  onAccept: (files: Files, base: Files, label: string, messageId?: string) => Promise<boolean>;
  goBack: (messageId: string) => (() => void) | undefined;
  /** The stack's one conversation; what is said here is saved in it too, marked with this site. */
  conversation: ConversationHandle;
  siteName: (id: string) => string;
  /** Stack ID owning this site (used to scope remote preview sandboxes in Cloud mode). */
  stackId?: string;
  node: GNode;
  /** The whole system, so the assistant knows what the site can call. */
  graph: Graph;
  template: Template;
  /** The site's files, relative to its folder. */
  files: Files;
  onWrite: (changed: Files) => void;
  onClose: () => void;
}) {
  const backend = useWorkspaceBackend();
  const settings = useSettings();
  const ai = useAiConnection();
  const [proposal, setProposal] = useState<FileProposal>();
  // What the assistant has written so far of a proposal it is still making: shown, run in the preview, never saved.
  const [drafting, setDrafting] = useState<Draft>();
  const [open, setOpen] = useState(() =>
    template.ai.context.at(-1)! in files ? template.ai.context.at(-1)! : Object.keys(files)[0]!,
  );
  const { messages } = conversation;
  const [draft, setDraft] = useState("");
  const { live, run, stop } = useAgentTurn({ stopOnClose: true });
  const busy = live !== undefined;
  const [showDiff, setShowDiff] = useState(true);
  // While an accepted proposal is being kept and written, nothing else may change it.
  const [accepting, setAccepting] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [preview, setPreview] = useState<PreviewState>("idle");
  const [updating, setUpdating] = useState(false);
  const [log, setLog] = useState<string[]>([]);

  // What the editor and the preview show: the project plus anything proposed and not yet decided.
  // Only the finished files of a draft change what is shown; the text being typed does not, so the preview's
  // quiet-time timer is not restarted by every few characters.
  // An open proposal that a follow-up request is refining: it stays on screen and the assistant builds on it.
  const [carried, setCarried] = useState<FileProposal>();
  // Self-heal: `fix` marks the open proposal as an automatic fix for preview errors; `heal` is where the chain stands
  // after an accept (fixes accepted so far, the errors the last fix was asked to cure); `armed` makes the watcher run.
  const [fix, setFix] = useState<{ round: number; count: number; sig: string }>();
  const heal = useRef<{ round: number; last?: string }>(undefined);
  const [armed, setArmed] = useState(false);
  // D4: what our design checks found in the files the last accepted change wrote. Shown, never fixed on its own.
  const [notes, setNotes] = useState<DesignNote[]>();
  // V5: on a blank site the first request gets a short plan to confirm before any code is written.
  const pendingPlan = pendingPlanOf(messages, node.id);
  const input = useRef<HTMLTextAreaElement>(null);
  const blank = isBlankSite(files, template);
  const cancelHeal = () => {
    heal.current = undefined;
    setArmed(false);
  };
  const draftFiles = drafting?.files;
  const writingPath = !proposal ? drafting?.writing?.path : undefined;
  const shown = useMemo(
    () => ({ ...files, ...(proposal ? proposal.files : { ...carried?.files, ...draftFiles }) }),
    [files, proposal, carried, draftFiles],
  );
  // The editor also shows the file being typed right now; the preview does not run half a file.
  const editorText = (p: string) =>
    !proposal && drafting?.writing?.path === p ? drafting.writing.contents : (shown[p] ?? "");
  const paths = useMemo(
    () => [...new Set([...Object.keys(shown), ...(writingPath ? [writingPath] : [])])].sort(),
    [shown, writingPath],
  );
  // Following the assistant's file is for watching; the person's own pick wins for the rest of the turn.
  const following = useRef<{ last?: string; picked: boolean }>({ picked: false });
  const pick = (path: string) => {
    following.current.picked = true;
    setOpen(path);
  };
  // A file that is gone (a draft that was dropped) cannot stay open.
  useEffect(() => {
    if (!(open in shown) && open !== writingPath && !busy) {
      const fallback = template.ai.context.at(-1)!;
      setOpen(fallback in shown ? fallback : (Object.keys(shown)[0] ?? open));
    }
  }, [open, shown, writingPath, busy, template]);
  const isGenerated = (p: string) => p === template.ai.apiClient || p === template.ai.contract;
  const readOnly = isGenerated(open) || !!proposal || busy;

  // ---- preview
  const frame = useRef<HTMLIFrameElement>(null);
  const runtime = useRef<PreviewRuntime>(undefined);
  const runId = useRef(0);
  const sent = useRef<Files>({});
  const latest = useRef(shown);
  latest.current = shown;
  // Build and runtime errors from the preview, which the assistant can read. Cleared on each (re)start.
  const errors = useRef<string[]>([]);
  const [errorCount, setErrorCount] = useState(0);
  // Errors from a half-written draft are not the project's: the preview may be missing a file that is on its way.
  const drafted = useRef(false);
  drafted.current = drafting !== undefined;
  // Errors dropped during a draft: the preview must be built once more when the draft is over, or they are lost.
  const dropped = useRef(false);
  const addError = useCallback((line: string) => {
    if (drafted.current) {
      dropped.current = true;
      return;
    }
    errors.current = [...errors.current.slice(-30), line];
    setErrorCount(errors.current.length);
  }, []);
  const addLog = useCallback(
    (line: string) => {
      setLog((l) => [...l.slice(-80), line]);
      if (line.startsWith("error in preview")) addError(line);
    },
    [addError],
  );

  const start = useCallback(async () => {
    if (!frame.current) return;
    const id = ++runId.current;
    // Restarting the preview ends an automatic chain.
    heal.current = undefined;
    setArmed(false);
    setUpdating(false);
    setPreview("starting");
    setLog([]);
    errors.current = [];
    setErrorCount(0);
    try {
      await runtime.current?.stop();
      if (runId.current !== id) return;
      const next = await createRuntime(template, backend, stackId ?? "", node.name);
      if (runId.current !== id) {
        void next.stop();
        return;
      }
      runtime.current = next;
      sent.current = { ...latest.current };
      await next.start(sent.current, frame.current, addLog);
      if (runId.current !== id) return;
      setPreview("running");
    } catch (err) {
      if (runId.current !== id) return;
      addLog(String(err));
      addError(String(err).slice(0, 2000));
      setPreview("failed");
    }
  }, [template, backend, stackId, node.name, addLog, addError]);

  // A client-side project previews instantly, so start it straight away. One that needs a dev
  // server takes a while and downloads a runtime, so that waits for the user to ask.
  useEffect(() => {
    if (template.preview === "bundler") void start();
    return () => {
      runId.current++;
      void runtime.current?.stop();
    };
  }, [template, start]);

  // Push edits (typed or proposed) into the running preview shortly after they stop.
  useEffect(() => {
    if (preview !== "running" || updating) return;
    const timer = window.setTimeout(() => {
      const changed: Files = {};
      for (const [path, contents] of Object.entries(shown)) {
        if (sent.current[path] !== contents) changed[path] = contents;
      }
      // A file the preview has but the project no longer shows (a dropped draft) is taken out of it.
      const removed = Object.keys(sent.current).filter((p) => !(p in shown));
      const resync = dropped.current && !drafted.current;
      if (Object.keys(changed).length === 0 && removed.length === 0 && !resync) return;
      if (!drafted.current) dropped.current = false;
      const id = runId.current;
      const active = runtime.current;
      if (!active) return;
      sent.current = { ...shown };
      // The errors shown are about what the preview runs now, not about an earlier state of it.
      errors.current = [];
      setErrorCount(0);
      setUpdating(true);
      active
        .update(changed, removed)
        .catch((err) => {
          if (runId.current !== id) return;
          addLog(String(err).split("\n")[0]!);
          addError(String(err).slice(0, 2000));
        })
        .finally(() => {
          if (runId.current === id) setUpdating(false);
        });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [shown, preview, updating, addLog, addError]);

  // ---- assistant
  const end = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolling follows these on purpose
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, proposal, live]);

  const sending = useRef(false);
  // Same idea for Accept: two clicks in one frame must not keep two undo points.
  const acceptLock = useRef(false);
  /** `mode` "build" sends a confirmed plan as the request; otherwise a blank site gets a plan first. */
  const send = async (text?: string, round?: number, mode?: "build") => {
    const typed = (text ?? draft).trim();
    const planning = round === undefined && mode !== "build" && blank && !proposal;
    const waiting = blank ? pendingPlan : undefined;
    const request = planning && waiting ? changeRequest(waiting, typed) : typed;
    const label = mode === "build" && pendingPlan ? pendingPlan.request : typed;
    // A ref, not only `busy`: two sends in the same frame both see busy as false.
    if (!request || busy || accepting || sending.current) return;
    if (!ai.connected) return setShowSettings(true);
    sending.current = true;
    // Anything the person sends ends an automatic chain; a fix round continues it.
    const healing =
      round !== undefined
        ? { round, count: errors.current.length, sig: errorSignature(errors.current) }
        : undefined;
    if (!healing) cancelHeal();
    setFix(undefined);
    setNotes(undefined);
    // A follow-up refines what is proposed instead of throwing it away; if the turn fails it comes back as it was.
    const previous = proposal;
    setCarried(previous);
    setProposal(undefined);
    // A request made by a button (a fix) must not wipe what the person is typing.
    if (text === undefined) setDraft("");
    following.current = { picked: false };
    const focus = node.id;
    const { append } = conversation.writer();
    const past = pastMessages(messages);
    append(message("user", mode === "build" ? "Build this plan." : typed, { focus }));
    if (planning) {
      try {
        const result = await run(({ model, signal, onEvent }) =>
          runAgent({
            model,
            graph,
            focus: {
              kind: "site",
              name: node.name,
              template,
              files,
              previewErrors: () => errors.current,
            },
            request,
            history: past,
            onEvent,
            signal,
            plan: true,
          }),
        );
        append(
          message("assistant", result.text || "No plan.", {
            steps: result.steps,
            focus,
            usage: result.usage,
            ...(result.text ? { plan: waiting?.request ?? typed } : {}),
          }),
        );
      } catch (err) {
        append(message("assistant", errorText(err), { error: true, focus }));
      } finally {
        sending.current = false;
      }
      return;
    }
    try {
      const result = await run(({ model, signal, onEvent }) =>
        runAgent({
          model,
          graph,
          focus: {
            kind: "site",
            name: node.name,
            template,
            files: { ...files, ...previous?.files },
            previewErrors: () => errors.current,
            ...(previous ? { proposed: Object.keys(previous.files) } : {}),
          },
          request,
          history: past,
          onEvent: (e) => {
            if (e.type !== "draft") return onEvent(e);
            setDrafting((prev) => ({
              files: keepDraft(prev?.files, e.files),
              ...(e.writing ? { writing: e.writing } : {}),
            }));
            // Follow the file being written, so the person watches the page appear; only when it changes,
            // and not once the person has picked a file themselves.
            const follow = e.writing?.path ?? Object.keys(e.files).at(-1);
            if (follow && follow !== following.current.last && !following.current.picked) {
              following.current.last = follow;
              setOpen(follow);
            }
          },
          signal,
        }),
      );
      // A turn that proposed nothing (a question) leaves the open proposal exactly as it was.
      if (!result.files && previous) {
        setProposal(previous);
        append(
          message("assistant", result.text || "No answer.", {
            steps: result.steps,
            focus,
            usage: result.usage,
          }),
        );
        return;
      }
      // What was proposed before, plus this turn's changes; a file put back to what the project has drops out.
      const merged: Files = { ...previous?.files, ...result.files?.files };
      for (const p of Object.keys(merged)) if (merged[p] === files[p]) delete merged[p];
      const proposed = result.files ? { ...result.files, files: merged } : undefined;
      const changed = Object.keys(merged);
      // The list names what this turn changed; the whole proposal is what is on screen.
      const thisTurn = Object.keys(result.files?.files ?? {}).filter((p) => p in merged);
      const reply = message(
        "assistant",
        result.text || (thisTurn.length ? "Proposed files:" : "No answer."),
        {
          ...(thisTurn.length
            ? { list: thisTurn.map((p) => `${p in files ? "Change" : "Add"} ${p}`) }
            : {}),
          steps: [
            ...result.steps,
            ...(proposed?.rejected.length ? [`Left out: ${proposed.rejected.join("; ")}`] : []),
          ],
          focus,
          usage: result.usage,
        },
      );
      if (proposed && changed.length > 0) {
        setProposal({
          ...proposed,
          // The undo point is named after what the person asked for, not the long plan text.
          request: previous ? `${previous.request}, then: ${label}` : label,
          messageId: reply.id,
          base: Object.fromEntries(changed.map((p) => [p, files[p] ?? ""])),
        });
        // The person's own pick stays; otherwise show what this turn changed.
        if (!following.current.picked) setOpen(thisTurn[0] ?? changed[0]!);
        setShowDiff(true);
        setFix(healing);
      }
      if (!proposed || changed.length === 0) cancelHeal();
      append(reply);
    } catch (err) {
      cancelHeal();
      // A build that failed leaves the plan to confirm again.
      if (previous) setProposal(previous);
      append(message("assistant", errorText(err), { error: true, focus }));
    } finally {
      // The proposal (or nothing) replaces the draft.
      setDrafting(undefined);
      setCarried(undefined);
      sending.current = false;
    }
  };

  // After an accept, wait until the preview has settled (no change to the files or the errors for a while),
  // then let the assistant propose a fix, a bounded number of times. The fix is a proposal like any other.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `send` is read at fire time; the listed values restart the quiet time
  useEffect(() => {
    if (
      !armed ||
      preview !== "running" ||
      updating ||
      busy ||
      accepting ||
      proposal ||
      sending.current
    )
      return;
    // Do not take the text the person is typing: a round clears the box.
    if (draft.trim()) return;
    const timer = window.setTimeout(() => {
      const chain = heal.current;
      if (!chain) return;
      const step = nextHeal({ round: chain.round, errors: errors.current, last: chain.last });
      if (step.action === "stop") return cancelHeal();
      setArmed(false);
      void send(healMessage(step.round, errors.current.length), step.round);
    }, healQuietMs(template.preview));
    return () => window.clearTimeout(timer);
  }, [
    armed,
    preview,
    updating,
    busy,
    accepting,
    proposal,
    shown,
    files,
    messages,
    errorCount,
    draft,
  ]);

  /** Take one file out of the open proposal (the model cannot revert a file it has carried); the rest stays. */
  const dropFile = (path: string) => {
    if (!proposal || accepting) return;
    const rest = Object.keys(proposal.files).filter((p) => p !== path);
    if (rest.length === 0) {
      cancelHeal();
      setFix(undefined);
      return setProposal(undefined);
    }
    setProposal({
      ...proposal,
      files: Object.fromEntries(rest.map((p) => [p, proposal.files[p]!])),
      base: Object.fromEntries(rest.map((p) => [p, proposal.base[p] ?? ""])),
    });
    if (open === path) setOpen(rest[0]!);
  };

  /** A change from the toolbar (a look, the kit): shown as a proposal like the assistant's, to accept or not. */
  const proposeFiles = (changed: Files, request: string) => {
    const next = mergeToolbarProposal(files, proposal, changed, request);
    if (!next) {
      cancelHeal();
      setFix(undefined);
      setProposal(undefined);
      return;
    }
    setProposal(next);
    const nextPaths = Object.keys(next.files);
    if (template.kit.theme in changed && template.kit.theme in next.files) {
      setOpen(template.kit.theme);
    } else if (!(open in next.files)) {
      setOpen(nextPaths[0]!);
    }
    setShowDiff(true);
  };
  const hasKit = template.kit.theme in shown;
  // The kit pieces added after a site was made; any missing one offers "Update the design kit".
  const pieces = siteHas(template, shown);
  const look = lookOf(shown[template.kit.theme]);
  // The looks dealt for this site's subject, as the sync seeded it: offered first.
  const suggested = useMemo(
    () => dealLooks(lookSubject(graph.app.name, node.name)),
    [graph.app.name, node.name],
  );

  const before = files[open] ?? "";
  const diff = useMemo(
    () =>
      proposal && open in proposal.files ? lineDiff(before, proposal.files[open]!) : undefined,
    [proposal, open, before],
  );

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
        <span className="wb-bar-end">
          {hasKit && !(pieces.layout && pieces.motion && pieces.data) && (
            <button
              type="button"
              disabled={busy || accepting || !!proposal}
              title="Adds the kit pieces this site was made without (layout pieces, motion classes, data pieces). Shown as a change to accept."
              onClick={() => proposeFiles(kitUpgrade(template.kit, shown), "Update the design kit")}
            >
              Update the design kit
            </button>
          )}
          {hasKit ? (
            <label className="wb-look">
              Look
              <select
                value={look ?? ""}
                disabled={busy || accepting}
                onChange={(e) => {
                  const id = e.target.value;
                  if (!id) return;
                  proposeFiles(
                    applyLook(template.kit, shown, id),
                    `Switch the look to ${lookById(id).label}`,
                  );
                }}
              >
                {!look && <option value="">Custom</option>}
                <optgroup label="Suggested for this site">
                  {suggested.map((l) => (
                    <option key={l.id} value={l.id} title={l.description}>
                      {l.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="All looks">
                  {LOOKS.filter((l) => !suggested.includes(l)).map((l) => (
                    <option key={l.id} value={l.id} title={l.description}>
                      {l.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={busy || accepting || !!proposal}
              title="Adds a theme file (the site's look) and ready-made components, and loads them. Shown as a change to accept."
              onClick={() => proposeFiles(kitUpgrade(template.kit, files), "Add the design kit")}
            >
              Add the design kit
            </button>
          )}
        </span>
      </div>

      <nav className="wb-files" aria-label="Files">
        {paths.map((path) => (
          <button
            type="button"
            key={path}
            className={path === open ? "on" : ""}
            style={{ paddingLeft: 10 + 10 * (path.split("/").length - 1) }}
            onClick={() => pick(path)}
            title={path}
          >
            {path.split("/").at(-1)}
            {(proposal ?? carried)?.files[path] !== undefined && (
              <span className="tag">proposed</span>
            )}
            {isGenerated(path) && <span className="tag">generated</span>}
          </button>
        ))}
      </nav>

      <div className="wb-editor">
        <div className="bar">
          <span>{open}</span>
          <span>
            {diff ? (
              <>
                <span className="diff-stat">
                  +{diffStat(diff).added} −{diffStat(diff).removed}
                </span>{" "}
                <button type="button" onClick={() => setShowDiff((v) => !v)}>
                  {showDiff ? "Show file" : "Show changes"}
                </button>
                <button
                  type="button"
                  disabled={accepting}
                  onClick={() => dropFile(open)}
                  title="Leave this file out of the proposal; the project keeps its own version"
                >
                  Drop
                </button>
              </>
            ) : isGenerated(open) ? (
              "generated from the canvas · read-only"
            ) : drafting || carried ? (
              "draft · nothing is saved until you accept"
            ) : proposal ? (
              "proposal · accept or discard to edit"
            ) : (
              "editable"
            )}
          </span>
        </div>
        {diff && showDiff ? (
          <pre className="wb-diff" title={`Proposed changes to ${open}`}>
            {diff.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed rendering of one diff
              <div key={i} className={`d-${line.kind}`}>
                <span className="d-sign">
                  {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                </span>
                {line.text || " "}
              </div>
            ))}
          </pre>
        ) : (
          <CodeEditor
            path={open}
            readOnly={readOnly}
            value={editorText(open)}
            yText={readOnly ? undefined : getCollabFileText?.(open)}
            onChange={(next) => onWrite({ [open]: next })}
          />
        )}
      </div>

      <div className="wb-right">
        <div className="wb-preview">
          <div className="bar">
            <span>
              Preview ·{" "}
              {preview === "starting" ? (
                <Busy label="Starting…" />
              ) : preview === "running" && updating ? (
                <Busy label="Updating…" />
              ) : (
                status
              )}
            </span>
            {errorCount > 0 && !busy && (
              <button
                type="button"
                className="primary"
                onClick={() => void send("The preview shows errors. Read them and fix the cause.")}
                title="Ask the assistant to read the preview's errors and fix them"
              >
                Fix {errorCount} error{errorCount > 1 ? "s" : ""}
              </button>
            )}
            <button type="button" onClick={() => void start()} disabled={preview === "starting"}>
              {preview === "idle" ? "Start" : "Restart"}
            </button>
          </div>
          {preview === "idle" && template.preview === "node" && (
            <div className="wb-note">
              {backend.capabilities.remotePreviews ? (
                <>
                  {template.label} needs a Node dev server. Starting the preview boots an isolated
                  remote sandbox container for this workspace.
                </>
              ) : (
                <>
                  {template.label} needs a dev server. Starting the preview runs one inside this
                  browser tab with WebContainers (a StackBlitz runtime, local non-commercial use).
                  The first start installs the project's packages, usually in under a minute; later
                  starts in this tab take seconds.
                </>
              )}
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
                {blank && !busy && (
                  <div className="starters">
                    {STARTERS.map((st) => (
                      <button
                        key={st.label}
                        type="button"
                        onClick={() => {
                          setDraft(st.text);
                          input.current?.focus();
                        }}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {messages.map((m) => (
              <MessageView key={m.id} message={m} siteName={siteName} goBack={goBack(m.id)} />
            ))}
            {live && <LiveView live={live} idle="Writing…" />}
            {blank && pendingPlan && !busy && !proposal && (
              <div className="proposal">
                <div className="sub">Nothing is written until you accept the page.</div>
                <button
                  type="button"
                  className="primary"
                  onClick={() => void send(buildRequest(pendingPlan), undefined, "build")}
                >
                  Build this plan
                </button>
                <button type="button" onClick={() => input.current?.focus()}>
                  Change the plan
                </button>
              </div>
            )}
            {notes && notes.length > 0 && !proposal && !busy && (
              <div className="proposal">
                <div className="sub">
                  Design notes on this change, from ezzo-low's own checks. Where your request asked
                  for one of these, keep it.
                </div>
                <ul className="wb-notes">
                  {notes.map((n) => (
                    <li key={n.rule}>
                      {n.text} <span className="sub">({n.files.join(", ")})</span>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="primary"
                  title="Asks the assistant for one change that fixes these. Shown as a change to accept."
                  onClick={() => void send(designFixRequest(notes))}
                >
                  Fix these
                </button>
                <button type="button" onClick={() => setNotes(undefined)}>
                  Dismiss
                </button>
              </div>
            )}
            {proposal && (
              <div className="proposal">
                {!proposal.messageId && <div className="sub">{proposal.request}</div>}
                {fix && (
                  <div className="sub">
                    Fix for {fix.count} preview error{fix.count > 1 ? "s" : ""}, round {fix.round}{" "}
                    of {HEAL_ROUNDS}
                  </div>
                )}
                {proposal.rejected.length > 0 && (
                  <div className="sub">Not allowed, left out: {proposal.rejected.join("; ")}</div>
                )}
                <button
                  type="button"
                  className="primary"
                  disabled={accepting}
                  onClick={() => {
                    if (acceptLock.current) return;
                    acceptLock.current = true;
                    const accepted = proposal;
                    const chain = fix;
                    setAccepting(true);
                    void onAccept(
                      accepted.files,
                      accepted.base,
                      accepted.request,
                      accepted.messageId,
                    )
                      .then((ok) => {
                        if (!ok) return;
                        setProposal((p) => (p === accepted ? undefined : p));
                        // Watch the preview: a fix continues the chain, any other accept starts one.
                        setFix(undefined);
                        // Only the assistant's own proposals: a look or the kit (no message) is not for auto-fixing.
                        if (!accepted.messageId) return;
                        setNotes(changeNotes(template.kit, files, accepted.files));
                        heal.current = chain
                          ? { round: chain.round, last: chain.sig }
                          : { round: 0 };
                        setArmed(true);
                      })
                      .finally(() => {
                        acceptLock.current = false;
                        setAccepting(false);
                      });
                  }}
                >
                  Accept
                </button>
                <button
                  type="button"
                  disabled={accepting}
                  onClick={() => {
                    cancelHeal();
                    setFix(undefined);
                    setProposal(undefined);
                  }}
                >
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
              ref={input}
              aria-label="Message to the assistant"
              placeholder={
                ai.connected
                  ? "Describe a screen or a change"
                  : "Connect OpenRouter or add an API key first"
              }
              value={draft}
              rows={2}
              onChange={(e) => {
                setDraft(e.target.value);
                cancelHeal();
              }}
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
              {busy ? (
                <button
                  type="button"
                  onClick={() => {
                    cancelHeal();
                    stop();
                  }}
                >
                  Stop
                </button>
              ) : (
                <button type="submit" className="primary" disabled={!draft.trim()}>
                  Send
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
