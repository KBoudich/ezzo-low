import {
  type Draft,
  enhancePrompt,
  modelFrom,
  type PromptImage,
  runAgent,
  siteHas,
} from "@ezzo-low/ai";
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
import { ModelPicker, SettingsForm, useAiConnection, useSettings } from "./settings";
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
type PreviewState = "idle" | "starting" | "running" | "expired" | "failed";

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
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  // Bolt-grade Vibe Studio state: preview-first tabs, responsive viewport, console drawer, vibe auto-apply, multimodal screenshots & prompt enhancer
  const [tab, setTab] = useState<"preview" | "code" | "diff">("preview");
  const [viewport, setViewport] = useState<"desktop" | "tablet" | "mobile">("desktop");
  const [showConsole, setShowConsole] = useState(false);
  const [consoleTab, setConsoleTab] = useState<"logs" | "api">("logs");
  // Full-stack Live Preview Bridge: toggle Mock API (persistent localStorage) vs Live API (Dev stage / custom URL) + live API Inspector
  const apiStorageKey = `ezzo-low.apiBridge.${stackId ?? "local"}.${node.id}`;
  const [apiMode, setApiMode] = useState<"mock" | "live">(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(apiStorageKey) ?? "null") as {
        mode?: string;
      } | null;
      return saved?.mode === "live" ? "live" : "mock";
    } catch {
      return "mock";
    }
  });
  const [liveApiUrl, setLiveApiUrl] = useState<string>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(apiStorageKey) ?? "null") as {
        baseUrl?: string;
      } | null;
      return typeof saved?.baseUrl === "string" ? saved.baseUrl : "";
    } catch {
      return "";
    }
  });
  const [devApiUrl, setDevApiUrl] = useState<string | null>(null);
  const [showApiPop, setShowApiPop] = useState(false);
  const [apiTraces, setApiTraces] = useState<
    {
      id: string;
      method: string;
      path: string;
      mode: "mock" | "live";
      status: number;
      ms: number;
      ok: boolean;
      requestBody?: unknown;
      responseBody?: unknown;
      error?: string;
    }[]
  >([]);
  const apiPopRef = useRef<HTMLDivElement>(null);
  const [vibeMode, setVibeMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ezzo-low.vibeMode") !== "false";
    } catch {
      return true;
    }
  });
  const [images, setImages] = useState<PromptImage[]>([]);
  const [enhancing, setEnhancing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const toggleVibeMode = (next: boolean) => {
    setVibeMode(next);
    try {
      localStorage.setItem("ezzo-low.vibeMode", String(next));
    } catch {
      // ignore storage restrictions
    }
  };

  const attachImageFiles = useCallback((fileList: FileList | File[]) => {
    const incoming = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    for (const file of incoming.slice(0, 4)) {
      if (file.size > 4 * 1024 * 1024) continue;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          const dataUrl = reader.result;
          setImages((prev) => [
            ...prev.slice(-3),
            { dataUrl, name: file.name || "screenshot.png" },
          ]);
        }
      };
      reader.readAsDataURL(file);
    }
  }, []);

  const handleEnhance = useCallback(async () => {
    const raw = draft.trim();
    if (!raw || busy || enhancing) return;
    if (!ai.connected) return setShowSettings(true);
    setEnhancing(true);
    try {
      const model = modelFrom({
        apiKey: ai.apiKey,
        model: settings.model,
        provider: settings.provider,
        baseUrl: ai.baseUrl,
        fetch: ai.fetch,
      });
      const improved = await enhancePrompt({ model, draft: raw, template, files });
      if (improved) setDraft(improved);
      input.current?.focus();
    } catch {
      // Keep original draft on transient provider error
    } finally {
      setEnhancing(false);
    }
  }, [draft, busy, enhancing, ai, settings.model, settings.provider, template, files]);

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
      if (line.startsWith("preview expired:")) setPreview("expired");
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
      const liveUrl =
        (next as { previewUrl?: string | null }).previewUrl ??
        (frame.current?.src?.startsWith("http") ? frame.current.src : null);
      setPreviewUrl(liveUrl);
      setPreview("running");
    } catch (err) {
      if (runId.current !== id) return;
      addLog(String(err));
      addError(String(err).slice(0, 2000));
      setPreview("failed");
    }
  }, [template, backend, stackId, node.name, addLog, addError]);

  // Auto-detect deployed Dev stage API URL for this stack (when running locally with SST dev stage)
  useEffect(() => {
    if (!stackId || backend.mode !== "local") return;
    let cancelled = false;
    backend.api
      .devView(stackId)
      .then((view) => {
        if (cancelled || !view.deployed) return;
        const apiOut = view.urls.find(
          (o) =>
            /^https?:\/\//.test(o.url) &&
            /api|gateway|worker|url/i.test(o.label) &&
            !o.label.toLowerCase().includes(node.name.toLowerCase()),
        );
        if (apiOut) {
          setDevApiUrl(apiOut.url);
          setLiveApiUrl((prev) => prev || apiOut.url);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [stackId, backend, node.name]);

  const pushApiConfig = useCallback(() => {
    try {
      frame.current?.contentWindow?.postMessage(
        {
          type: "ezzo-api-config",
          mode: apiMode,
          ...(apiMode === "live" && liveApiUrl.trim() ? { baseUrl: liveApiUrl.trim() } : {}),
        },
        "*",
      );
    } catch {
      // ignore cross-origin postMessage errors before iframe boots
    }
  }, [apiMode, liveApiUrl]);

  useEffect(() => {
    try {
      localStorage.setItem(
        apiStorageKey,
        JSON.stringify({ mode: apiMode, baseUrl: liveApiUrl.trim() }),
      );
    } catch {}
    pushApiConfig();
  }, [apiStorageKey, apiMode, liveApiUrl, pushApiConfig]);

  // Receive live API call traces emitted by the preview's generated api.ts
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as {
        type?: string;
        id?: string;
        method?: string;
        path?: string;
        mode?: "mock" | "live";
        status?: number;
        ms?: number;
        ok?: boolean;
        requestBody?: unknown;
        responseBody?: unknown;
        error?: string;
      } | null;
      if (msg?.type !== "ezzo-api-trace" || !msg.method || !msg.path) return;
      setApiTraces((prev) => [
        {
          id: msg.id ?? `${Date.now()}-${prev.length}`,
          method: msg.method!,
          path: msg.path!,
          mode: msg.mode === "live" ? "live" : "mock",
          status: typeof msg.status === "number" ? msg.status : 0,
          ms: typeof msg.ms === "number" ? msg.ms : 0,
          ok: Boolean(msg.ok),
          ...(msg.requestBody !== undefined ? { requestBody: msg.requestBody } : {}),
          ...(msg.responseBody !== undefined ? { responseBody: msg.responseBody } : {}),
          ...(msg.error ? { error: msg.error } : {}),
        },
        ...prev.slice(0, 49),
      ]);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (!showApiPop) return;
    const onDown = (e: MouseEvent) => {
      if (apiPopRef.current && !apiPopRef.current.contains(e.target as Node)) setShowApiPop(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowApiPop(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showApiPop]);

  const resetMockDb = useCallback(() => {
    try {
      frame.current?.contentWindow?.postMessage({ type: "ezzo-api-reset" }, "*");
    } catch {}
    if (frame.current?.src) {
      const base = frame.current.src.split(/[?&]_r=/)[0]!;
      const sep = base.includes("?") ? "&" : "?";
      frame.current.src = `${base}${sep}_r=${Date.now()}`;
    }
    setShowApiPop(false);
  }, []);

  // Auto-start client bundler previews AND warm Cloudflare Container SSR previews immediately on open.
  // Local WebContainers remain opt-in to avoid heavy browser boot until requested.
  useEffect(() => {
    if (template.preview === "bundler" || backend.capabilities.remotePreviews) void start();
    return () => {
      runId.current++;
      void runtime.current?.stop();
    };
  }, [template, backend.capabilities.remotePreviews, start]);

  // Push edits (typed or proposed) into the running (or expired) preview shortly after they stop.
  useEffect(() => {
    if ((preview !== "running" && preview !== "expired") || updating) return;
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
        .then(() => {
          if (runId.current === id) setPreview("running");
        })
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
    // In Vibe Mode (Auto-apply), skip the 2-turn Plan gate and stream directly into live code + preview!
    const planning = !vibeMode && round === undefined && mode !== "build" && blank && !proposal;
    const waiting = blank ? pendingPlan : undefined;
    const request = planning && waiting ? changeRequest(waiting, typed) : typed;
    const label = mode === "build" && pendingPlan ? pendingPlan.request : typed;
    const attachedImages = text === undefined ? images : [];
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
    if (text === undefined) {
      setDraft("");
      setImages([]);
    }
    following.current = { picked: false };
    const focus = node.id;
    const { append } = conversation.writer();
    const past = pastMessages(messages);
    append(
      message(
        "user",
        mode === "build"
          ? "Build this plan."
          : attachedImages.length > 0
            ? `${typed} [${attachedImages.length} image${attachedImages.length > 1 ? "s" : ""} attached]`
            : typed,
        { focus },
      ),
    );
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
          ...(attachedImages.length > 0 ? { images: attachedImages } : {}),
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
        const nextProposal: FileProposal = {
          ...proposed,
          // The undo point is named after what the person asked for, not the long plan text.
          request: previous ? `${previous.request}, then: ${label}` : label,
          messageId: reply.id,
          base: Object.fromEntries(changed.map((p) => [p, files[p] ?? ""])),
        };
        // The person's own pick stays; otherwise show what this turn changed.
        if (!following.current.picked) setOpen(thisTurn[0] ?? changed[0]!);
        append(reply);
        if (vibeMode && proposed.rejected.length === 0) {
          // Vibe Mode (Auto-apply): immediately commit files with a 1-click Undo checkpoint on `reply.id`
          setAccepting(true);
          void onAccept(
            nextProposal.files,
            nextProposal.base,
            nextProposal.request,
            nextProposal.messageId,
          )
            .then((ok) => {
              if (!ok) {
                setProposal(nextProposal);
                setShowDiff(true);
                return;
              }
              // Filter out dashboard-hostile false positives (card-soup / invented-stat) in Vibe Mode
              const rawNotes = changeNotes(template.kit, files, nextProposal.files);
              setNotes(
                rawNotes.filter((n) => n.rule !== "card-soup" && n.rule !== "invented-stat"),
              );
              heal.current = healing ? { round: healing.round, last: healing.sig } : { round: 0 };
              setArmed(true);
              setTab("preview");
            })
            .finally(() => setAccepting(false));
          return;
        }
        setProposal(nextProposal);
        setShowDiff(true);
        setFix(healing);
        return;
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
      : preview === "expired"
        ? "Expired (20m limit)"
        : preview === "starting"
          ? "Starting…"
          : preview === "failed"
            ? "Failed to start"
            : "Not started";

  const proposalCount = proposal ? Object.keys(proposal.files).length : 0;
  const draftPaths = draftFiles ? Object.keys(draftFiles) : [];

  return (
    <div className="workbench">
      <div className="wb-bar">
        <button type="button" onClick={onClose}>
          ← Canvas
        </button>
        <b>{node.name}</b>
        <span className="pill">{template.label}</span>
        <div className="wb-tabs" role="tablist" aria-label="Workspace view">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "preview"}
            className={tab === "preview" ? "on" : ""}
            onClick={() => setTab("preview")}
          >
            Preview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "code"}
            className={tab === "code" ? "on" : ""}
            onClick={() => setTab("code")}
          >
            Code
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "diff"}
            className={tab === "diff" ? "on" : ""}
            onClick={() => {
              setTab("diff");
              setShowDiff(true);
            }}
          >
            Diff
            {proposalCount > 0 && <span className="wb-badge">{proposalCount}</span>}
          </button>
        </div>
        <span className="wb-bar-end">
          <label
            className="wb-vibe-toggle"
            title="Auto-apply AI changes directly to the live preview (every turn still saves a 1-click Undo checkpoint)"
          >
            <input
              type="checkbox"
              checked={vibeMode}
              onChange={(e) => toggleVibeMode(e.target.checked)}
            />
            Auto-apply
          </label>
          {hasKit && !(pieces.layout && pieces.motion && pieces.data) && (
            <button
              type="button"
              disabled={busy || accepting || !!proposal}
              title="Adds the kit pieces this site was made without (layout pieces, motion classes, data pieces). Shown as a change to accept."
              onClick={() => {
                proposeFiles(kitUpgrade(template.kit, shown), "Update the design kit");
                setTab("diff");
              }}
            >
              Update kit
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
              onClick={() => {
                proposeFiles(kitUpgrade(template.kit, files), "Add the design kit");
                setTab("diff");
              }}
            >
              Add design kit
            </button>
          )}
          <button
            type="button"
            className={showConsole ? "primary" : ""}
            onClick={() => setShowConsole((s) => !s)}
            title="Toggle live dev server & build console"
          >
            Console
            {errorCount > 0 && <span className="wb-badge err">{errorCount}</span>}
          </button>
        </span>
      </div>

      {/* Left Column: Full-height AI Vibe Chat */}
      <div className="wb-chat-col">
        <div className="chat">
          <div className="chat-head">
            <ModelPicker />
            <button type="button" onClick={() => setShowSettings((s) => !s)}>
              {showSettings ? "Hide key" : ai.connected ? "Key ✓" : "Connect AI"}
            </button>
          </div>
          {showSettings && <SettingsForm />}
          <div className="chat-log">
            {messages.length === 0 && (
              <div className="sub">
                Describe any page, layout, or change — or paste a reference screenshot directly into
                the box below. Your backend API routes are wired automatically through the generated
                client.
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
            {live && (
              <>
                <LiveView live={live} idle="Building…" />
                {(draftPaths.length > 0 || writingPath) && (
                  <div className="wb-artifact">
                    <div className="wb-artifact-head">
                      <span>Streaming files</span>
                      <span>
                        {draftPaths.length +
                          (writingPath && !draftPaths.includes(writingPath) ? 1 : 0)}{" "}
                        file(s)
                      </span>
                    </div>
                    <ul>
                      {draftPaths.map((p) => (
                        <li key={p} className="done">
                          {p}
                        </li>
                      ))}
                      {writingPath && !draftPaths.includes(writingPath) && (
                        <li className="writing">Writing {writingPath}…</li>
                      )}
                    </ul>
                  </div>
                )}
              </>
            )}
            {!vibeMode && blank && pendingPlan && !busy && !proposal && (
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
                  title="Asks the assistant for one change that fixes these."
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
                        setFix(undefined);
                        if (!accepted.messageId) return;
                        setNotes(changeNotes(template.kit, files, accepted.files));
                        heal.current = chain
                          ? { round: chain.round, last: chain.sig }
                          : { round: 0 };
                        setArmed(true);
                        setTab("preview");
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
          {images.length > 0 && (
            <div className="wb-attachments">
              {images.map((img, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: short ephemeral attachment strip
                <span key={i} className="wb-attach-chip">
                  <img src={img.dataUrl} alt={img.name ?? "Attachment"} />
                  <span>{(img.name ?? "image").slice(0, 18)}</span>
                  <button
                    type="button"
                    aria-label="Remove image"
                    onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <form
            className="chat-input"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files) attachImageFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <textarea
              ref={input}
              aria-label="Message to the assistant"
              placeholder={
                ai.connected
                  ? "Describe a screen, paste a screenshot, or ask for a change…"
                  : "Connect OpenRouter or add an API key first"
              }
              value={draft}
              rows={3}
              onPaste={(e) => {
                const items = e.clipboardData?.files;
                if (items && items.length > 0) {
                  const hasImg = Array.from(items).some((f) => f.type.startsWith("image/"));
                  if (hasImg) {
                    e.preventDefault();
                    attachImageFiles(items);
                  }
                }
              }}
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
              <div className="wb-preview-bar-group">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach a reference screenshot or UI mockup (or paste directly)"
                >
                  + Image
                </button>
                <button
                  type="button"
                  disabled={!draft.trim() || busy || enhancing}
                  onClick={() => void handleEnhance()}
                  title="Expand your short prompt into a structured, design-aware specification"
                >
                  {enhancing ? "Enhancing…" : "✨ Enhance"}
                </button>
              </div>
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

      {/* Right Column: Full-Height Preview / Code / Diff + Toggleable Console */}
      <div className="wb-workspace">
        <div className="wb-workspace-main">
          {/* Preview stays mounted even on Code/Diff tabs so switching never reloads the iframe */}
          <div className={`wb-preview${tab !== "preview" ? " hidden-tab" : ""}`}>
            <div className="bar">
              <span className="wb-preview-bar-group">
                Preview ·{" "}
                {preview === "starting" ? (
                  <Busy label="Starting…" />
                ) : preview === "running" && updating ? (
                  <Busy label="Updating…" />
                ) : (
                  status
                )}
                {preview === "running" && previewUrl && (
                  <a
                    className="wb-url-pill"
                    href={previewUrl}
                    target="_blank"
                    rel="noreferrer"
                    title={`Open live preview in new tab: ${previewUrl}`}
                  >
                    {previewUrl.replace(/^https?:\/\//, "")} ↗
                  </a>
                )}
              </span>
              <div className="wb-vp-group">
                {(["desktop", "tablet", "mobile"] as const).map((vp) => (
                  <button
                    key={vp}
                    type="button"
                    className={viewport === vp ? "on" : ""}
                    onClick={() => setViewport(vp)}
                  >
                    {vp === "desktop" ? "Desktop" : vp === "tablet" ? "Tablet" : "Mobile"}
                  </button>
                ))}
              </div>
              <span className="wb-preview-bar-group">
                <div className="wb-api-wrap" ref={apiPopRef}>
                  <button
                    type="button"
                    className={`wb-api-pill${apiMode === "live" && liveApiUrl.trim() ? " live" : ""}`}
                    onClick={() => setShowApiPop((v) => !v)}
                    title={
                      apiMode === "live" && liveApiUrl.trim()
                        ? `Live API: ${liveApiUrl.trim()}`
                        : "In-browser persistent Mock API (click to switch to Live API or reset)"
                    }
                  >
                    <span
                      className={`wb-api-dot${apiMode === "live" && liveApiUrl.trim() ? " live" : ""}`}
                      aria-hidden="true"
                    />
                    {apiMode === "live" && liveApiUrl.trim() ? "Live API" : "Mock API"}
                    {apiTraces.length > 0 && (
                      <span className="wb-api-count">{apiTraces.length}</span>
                    )}
                  </button>
                  {showApiPop && (
                    <div className="wb-api-pop">
                      <div className="wb-api-pop-title">Preview API Bridge</div>
                      <div className="wb-api-modes">
                        <button
                          type="button"
                          className={apiMode === "mock" ? "on" : ""}
                          onClick={() => setApiMode("mock")}
                        >
                          Mock API
                        </button>
                        <button
                          type="button"
                          className={apiMode === "live" ? "on" : ""}
                          onClick={() => setApiMode("live")}
                        >
                          Live API
                        </button>
                      </div>
                      {apiMode === "mock" ? (
                        <div className="wb-api-pop-body">
                          <div className="sub">
                            Calls to <code>api.*</code> run against a persistent in-browser mock
                            store (survives reloads).
                          </div>
                          <div className="wb-api-pop-actions">
                            <button type="button" onClick={resetMockDb}>
                              Reset mock data
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConsoleTab("api");
                                setShowConsole(true);
                                setShowApiPop(false);
                              }}
                            >
                              Inspect calls ({apiTraces.length})
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="wb-api-pop-body">
                          <label className="field stacked">
                            <span>API base URL (Dev stage or deployed URL)</span>
                            <input
                              type="url"
                              placeholder="https://xyz.execute-api.us-east-1.amazonaws.com"
                              value={liveApiUrl}
                              onChange={(e) => setLiveApiUrl(e.target.value)}
                            />
                          </label>
                          <div className="wb-api-pop-actions">
                            {devApiUrl && liveApiUrl !== devApiUrl && (
                              <button type="button" onClick={() => setLiveApiUrl(devApiUrl)}>
                                Use Dev stage URL
                              </button>
                            )}
                            <button
                              type="button"
                              className="primary"
                              disabled={!liveApiUrl.trim()}
                              onClick={() => {
                                pushApiConfig();
                                if (frame.current?.src) {
                                  const base = frame.current.src.split(/[?&]_r=/)[0]!;
                                  const sep = base.includes("?") ? "&" : "?";
                                  frame.current.src = `${base}${sep}_r=${Date.now()}`;
                                }
                                setShowApiPop(false);
                              }}
                            >
                              Apply &amp; reload
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {errorCount > 0 && !busy && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() =>
                      void send("The preview shows errors. Read them and fix the cause.")
                    }
                    title="Ask the assistant to read the preview's errors and fix them"
                  >
                    Fix {errorCount} error{errorCount > 1 ? "s" : ""}
                  </button>
                )}
                {preview === "running" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!frame.current?.src) return;
                      const base = frame.current.src.split(/[?&]_r=/)[0]!;
                      const sep = base.includes("?") ? "&" : "?";
                      frame.current.src = `${base}${sep}_r=${Date.now()}`;
                    }}
                    title="Reload preview"
                  >
                    ↻
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void start()}
                  disabled={preview === "starting"}
                >
                  {preview === "idle" ? "Start" : "Restart"}
                </button>
              </span>
            </div>
            {preview === "idle" && template.preview === "node" && (
              <div className="wb-note">
                {backend.capabilities.remotePreviews ? (
                  <>Booting isolated Cloudflare Container preview for {template.label}…</>
                ) : (
                  <>
                    {template.label} needs a dev server. Click <b>Start</b> to run it locally with
                    WebContainers (StackBlitz local non-commercial runtime).
                  </>
                )}
              </div>
            )}
            <div className={`wb-stage vp-${viewport}`}>
              <iframe
                ref={frame}
                title="Preview"
                className={preview === "idle" ? "hidden" : ""}
                onLoad={pushApiConfig}
              />
            </div>
            {(preview === "starting" || preview === "failed") && log.length > 0 && (
              <pre className="wb-log">{log.slice(-10).join("\n")}</pre>
            )}
          </div>

          {tab !== "preview" && (
            <div className="wb-code-split">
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
                        <button
                          type="button"
                          onClick={() => {
                            const nextShow = !showDiff;
                            setShowDiff(nextShow);
                            setTab(nextShow ? "diff" : "code");
                          }}
                        >
                          {tab === "diff" && showDiff ? "Show file" : "Show changes"}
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
                {tab === "diff" && diff ? (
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
            </div>
          )}
        </div>

        {showConsole && (
          <div className="wb-console">
            <div className="bar">
              <span className="wb-console-tabs">
                <button
                  type="button"
                  className={consoleTab === "logs" ? "on" : ""}
                  onClick={() => setConsoleTab("logs")}
                >
                  Logs ({log.length}
                  {errorCount > 0 ? ` · ${errorCount} err` : ""})
                </button>
                <button
                  type="button"
                  className={consoleTab === "api" ? "on" : ""}
                  onClick={() => setConsoleTab("api")}
                >
                  API Calls ({apiTraces.length})
                </button>
              </span>
              <span className="wb-preview-bar-group">
                {consoleTab === "logs" && errorCount > 0 && !busy && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() =>
                      void send("The preview shows errors. Read them and fix the cause.")
                    }
                  >
                    Fix with AI
                  </button>
                )}
                {consoleTab === "api" && apiMode === "mock" && (
                  <button type="button" onClick={resetMockDb}>
                    Reset mock DB
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (consoleTab === "api") {
                      setApiTraces([]);
                    } else {
                      setLog([]);
                      errors.current = [];
                      setErrorCount(0);
                    }
                  }}
                >
                  Clear
                </button>
                <button type="button" onClick={() => setShowConsole(false)}>
                  ×
                </button>
              </span>
            </div>
            <div className="wb-console-body">
              {consoleTab === "api" ? (
                apiTraces.length === 0 ? (
                  <span className="muted">
                    No API calls yet. Interact with the preview to trace requests through{" "}
                    <code>{template.ai.apiClient}</code>.
                  </span>
                ) : (
                  apiTraces.map((t) => (
                    <details key={t.id} className={`wb-api-trace${t.ok ? "" : " err"}`}>
                      <summary>
                        <span className={`wb-api-method m-${t.method.toLowerCase()}`}>
                          {t.method}
                        </span>
                        <span className="wb-api-path">{t.path}</span>
                        <span className={`wb-api-status${t.ok ? " ok" : " err"}`}>
                          {t.status || "ERR"} {t.mode.toUpperCase()}
                        </span>
                        <span className="wb-api-ms">{t.ms}ms</span>
                      </summary>
                      <div className="wb-api-detail">
                        {t.requestBody !== undefined && (
                          <div>
                            <div className="wb-api-detail-lbl">Request</div>
                            <pre>{JSON.stringify(t.requestBody, null, 2)}</pre>
                          </div>
                        )}
                        {t.responseBody !== undefined && (
                          <div>
                            <div className="wb-api-detail-lbl">Response</div>
                            <pre>{JSON.stringify(t.responseBody, null, 2)}</pre>
                          </div>
                        )}
                        {t.error && <div className="wb-api-detail-err">{t.error}</div>}
                      </div>
                    </details>
                  ))
                )
              ) : log.length === 0 ? (
                <span className="muted">Waiting for preview output…</span>
              ) : (
                log.map((line, i) => (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: append-only log stream
                    key={i}
                    className={`wb-console-line${line.startsWith("error in preview") ? " err" : ""}`}
                  >
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
