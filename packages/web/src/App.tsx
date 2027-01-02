import {
  askToDesign,
  askToReadImage,
  cloudsFor,
  type DesignEvent,
  readingText,
  withSignInCors,
} from "@ezzo-low/ai";
import {
  assessConnection,
  checkPulumiClass,
  connectionHint,
  connectionRule,
  DEFAULT_LINK_OUTPUTS,
  edgeProps,
  components as entries,
  isPulumiKind,
  isSingle,
  label,
  linkableOutputs,
  loadProviderClass,
  looksSecret,
  noStarterNote,
  namespace as ns,
  PROVIDER_ORDER,
  PROVIDER_REGISTRY,
  type ProviderArg,
  type ProviderClass,
  type ProviderHit,
  pulumiCtorOf,
  pulumiProviderOf,
  type RegistryProvider,
  ruleOwns,
  searchProviders,
  sstVersion,
  warnsAboutSecret,
} from "@ezzo-low/catalog";
import { costDelta, defaultRateBundle, estimateStack, type RateBundle } from "@ezzo-low/finops";
import {
  type Cloud,
  cloudsOf,
  customCodeUsing,
  type DiagramShape,
  defaultRoute,
  diagramOf,
  edgeId,
  type Files,
  type Edge as GEdge,
  type Node as GNode,
  type Graph,
  nextNodeId,
  nodeCloud,
  PASCAL_CASE,
  pruneDiagram,
  renamed,
  routeAllowed,
} from "@ezzo-low/graph";
import {
  emitFile,
  INFRA_FILE,
  isLinked,
  isManagedSite,
  parse,
  patch,
  projectFiles,
  providersOf,
} from "@ezzo-low/sync";
import { type Template, templateFor } from "@ezzo-low/templates";
import {
  Background,
  type Connection,
  Controls,
  Handle,
  MarkerType,
  type NodeProps,
  type OnEdgesChange,
  type OnNodesChange,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type Edge as RFEdge,
  type Node as RFNode,
  useReactFlow,
  ViewportPortal,
} from "@xyflow/react";
import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Live } from "./agentTurn";
import {
  circled,
  nextStep,
  setStep,
  setTitle,
  VIEWS,
  type ViewId,
  visibleNodeIds,
} from "./annotation";
import { ApiError, type Saved, type SnapshotSummary, type StackContents } from "./api";
import { Chat, type Discussion, type Proposal } from "./Chat";
import { ConnectSection, type Outcome } from "./ConnectSection";
import { CloudPill, CloudsControl, isProviderEnabled, paletteForClouds } from "./clouds";
import {
  badgeText,
  type Choice,
  compatibleKinds,
  connectChoices,
  connectionView,
  type Mark,
  markTargets,
} from "./connecting";
import { message, view as messageView, useConversation } from "./conversation";
import type { LinkState, PulumiLink } from "./DesignReport";
import { DropPicker } from "./DropPicker";
import {
  canvasShape,
  type DesignSession,
  discussionOpen,
  plainReportLines,
  readSession,
  sessionRecord,
} from "./designSession";
import { CATEGORY_LABEL, type Category, categoryOf, edgeLook, glyphOf } from "./diagramStyle";
import { ErrorBoundary } from "./ErrorBoundary";
import {
  type AlignMode,
  alignBoxes,
  type Box,
  type DistributeAxis,
  distributeBoxes,
} from "./editing/align";
import { type Clipboard, copySelection, pasteSelection } from "./editing/clipboard";
import { actionFor, isTypingTarget, type ShortcutAction } from "./editing/shortcuts";
import { alignmentGuides, type GuideLine, snapToGrid } from "./editing/snap";
import { downloadBlob, downloadText } from "./export/download";
import { diagramToDrawio } from "./export/drawio";
import { svgToPng } from "./export/png";
import { diagramToSvg } from "./export/svg";
import { FinOpsPanel, formatUsd } from "./FinOpsPanel";
import { Glyph } from "./Glyph";
import { addShape, assignMember, clustersOf, deriveAreas, moveGroup } from "./groups";
import { ImportPanel, type PendingImage } from "./ImportPanel";
import { parseDrawio } from "./import/drawio";
import { classifyFile, readFileAsDataUrl, shrinkImage } from "./import/files";
import {
  explainImportError,
  proposalFromDesign,
  proposalFromReading,
  readingFromDrawio,
} from "./importDiagram";
import { LegendPanel, TitleField } from "./LegendPanel";
import { grantsEverything, needsPermissions } from "./linking";
import { ObservabilitySection } from "./ObservabilitySection";
import { plainText } from "./plain-text";
import { SecurityPanel } from "./SecurityPanel";
import { AreaNode, ShapeContext, ShapeInspector, ShapeNode } from "./ShapeNodes";
import { DesignerSkeleton, PanelSkeleton } from "./Skeleton";
import { renderStackSnapshot, ServerDown, StackList } from "./Stacks";
import { saveSettings, useAiConnection, useModelCatalog, useSettings } from "./settings";
import { filesAfterStackRestore, filesUnder, replaceSite } from "./siteScope";
import { tidyLayout, wouldMove } from "./tidy";
import { useWorkspaceBackend } from "./workspaceBackend";

const CloudPreview = lazy(() =>
  import("./CloudPreview").then((m) => ({ default: m.CloudPreview })),
);
const DevStage = lazy(() => import("./DevStage").then((m) => ({ default: m.DevStage })));
const Workbench = lazy(() => import("./Workbench").then((m) => ({ default: m.Workbench })));
const CodeEditor = lazy(() => import("./CodeEditor").then((m) => ({ default: m.CodeEditor })));
const FileExplorer = lazy(() =>
  import("./FileExplorer").then((m) => ({ default: m.FileExplorer })),
);
const LogsPanel = lazy(() => import("./LogsPanel").then((m) => ({ default: m.LogsPanel })));

const PALETTE_OPEN_KEY = "ezzo-low.palette.open";
const PALETTE_CATEGORIES: readonly Category[] = [
  "compute",
  "api",
  "database",
  "storage",
  "messaging",
  "network",
  "security",
  "web",
  "other",
];

const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

/** A message over the canvas, optionally with one thing to do about it. */
type Toast = { text: string; action?: { label: string; run: () => void } };

/** What each node is as a drop target while a connection is being dragged (see connecting.ts). */
const DropMarks = createContext<Map<string, Mark> | undefined>(undefined);
/** How components are drawn: as icon tiles, or as the compact text cards. */
const DiagramView = createContext<"icons" | "cards">("icons");

function LowNode({ data, selected }: NodeProps) {
  const {
    node: n,
    proposed,
    needsPermissions: warn,
  } = data as {
    node: GNode;
    proposed?: boolean;
    needsPermissions?: boolean;
  };
  const mark = useContext(DropMarks)?.get(n.id);
  const view = useContext(DiagramView);
  const dropText = mark && badgeText(mark);
  const category = categoryOf(n.kind, n.managed);
  const tile = view === "icons";
  const kindText = n.managed ? `${ns(n.kind)} · ${label(n.kind)}` : "custom code";
  return (
    <div
      className={`node ${tile ? "tile" : ""} ${ns(n.kind)} cat-${category} ${selected ? "sel" : ""} ${proposed ? "proposed" : ""} ${mark ? `drop-${mark.state}` : ""}`}
    >
      {dropText && <div className="node-drop">{dropText}</div>}
      <Handle type="target" position={Position.Left} style={tile ? { top: 28 } : undefined} />
      {tile && (
        <div className="tile-icon">
          <Glyph name={glyphOf(n.kind, n.managed)} />
        </div>
      )}
      <div className="node-kind">{kindText}</div>
      <div className="node-name" title={n.name}>
        {tile ? n.name.replace(/([a-z0-9])([A-Z])/g, "$1\u200B$2") : n.name}
      </div>
      {!n.managed && <div className="node-lock">locked · edit in code</div>}
      {warn && <div className="node-warn">linked · check permissions</div>}
      <Handle type="source" position={Position.Right} style={tile ? { top: 28 } : undefined} />
    </div>
  );
}
const nodeTypes = { low: LowNode, shape: ShapeNode, area: AreaNode };

/** Which edge a drag from one node to another means, if any. */
function edgeFor(g: Graph, fromId: string, toId: string): Omit<GEdge, "id"> | string {
  const from = g.nodes.find((n) => n.id === fromId);
  const to = g.nodes.find((n) => n.id === toId);
  if (!from || !to || from.id === to.id) return "Pick two different components.";
  if (!from.managed) return "Custom code is locked. Edit it in the code panel.";
  const rule = connectionRule(from, to);
  if (rule) {
    const props = edgeProps(rule, defaultRoute(from.kind, to.name));
    return { kind: rule.kind, from: from.id, to: to.id, props };
  }
  return connectionHint(from, to);
}

/** The canvas without positions: moving components around does not make a proposal stale. */
const shapeOf = (g: Graph) => JSON.stringify([g.nodes.map(({ position: _p, ...n }) => n), g.edges]);

/** A new component of `kind` with a free name, the props it needs to be valid, at `position`. */
function newNode(g: Graph, kind: string, position: { x: number; y: number }): GNode {
  const base = label(kind);
  let name = base;
  for (let i = 2; g.nodes.some((n) => n.name === name); i++) name = `${base}${i}`;
  const props: Record<string, unknown> =
    kind === "aws.Function"
      ? { handler: `packages/functions/src/${kebab(name)}.handler` }
      : kind === "cloudflare.Worker"
        ? { handler: `packages/workers/src/${kebab(name)}.ts` }
        : kind === "aws.Cron" || kind === "aws.CronV2"
          ? { schedule: "rate(1 day)" }
          : kind === "aws.Auth"
            ? { issuer: `packages/${kebab(name)}/src/issuer.handler` }
            : kind === "aws.Aurora"
              ? { engine: "postgres", scaling: { min: "0 ACU", max: "4 ACU" } }
              : (templateFor(kind)?.nodeProps(`packages/${kebab(name)}`) ?? {});
  return { id: nextNodeId(g), kind, name, props, position, managed: true };
}

/**
 * The graph with `edge` added. Some connections are one value in code (a cron's function, a frontend's API, a VPC),
 * so a new one replaces the old.
 */
function withEdge(g: Graph, edge: GEdge): Graph {
  const from = g.nodes.find((n) => n.id === edge.from)!;
  const rule = connectionRule(from, g.nodes.find((n) => n.id === edge.to)!);
  const edges =
    rule && isSingle(rule)
      ? g.edges.filter(
          (e) =>
            !(
              e.from === edge.from &&
              ruleOwns(
                rule,
                from.kind,
                e,
                g.nodes.find((n) => n.id === e.to),
              ) &&
              e.props.prop === edge.props.prop
            ),
        )
      : g.edges;
  return { ...g, edges: [...edges, edge] };
}

/** The free spot nearest to `position`, searched outward in a grid, so a new component never lands on another. */
function freeSpot(g: Graph, position: { x: number; y: number }) {
  const free = (p: { x: number; y: number }) =>
    !g.nodes.some((n) => Math.abs(n.position.x - p.x) < 260 && Math.abs(n.position.y - p.y) < 90);
  if (free(position)) return position;
  const steps = [-3, -2, -1, 0, 1, 2, 3];
  const spots = steps
    .flatMap((cx) => steps.map((cy) => ({ dx: cx * 280, dy: cy * 110 })))
    .filter((o) => o.dx !== 0 || o.dy !== 0)
    .sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy));
  for (const o of spots) {
    const p = { x: position.x + o.dx, y: position.y + o.dy };
    if (free(p)) return p;
  }
  return { x: position.x, y: position.y + 110 * (g.nodes.length + 1) };
}

/** The graph with a new Function between `fromId` and `toId`, both ways round it connected; undefined if the rules say no. */
function throughFunction(g: Graph, fromId: string, toId: string): Graph | undefined {
  const from = g.nodes.find((n) => n.id === fromId);
  const to = g.nodes.find((n) => n.id === toId);
  if (!from || !to) return undefined;
  const base = `${to.name}Function`;
  let name = base;
  for (let i = 2; g.nodes.some((n) => n.name === name); i++) name = `${base}${i}`;
  const id = nextNodeId(g);
  const middle = {
    x: (from.position.x + to.position.x) / 2,
    y: (from.position.y + to.position.y) / 2,
  };
  const fn: GNode = {
    id,
    kind: "aws.Function",
    name,
    props: { handler: `packages/functions/src/${kebab(name)}.handler` },
    position: freeSpot(g, middle),
    managed: true,
  };
  const first = connectionRule(from, fn);
  const second = connectionRule(fn, to);
  if (!first || !second) return undefined;
  const there = {
    kind: first.kind,
    from: from.id,
    to: id,
    props: edgeProps(first, defaultRoute(from.kind, to.name)),
  };
  const onward = { kind: second.kind, from: id, to: to.id, props: edgeProps(second) };
  return {
    ...g,
    nodes: [...g.nodes, fn],
    edges: [...g.edges, { id: edgeId(there), ...there }, { id: edgeId(onward), ...onward }],
  };
}

function Designer({ stack: initial, onBack }: { stack: StackContents; onBack: () => void }) {
  const backend = useWorkspaceBackend();
  const [graph, setGraph] = useState<Graph>(initial.graph);
  const [code, setCode] = useState(
    () => initial.code || (initial.graph.nodes.length > 0 ? emitFile(initial.graph) : ""),
  );
  // Files the user or the assistant has written: frontend sources, handlers.
  const [userFiles, setUserFiles] = useState<Files>(initial.userFiles);
  // Cache a real SVG snapshot of this stack for the workspace home screen (best-effort, non-blocking).
  useEffect(() => {
    if (graph.nodes.length === 0) return;
    const timer = window.setTimeout(() => {
      try {
        const explicit = document.documentElement.dataset.theme;
        const theme =
          explicit === "dark" || explicit === "light"
            ? explicit
            : window.matchMedia?.("(prefers-color-scheme: dark)").matches
              ? "dark"
              : "light";
        const snap = renderStackSnapshot(graph, theme);
        if (snap && snap.length < 180_000) {
          localStorage.setItem(`ezzo-low.thumb.${initial.meta.id}`, snap);
        }
      } catch {
        // ignore storage quota errors
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [graph, initial.meta.id]);

  // Memoized full SST project file tree so hover/drag/keystroke renders never re-emit every file.
  const allProjectFiles = useMemo(() => projectFiles(graph, userFiles), [graph, userFiles]);
  const [workbench, setWorkbench] = useState<string>();
  const [rfNodes, setRfNodes] = useState<RFNode[]>([]);
  const [rfEdges, setRfEdges] = useState<RFEdge[]>([]);
  const [selected, setSelected] = useState<{ type: "node" | "edge"; id: string } | undefined>();
  const [toast, setToast] = useState<Toast>();
  // A drag in progress: from which node, and from which side of it.
  const [drag, setDrag] = useState<{ id: string; side: "source" | "target" }>();
  const [query, setQuery] = useState("");
  const [onlyCompatible, setOnlyCompatible] = useState(false);
  // Icon tiles or compact cards; remembered in this browser (storage can be unavailable, then it is just this session).
  const [view, setViewState] = useState<"icons" | "cards">(() => {
    try {
      return localStorage.getItem("ezzo-low.view") === "cards" ? "cards" : "icons";
    } catch {
      return "icons";
    }
  });
  // Several things selected at once (shift-drag a box, or ctrl/cmd-click), for aligning and copying.
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Snap: components line up with their neighbours (guides are drawn) and with a 20 px grid.
  const [snapOn, setSnapState] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ezzo-low.snap") === "1";
    } catch {
      return false;
    }
  });
  const setSnapOn = (next: boolean) => {
    setSnapState(next);
    try {
      localStorage.setItem("ezzo-low.snap", next ? "1" : "0");
    } catch {}
  };
  const [guides, setGuides] = useState<GuideLine[]>([]);
  const snapTarget = useRef<{ id: string; x: number; y: number }>(undefined);
  const copied = useRef<Clipboard>(undefined);
  const pastes = useRef(0);
  // Which part of the diagram is shown (a view), and whether the legend is: for this session and this browser.
  const [viewFilter, setViewFilter] = useState<ViewId>("all");
  const [showLegend, setShowLegendState] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ezzo-low.legend") === "1";
    } catch {
      return false;
    }
  });
  const setShowLegend = (next: boolean) => {
    setShowLegendState(next);
    try {
      localStorage.setItem("ezzo-low.legend", next ? "1" : "0");
    } catch {}
  };
  // The AWS Cloud box around everything: off until asked for (it is a lot of border on a small diagram).
  const [showCloud, setShowCloudState] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ezzo-low.cloud") === "1";
    } catch {
      return false;
    }
  });
  const setShowCloud = (next: boolean) => {
    setShowCloudState(next);
    try {
      localStorage.setItem("ezzo-low.cloud", next ? "1" : "0");
    } catch {}
  };
  const setView = (next: "icons" | "cards") => {
    setViewState(next);
    try {
      localStorage.setItem("ezzo-low.view", next);
    } catch {}
  };
  // A connection drag let go on empty canvas: where, and from which side of which component.
  const [picker, setPicker] = useState<{
    x: number;
    y: number;
    fromId: string;
    side: "source" | "target";
  }>();
  const [origin, setOrigin] = useState<"canvas" | "code">("canvas");
  const [tab, setTab] = useState<"properties" | "cost" | "files" | "logs" | "assistant" | "team">(
    "properties",
  );
  const [mobilePane, setMobilePane] = useState<"palette" | "canvas" | "inspector">("canvas");
  const undoStack = useRef<Graph[]>([]);
  const redoStack = useRef<Graph[]>([]);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });
  const [rates, setRates] = useState<RateBundle>(() => defaultRateBundle(graph.app.region));
  const [refreshingRates, setRefreshingRates] = useState(false);
  const [chatPrefill, setChatPrefill] = useState<{ text: string; autoSend?: boolean }>();
  const region = graph.app.region || "eu-west-1";
  useEffect(() => {
    let active = true;
    setRates(defaultRateBundle(region));
    if (backend.mode !== "local") return;
    void backend.api
      .pricing(region)
      .then((bundle) => {
        if (active) setRates(bundle);
      })
      .catch(() => {
        // Offline or server unavailable: keep defaultRateBundle snapshot
      });
    return () => {
      active = false;
    };
  }, [backend.api, backend.mode, region]);
  const refreshRates = () => {
    if (backend.mode !== "local") {
      setRates(defaultRateBundle(region));
      return;
    }
    setRefreshingRates(true);
    void backend.api
      .pricing(region, true)
      .then((bundle) => setRates(bundle))
      .catch(() => {})
      .finally(() => setRefreshingRates(false));
  };
  const liveEstimate = useMemo(() => estimateStack(graph, { rates }), [graph, rates]);
  // The code pane starts closed so the chat and the security cards get the height; the choice is kept.
  const [codeCollapsed, setCodeCollapsed] = useState(() => {
    try {
      return localStorage.getItem("ezzo-low.codeOpen") !== "1";
    } catch {
      return true;
    }
  });
  const toggleCode = () =>
    setCodeCollapsed((v) => {
      try {
        localStorage.setItem("ezzo-low.codeOpen", v ? "1" : "0");
      } catch {}
      return !v;
    });
  const canvasMenuRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (
        canvasMenuRef.current?.open &&
        !canvasMenuRef.current.contains(e.target as globalThis.Node)
      ) {
        canvasMenuRef.current.open = false;
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && canvasMenuRef.current?.open) canvasMenuRef.current.open = false;
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
  const [proposal, setProposal] = useState<Proposal>();
  const live = useRef({ graph, code });
  // Importing a picture or a draw.io file: an image waits for a yes before it is sent; the report shows what was understood.
  const settings = useSettings();
  const ai = useAiConnection();
  const [pendingImage, setPendingImage] = useState<PendingImage>();
  const [reading, setReading] = useState(false);
  const [importError, setImportError] = useState<string>();
  const [designLive, setDesignLive] = useState<Live>();
  const designAbort = useRef<AbortController>(undefined);
  const { models: modelInfos } = useModelCatalog();
  // The import has its own two choices; empty means the chat model, so changing them never changes the chat.
  const readModel = settings.readModel || settings.model;
  const designModel = settings.designModel || settings.model;
  const importInput = useRef<HTMLInputElement>(null);
  // A component just added from the palette: select it once it is on the canvas.
  const selectNext = useRef<string>(undefined);
  const flow = useReactFlow();

  const say = useCallback((text: string, action?: Toast["action"]) => {
    const msg: Toast = { text, ...(action ? { action } : {}) };
    setToast(msg);
    // A message with a button stays until it is used, dismissed, or the canvas changes.
    if (action) return;
    // Long enough to read: about a second per eight words, at least 2.6 s.
    const ms = Math.max(2600, text.split(" ").length * 130 + 1500);
    window.setTimeout(() => setToast((t) => (t === msg ? undefined : t)), ms);
  }, []);

  /** A canvas edit: the graph changes and the code is patched to match. */
  const applyCanvas = useCallback(
    (
      input: Graph,
      opts: { layoutOnly?: boolean; fromRemote?: boolean; skipHistory?: boolean } = {},
    ) => {
      // Members of something that is gone, steps on an edge that is gone: dropped.
      const g = pruneDiagram(input);
      try {
        const prevGraph = live.current.graph;
        const nextCode = opts.layoutOnly ? live.current.code : patch(live.current.code, g);
        if (!opts.fromRemote && !opts.skipHistory && prevGraph !== g) {
          undoStack.current = [...undoStack.current.slice(-39), prevGraph];
          redoStack.current = [];
          setHistoryCounts({ undo: undoStack.current.length, redo: 0 });
        }
        live.current = { graph: g, code: nextCode };
        setGraph(g);
        setCode(nextCode);
        setOrigin("canvas");
        setToast((t) => (t?.action ? undefined : t));
        if (!opts.fromRemote) {
          backend.liveSync?.pushLocalGraph(initial.meta.id, g);
        }
      } catch (err) {
        say(String(err));
      }
    },
    [say, backend, initial.meta.id],
  );

  const undoCanvas = useCallback(() => {
    const prev = undoStack.current[undoStack.current.length - 1];
    if (!prev) return;
    undoStack.current = undoStack.current.slice(0, -1);
    redoStack.current = [...redoStack.current.slice(-39), live.current.graph];
    setHistoryCounts({ undo: undoStack.current.length, redo: redoStack.current.length });
    applyCanvas(prev, { skipHistory: true });
    say("Undid canvas change.");
  }, [applyCanvas, say]);

  const redoCanvas = useCallback(() => {
    const next = redoStack.current[redoStack.current.length - 1];
    if (!next) return;
    redoStack.current = redoStack.current.slice(0, -1);
    undoStack.current = [...undoStack.current.slice(-39), live.current.graph];
    setHistoryCounts({ undo: undoStack.current.length, redo: redoStack.current.length });
    applyCanvas(next, { skipHistory: true });
    say("Redid canvas change.");
  }, [applyCanvas, say]);

  // Subscribe to remote peer graph updates & "Follow peer" camera jumps in collaborative Cloud mode
  useEffect(() => {
    const sync = backend.liveSync;
    if (!sync) return;
    const unsubGraph = sync.subscribeRemoteGraph(initial.meta.id, (remoteGraph) => {
      applyCanvas(remoteGraph, { fromRemote: true });
    });
    const unsubFollow = sync.subscribeFollowViewport?.(initial.meta.id, (vp) => {
      void flow.setViewport(vp, { duration: 250 });
    });
    return () => {
      unsubGraph();
      unsubFollow?.();
    };
  }, [backend, initial.meta.id, applyCanvas, flow]);
  const lastCursorSent = useRef(0);

  /** A code edit: the text is kept as typed and the graph is re-read from it. */
  const timer = useRef<number>(undefined);
  const applyCode = (text: string) => {
    setProposal(undefined);
    live.current = { ...live.current, code: text };
    setCode(text);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      try {
        const g = parse(text, live.current.graph).graph;
        const used = cloudsOf(g);
        if (g.app.clouds && used.length !== g.app.clouds.length) {
          g.app = { ...g.app, clouds: used };
        }
        let y = Math.max(0, ...live.current.graph.nodes.map((n) => n.position.y));
        const known = new Set(live.current.graph.nodes.map((n) => n.id));
        for (const n of g.nodes) {
          if (known.has(n.id)) continue;
          y += 110;
          n.position = { x: 0, y };
        }
        live.current = { graph: g, code: text };
        setGraph(g);
        setOrigin("code");
        backend.liveSync?.pushLocalGraph(initial.meta.id, g);
      } catch (err) {
        say(String(err));
      }
    }, 250);
  };

  // React Flow keeps its own measured nodes; refresh them from the graph without losing that.
  // While a proposal is pending the canvas shows it, with what is new marked.
  useEffect(() => {
    const shown = proposal?.graph ?? graph;
    const existing = new Set(graph.nodes.map((n) => n.id));
    const pick = selectNext.current;
    selectNext.current = undefined;
    setRfNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      const components = shown.nodes.map((n) => ({
        ...old.get(n.id),
        id: n.id,
        type: "low",
        position: n.position,
        data: {
          node: n,
          proposed: !!proposal && !existing.has(n.id),
          needsPermissions: needsPermissions(shown, n),
        },
        ...(pick ? { selected: n.id === pick } : {}),
      }));
      // The "not built" notes are in the conversation while the proposal waits; on the canvas they would cover it. They arrive with Accept.
      const hidden = new Set(
        proposal?.fromImport
          ? diagramOf(shown)
              .shapes.filter(
                (sh) => sh.type === "note" && !diagramOf(graph).shapes.some((o) => o.id === sh.id),
              )
              .map((sh) => sh.id)
          : [],
      );
      const shapes = diagramOf(shown)
        .shapes.filter((sh) => !hidden.has(sh.id))
        .map((sh) => ({
          ...old.get(sh.id),
          id: sh.id,
          type: "shape",
          position: sh.position,
          data: { shape: sh },
          style: { width: sh.size.width, height: sh.size.height },
          zIndex: sh.type === "group" ? -1 : 2,
          ...(pick ? { selected: sh.id === pick } : {}),
        }));
      return [...shapes, ...components];
    });
    setRfEdges((prev) => {
      const old = new Map(prev.map((e) => [e.id, e]));
      const base: RFEdge[] = shown.edges.map((e) => ({
        ...old.get(e.id),
        id: e.id,
        source: e.from,
        target: e.to,
        label: `${diagramOf(shown).steps[e.id] ? `${circled(diagramOf(shown).steps[e.id]!)} ` : ""}${
          e.kind === "route"
            ? String(e.props.route)
            : e.kind === "ref"
              ? String(e.props.prop)
              : e.kind
        }`,
        type: "smoothstep",
        className: edgeLook(e.kind).className,
        markerEnd: { type: MarkerType.ArrowClosed },
        ariaLabel: edgeLook(e.kind).meaning,
      }));
      // Visualize native SST JWT authorizers (`api.addAuthorizer({ jwt: { issuer: auth.url } })`)
      // as an explicit `jwt auth` edge between ApiGatewayV2 and Auth.
      const authNodes = shown.nodes.filter((n) => n.kind === "aws.Auth" && n.managed);
      if (authNodes.length > 0) {
        for (const api of shown.nodes) {
          if (api.kind !== "aws.ApiGatewayV2") continue;
          const hasJwt = shown.edges.some(
            (e) => e.kind === "route" && e.from === api.id && e.props.auth === "jwt",
          );
          if (!hasJwt) continue;
          const callers = shown.edges
            .filter((e) => e.kind === "url" && e.to === api.id)
            .map((e) => e.from);
          const viaSite = shown.edges.find(
            (e) =>
              e.kind === "url" && callers.includes(e.from) && authNodes.some((a) => a.id === e.to),
          );
          const issuer = authNodes.find((a) => a.id === viaSite?.to) ?? authNodes[0];
          if (!issuer) continue;
          const id = `jwt-auth:${issuer.id}->${api.id}`;
          base.push({
            ...old.get(id),
            id,
            source: issuer.id,
            target: api.id,
            label: "jwt auth",
            type: "smoothstep",
            className: edgeLook("link").className,
            markerEnd: { type: MarkerType.ArrowClosed },
            ariaLabel: `JWT authorizer from ${issuer.name} protecting ${api.name}`,
          });
        }
      }
      return base;
    });
  }, [graph, proposal]);

  // React Flow 13 hands over a changeset object rather than an array.
  const onNodesChange: OnNodesChange = (changeset) => {
    const changes = changeset.toArray();
    setRfNodes((n) => changeset.applyTo(n));
    if (proposal) return;
    const g = live.current.graph;
    const removed = new Set(changes.filter((c) => c.type === "remove").map((c) => c.id));
    const locked = g.nodes.filter((n) => removed.has(n.id) && !n.managed);
    if (locked.length) {
      say("Custom code can only be removed in the code panel.");
      setGraph({ ...g });
      return;
    }
    // A component that custom code uses cannot go: that code would point at nothing.
    const used = g.nodes
      .filter((n) => removed.has(n.id))
      .flatMap((n) => customCodeUsing(g, n).map((u) => ({ node: n.name, ...u })));
    if (used.length) {
      const first = used[0]!;
      say(
        `${first.node} is used by your own code (${first.name}: ${first.line}). Change that code in the code panel first, then remove it.`,
      );
      setGraph({ ...g });
      return;
    }
    if (removed.size) {
      const d = diagramOf(g);
      applyCanvas({
        ...g,
        nodes: g.nodes.filter((n) => !removed.has(n.id)),
        edges: g.edges.filter((e) => !removed.has(e.from) && !removed.has(e.to)),
        ...(d.shapes.some((sh) => removed.has(sh.id))
          ? { diagram: { ...d, shapes: d.shapes.filter((sh) => !removed.has(sh.id)) } }
          : {}),
      });
      return;
    }
    const moved = changes.filter(
      (c) => c.type === "position" && c.dragging === false && c.position,
    );
    if (moved.length) {
      const pos = new Map(
        moved.map((c) => [
          c.type === "position" ? c.id : "",
          c.type === "position" ? c.position! : { x: 0, y: 0 },
        ]),
      );
      applyCanvas(
        {
          ...g,
          nodes: g.nodes.map((n) => (pos.has(n.id) ? { ...n, position: pos.get(n.id)! } : n)),
        },
        { layoutOnly: true },
      );
    }
  };

  const onEdgesChange: OnEdgesChange = (changeset) => {
    const changes = changeset.toArray();
    setRfEdges((e) => changeset.applyTo(e));
    if (proposal) return;
    const removed = new Set(changes.filter((c) => c.type === "remove").map((c) => c.id));
    const g = live.current.graph;
    const removedJwtApis = new Set(
      [...removed]
        .filter((id) => id.startsWith("jwt-auth:"))
        .map((id) => id.slice("jwt-auth:".length).split("->")[1] ?? ""),
    );
    if (removed.size && (g.edges.some((e) => removed.has(e.id)) || removedJwtApis.size > 0)) {
      applyCanvas({
        ...g,
        edges: g.edges
          .filter((e) => !removed.has(e.id))
          .map((e) => {
            if (e.kind === "route" && removedJwtApis.has(e.from) && e.props.auth === "jwt") {
              const { auth: _dropped, ...rest } = e.props;
              return { ...e, props: rest };
            }
            return e;
          }),
      });
    }
  };

  // React Flow calls this again whenever the handler's identity changes, so it must be stable
  // and must not set state when nothing changed. Otherwise every render triggers another.
  const onSelectionChange = useCallback(
    ({ nodes, edges }: { nodes: RFNode[]; edges: RFEdge[] }) => {
      const next = nodes[0]
        ? ({ type: "node", id: nodes[0].id } as const)
        : edges[0]
          ? ({ type: "edge", id: edges[0].id } as const)
          : undefined;
      setSelected((prev) => (prev?.type === next?.type && prev?.id === next?.id ? prev : next));
      const ids = nodes.map((n) => n.id);
      setSelectedIds((prev) => (prev.join("\u0000") === ids.join("\u0000") ? prev : ids));
    },
    [],
  );

  // What every node is as a drop target, worked out once when a drag starts.
  const marks = useMemo(
    () => (drag && !proposal ? markTargets(graph, drag.id, drag.side) : undefined),
    [drag, graph, proposal],
  );

  const onConnect = (c: Connection): Outcome => {
    const g = live.current.graph;
    const fromNode = g.nodes.find((n) => n.id === c.source);
    const toNode = g.nodes.find((n) => n.id === c.target);
    if (fromNode && toNode) {
      // SST ApiGatewayV2 natively validates OpenAuth JWTs via `api.addAuthorizer({ jwt: { issuer: auth.url } })`
      // without needing an intermediate Lambda function (accept either Auth -> Api or Api -> Auth).
      const jwtPair =
        fromNode.kind === "aws.Auth" && toNode.kind === "aws.ApiGatewayV2"
          ? { api: toNode, auth: fromNode }
          : fromNode.kind === "aws.ApiGatewayV2" && toNode.kind === "aws.Auth"
            ? { api: fromNode, auth: toNode }
            : undefined;
      if (jwtPair) {
        const { api, auth } = jwtPair;
        const apiRoutes = g.edges.filter((e) => e.kind === "route" && e.from === api.id);
        if (apiRoutes.length === 0) {
          say(`${api.name} will use ${auth.name} as its JWT authorizer once you add a route.`);
          return "made";
        }
        const alreadyAllJwt = apiRoutes.every((e) => e.props.auth === "jwt");
        if (alreadyAllJwt) {
          say(`${api.name} routes already use a JWT authorizer from ${auth.name}.`);
          return "exists";
        }
        const next: Graph = {
          ...g,
          edges: g.edges.map((e) =>
            e.kind === "route" && e.from === api.id && !e.props.auth
              ? { ...e, props: { ...e.props, auth: "jwt" } }
              : e,
          ),
        };
        applyCanvas(withSignInCors(next));
        say(`Protected ${api.name} routes with a native JWT authorizer from ${auth.name}.`);
        return "made";
      }
      const verdict = assessConnection(fromNode, toNode);
      // Not directly, but through a Function: say so, and offer to do it.
      if (!verdict.ok && verdict.detour) {
        say(verdict.hint, {
          label: "Connect through a new Function",
          run: () => void connectThroughFunction(fromNode.id, toNode.id),
        });
        return "detour";
      }
    }
    const made = edgeFor(g, c.source, c.target);
    if (typeof made === "string") {
      say(made);
      return "refused";
    }
    const edge = { id: edgeId(made), ...made };
    if (g.edges.some((e) => e.id === edge.id)) return "exists";
    applyCanvas(withSignInCors(withEdge(g, edge)));
    return "made";
  };

  /** Adds a Function between two components and connects both ways round it, as one change. */
  const connectThroughFunction = async (fromId: string, toId: string) => {
    const g0 = live.current.graph;
    const from = g0.nodes.find((n) => n.id === fromId);
    const to = g0.nodes.find((n) => n.id === toId);
    if (!from || !to) return;
    // A point to go back to first, so "Undo" in the assistant panel takes the whole change back.
    if (!(await checkpoint(`Connect ${from.name} to ${to.name} through a function`))) return;
    const g = live.current.graph;
    const next = throughFunction(g, fromId, toId);
    if (!next) return;
    const id = next.nodes.find((n) => !g.nodes.some((o) => o.id === n.id))!.id;
    selectNext.current = id;
    applyCanvas(withSignInCors(next));
    setSelected({ type: "node", id });
  };

  // ---- free groups, notes and text (the diagram: never code)
  const editShape = useCallback(
    (id: string, patch: Partial<Pick<DiagramShape, "label" | "tone">>) => {
      const g = live.current.graph;
      const d = diagramOf(g);
      applyCanvas(
        {
          ...g,
          diagram: { ...d, shapes: d.shapes.map((s) => (s.id === id ? { ...s, ...patch } : s)) },
        },
        { layoutOnly: true },
      );
    },
    [applyCanvas],
  );
  const resizeShape = useCallback(
    (id: string, r: { x: number; y: number; width: number; height: number }) => {
      const g = live.current.graph;
      const d = diagramOf(g);
      applyCanvas(
        {
          ...g,
          diagram: {
            ...d,
            shapes: d.shapes.map((s) =>
              s.id === id
                ? { ...s, position: { x: r.x, y: r.y }, size: { width: r.width, height: r.height } }
                : s,
            ),
          },
        },
        { layoutOnly: true },
      );
    },
    [applyCanvas],
  );
  const shapeActions = useMemo(
    () => ({ edit: editShape, resize: resizeShape }),
    [editShape, resizeShape],
  );
  const addShapeAt = (type: DiagramShape["type"], position: { x: number; y: number }) => {
    const { graph: next, id } = addShape(live.current.graph, type, position);
    selectNext.current = id;
    applyCanvas(next, { layoutOnly: true });
    setSelected({ type: "node", id });
  };
  const deleteShape = (id: string) => {
    const g = live.current.graph;
    const d = diagramOf(g);
    applyCanvas(
      { ...g, diagram: { ...d, shapes: d.shapes.filter((s) => s.id !== id) } },
      { layoutOnly: true },
    );
    setSelected(undefined);
  };

  // A group carries what is inside it: while it is dragged its members follow, and when it is let go they are saved there.
  const groupDrag = useRef<{
    id: string;
    start: { x: number; y: number };
    members: Map<string, { x: number; y: number }>;
  }>(undefined);
  const onNodeDragStart = (node: RFNode) => {
    const d = diagramOf(live.current.graph);
    const shape = d.shapes.find((s) => s.id === node.id);
    if (shape?.type !== "group") {
      groupDrag.current = undefined;
      return;
    }
    const held = new Set(
      Object.entries(d.members)
        .filter(([, grp]) => grp === shape.id)
        .map(([n]) => n),
    );
    groupDrag.current = {
      id: shape.id,
      start: { ...node.position },
      members: new Map(
        flow
          .getNodes()
          .filter((n) => held.has(n.id))
          .map((n) => [n.id, { ...n.position }]),
      ),
    };
  };
  const onNodeDrag = (node: RFNode) => {
    if (snapOn && node.type === "low") {
      const fb = view === "icons" ? { w: 128, h: 104 } : { w: 160, h: 56 };
      const box = (n: RFNode): Box => ({
        id: n.id,
        x: n.position.x,
        y: n.position.y,
        w: n.measured?.width ?? fb.w,
        h: n.measured?.height ?? fb.h,
      });
      const r = alignmentGuides(
        box(node),
        flow
          .getNodes()
          .filter((n) => n.type === "low" && n.id !== node.id)
          .map(box),
        6,
      );
      setGuides(r.lines);
      snapTarget.current = r.lines.length ? { id: node.id, ...r.snapped } : undefined;
    }
    const drag = groupDrag.current;
    if (!drag || drag.id !== node.id) return;
    const dx = node.position.x - drag.start.x;
    const dy = node.position.y - drag.start.y;
    setRfNodes((prev) =>
      prev.map((n) => {
        const from = drag.members.get(n.id);
        return from ? { ...n, position: { x: from.x + dx, y: from.y + dy } } : n;
      }),
    );
  };
  const onNodeDragStop = (node: RFNode) => {
    setGuides([]);
    const snapped = snapTarget.current;
    snapTarget.current = undefined;
    if (proposal) return;
    // Snap: lined up with a neighbour if one is within reach (the guides showed it), otherwise onto the 20 px grid. The grid
    // is applied on release, not while dragging, so it cannot pull a component away from an alignment before it is seen.
    if (snapOn && live.current.graph.nodes.some((n) => n.id === node.id)) {
      const g0 = live.current.graph;
      const target =
        snapped && snapped.id === node.id
          ? { x: snapped.x, y: snapped.y }
          : snapToGrid(node.position, 20);
      applyCanvas(
        {
          ...g0,
          nodes: g0.nodes.map((n) => (n.id === node.id ? { ...n, position: target } : n)),
        },
        { layoutOnly: true },
      );
    }
    const g = live.current.graph;
    const d = diagramOf(g);
    const shape = d.shapes.find((s) => s.id === node.id);
    if (shape) {
      groupDrag.current = undefined;
      const next =
        shape.type === "group"
          ? moveGroup(
              g,
              shape.id,
              node.position.x - shape.position.x,
              node.position.y - shape.position.y,
            )
          : {
              ...g,
              diagram: {
                ...d,
                shapes: d.shapes.map((s) =>
                  s.id === shape.id ? { ...s, position: node.position } : s,
                ),
              },
            };
      applyCanvas(next, { layoutOnly: true });
      return;
    }
    if (!g.nodes.some((n) => n.id === node.id)) return;
    // A component let go inside a group belongs to it; let go outside, it does not.
    const next = assignMember(g, node.id, {
      x: node.position.x,
      y: node.position.y,
      w: node.measured?.width ?? 128,
      h: node.measured?.height ?? 104,
    });
    if (next !== g) applyCanvas(next, { layoutOnly: true });
  };

  /**
   * Lays the components out left to right with nothing on top of anything (see tidyPositions). Positions only: the code
   * is not touched. A restore point is kept first, so "Undo" in the assistant panel takes it back in one step.
   */
  const tidy = async () => {
    const sizes = new Map(
      flow.getNodes().map((n) => [n.id, { w: n.measured?.width ?? 0, h: n.measured?.height ?? 0 }]),
    );
    for (const [id, s] of sizes) if (!s.w || !s.h) sizes.delete(id);
    const fallback = view === "icons" ? { w: 128, h: 104 } : { w: 160, h: 56 };
    const before = live.current.graph;
    if (before.nodes.length < 2) return say("Nothing to tidy yet: add a second component.");
    // Groups stay around their members; a VPC stays with what references it.
    const plan = (g: Graph) => tidyLayout(g, sizes, fallback, clustersOf(g));
    const moves = (g: Graph, r: ReturnType<typeof plan>) =>
      wouldMove(g, r.positions) ||
      diagramOf(g).shapes.some((sh) => {
        const b = r.clusters.get(sh.id);
        return (
          b !== undefined &&
          (Math.abs(b.x - sh.position.x) > 1 ||
            Math.abs(b.y - sh.position.y) > 1 ||
            Math.abs(b.w - sh.size.width) > 1 ||
            Math.abs(b.h - sh.size.height) > 1)
        );
      });
    if (!moves(before, plan(before))) return say("Already tidy.");
    if (!(await checkpoint("Tidy the layout"))) return;
    const g = live.current.graph;
    const next = plan(g);
    const d = diagramOf(g);
    const nextNodes = g.nodes.map((n) => ({
      ...n,
      position: next.positions.get(n.id) ?? n.position,
    }));
    const updatedGroups = d.shapes.map((sh) => {
      const b = next.clusters.get(sh.id);
      return sh.type === "group" && b
        ? { ...sh, position: { x: b.x, y: b.y }, size: { width: b.w, height: b.h } }
        : sh;
    });
    // Keep free-floating sticky notes clear of the laid-out graph so Tidy never buries a component behind a note.
    const nodeBoundsBottom = nextNodes.map((n) => n.position.y + 96);
    const groupBoundsBottom = updatedGroups
      .filter((sh) => sh.type === "group")
      .map((sh) => sh.position.y + sh.size.height);
    const graphBottom = Math.max(0, ...nodeBoundsBottom, ...groupBoundsBottom);
    const graphLeft = nextNodes.length > 0 ? Math.min(...nextNodes.map((n) => n.position.x)) : 0;
    let nextNoteX = graphLeft;
    const finalShapes = updatedGroups.map((sh) => {
      if (sh.type !== "note") return sh;
      if (sh.position.y >= graphBottom + 24) return sh;
      const moved = { ...sh, position: { x: nextNoteX, y: graphBottom + 32 } };
      nextNoteX += sh.size.width + 24;
      return moved;
    });
    applyCanvas(
      {
        ...g,
        nodes: nextNodes,
        ...(d.shapes.length ? { diagram: { ...d, shapes: finalShapes } } : {}),
      },
      { layoutOnly: true },
    );
    say("Tidied canvas layout.");
    window.setTimeout(() => void flow.fitView({ duration: 300 }), 350);
  };

  /**
   * Puts what an import understood into the Assistant conversation, with its proposal under it, so the discussion
   * about it (and the decision) happens where the rest of the conversation is.
   */
  const showImport = (
    result: ReturnType<typeof proposalFromReading>,
    from: string,
    opts: {
      asked?: string;
      /** The picture the import was made from, shown in the history as the person's side of it. */
      image?: { name: string; dataUrl: string };
      answer?: string;
      session?: DesignSession;
      usage?: { calls: number };
      /** True when the user's message is already in the conversation (e.g. while revising a design). */
      skipUser?: boolean;
    } = {},
  ) => {
    const { append, setSession } = conversation.writer();
    const report = result.report;
    const user = opts.skipUser
      ? undefined
      : message("user", opts.asked ?? `Import ${from}`, {
          ...(opts.image ? { image: opts.image } : {}),
        });
    if (opts.session) setSession(sessionRecord(opts.session));
    if (!result.proposal) {
      const reply = message("assistant", `Nothing in ${from} could be turned into components.`, {
        list: plainReportLines(report),
      });
      if (user) append(user, reply);
      else append(reply);
      setTab("assistant");
      return;
    }
    const reply = report.design
      ? message("assistant", opts.answer || `Here is an SST version of ${from}.`, {
          design: report.design as unknown as Record<string, unknown>,
          ...(opts.usage ? { usage: opts.usage } : {}),
        })
      : message("assistant", `Here is what ${from} contains.`, { list: plainReportLines(report) });
    if (user) append(user, reply);
    else append(reply);
    setProposal({
      ...result.proposal,
      messageId: reply.id,
      // A revision is made from the canvas before the import; Accept replaces it with this one.
      base: live.current.graph,
      ...(report.design ? { fromImport: true } : {}),
    });
    setTab("assistant");
  };
  /** Challenge the design: the architect revises it, and the pending proposal is replaced by the revised one. */
  const challengeDesign = async (text: string) => {
    const s = readSession(conversation.session);
    if (!s || designLive) return;
    const { append, setSession } = conversation.writer();
    const abort = new AbortController();
    designAbort.current = abort;
    append(message("user", text));
    setDesignLive({ text: "", steps: [] });
    const onEvent = (e: DesignEvent) =>
      setDesignLive((cur) => {
        const prev = cur ?? { text: "", steps: [] };
        if (e.type === "tool")
          return { ...prev, steps: [...prev.steps, { label: e.label, done: false, ok: true }] };
        const steps = [...prev.steps];
        const i = steps.findLastIndex((step) => !step.done && step.label === e.label);
        if (i >= 0) steps[i] = { label: e.label, done: true, ok: e.ok };
        return { ...prev, steps };
      });
    try {
      const result = await askToDesign({
        apiKey: ai.apiKey,
        model: designModel,
        baseUrl: ai.baseUrl,
        fetch: ai.fetch,
        reading: s.reading,
        intent: s.intent,
        previous: s.design,
        clouds: cloudsFor(s.base.app.home, s.reading, cloudsOf(s.base)),
        challenge: text,
        history: s.history,
        onEvent,
        signal: abort.signal,
      });
      if (!result.ok) {
        append(
          message(
            "assistant",
            result.error === "Stopped."
              ? "Stopped."
              : explainImportError("design", designModel, result.error),
            { error: result.error !== "Stopped." },
          ),
        );
        return;
      }
      const history = [
        ...s.history,
        { role: "user" as const, text },
        { role: "architect" as const, text: result.design.answer || "Revised the design." },
      ];
      const next: DesignSession = { ...s, design: result.design, history };
      setProposal(undefined);
      setSession(sessionRecord(next));
      showImport(proposalFromDesign(s.base, result, `Import ${s.name}`), s.name, {
        skipUser: true,
        answer: result.design.answer || "Revised the design.",
      });
    } finally {
      designAbort.current = undefined;
      setDesignLive(undefined);
    }
  };
  /** A Pulumi link is "done" when the canvas has it, so it is right after a reload too. */
  const linkState = (link: PulumiLink): LinkState => {
    const from = graph.nodes.find((n) => n.name === link.from);
    const to = graph.nodes.find((n) => n.name === link.to);
    if (!from || !to) return "waiting";
    return graph.edges.some((e) => e.from === from.id && e.to === to.id) ? "done" : "ready";
  };
  const approveLink = (link: PulumiLink) => {
    // The person's own yes: the same connection they would draw by hand, through the same canvas rules.
    const g = live.current.graph;
    const from = g.nodes.find((n) => n.name === link.from);
    const to = g.nodes.find((n) => n.name === link.to);
    if (!from || !to) {
      say(`${link.from} or ${link.to} is not on the canvas (was the proposal accepted?).`);
      return;
    }
    onConnect({ source: from.id, target: to.id, sourceHandle: null, targetHandle: null });
    // The link is the person's own change to the import, not a reason to close the discussion about it.
    const s = readSession(conversation.session);
    if (s?.acceptedShape !== undefined && s.acceptedShape === canvasShape(g))
      queueMicrotask(() =>
        conversation
          .writer()
          .setSession(sessionRecord({ ...s, acceptedShape: canvasShape(live.current.graph) })),
      );
  };
  const importFile = async (file: File) => {
    if (proposal) return say("Accept or discard the current proposal first.");
    const kind = classifyFile({ name: file.name, type: file.type, size: file.size });
    if (kind.error) return say(kind.error);
    if (kind.kind === "pdf")
      return say("PDF is not read yet. Export the page as PNG or JPG and drop that.");
    if (kind.kind === "unsupported") return say("Drop a PNG, JPG, WebP or a .drawio file.");
    if (kind.kind === "drawio") {
      const parsed = await parseDrawio(await file.text());
      if (!parsed.ok) return say(`Could not read that draw.io file: ${parsed.error}`);
      return showImport(
        proposalFromReading(
          live.current.graph,
          readingFromDrawio(parsed.cells, parsed.edges),
          `Import ${file.name}`,
        ),
        file.name,
      );
    }
    if (!ai.connected)
      return say(
        "Reading an image needs a model: connect OpenRouter or add a key in the Assistant tab first.",
      );
    const mime = file.type as PendingImage["mime"];
    setPendingImage({ name: file.name, mime, dataUrl: await readFileAsDataUrl(file) });
  };
  const sendImage = async () => {
    if (!pendingImage) return;
    setReading(true);
    setImportError(undefined);
    const result = await askToReadImage({
      apiKey: ai.apiKey,
      model: readModel,
      baseUrl: ai.baseUrl,
      fetch: ai.fetch,
      image: { mime: pendingImage.mime, dataUrl: pendingImage.dataUrl },
      clouds: cloudsOf(live.current.graph),
    });
    const name = pendingImage.name;
    const kept = await shrinkImage(pendingImage.dataUrl);
    if (!result.ok) {
      // Keep the panel open so a different model can be chosen and tried again.
      setReading(false);
      return setImportError(explainImportError("read", readModel, result.error));
    }
    // The picture is only evidence of what the system is for: a second, text-only step designs the SST equivalent.
    const designed = await askToDesign({
      apiKey: ai.apiKey,
      model: designModel,
      baseUrl: ai.baseUrl,
      fetch: ai.fetch,
      reading: readingText(result.reading),
      intent: result.reading.intent,
      clouds: cloudsFor(
        live.current.graph.app.home,
        readingText(result.reading),
        cloudsOf(live.current.graph),
      ),
    });
    setReading(false);
    if (designed.ok) {
      setPendingImage(undefined);
      const base = live.current.graph;
      const session: DesignSession = {
        reading: readingText(result.reading),
        intent: result.reading.intent,
        design: designed.design,
        base,
        name,
        history: [],
      };
      return showImport(proposalFromDesign(base, designed, `Import ${name}`), name, {
        ...(kept ? { image: { name, dataUrl: kept } } : {}),
        session,
        answer: designed.design.answer || `Here is an SST version of ${name}.`,
      });
    }
    // The picture was read; only the design failed. Say so, and offer what the picture literally contains.
    setPendingImage(undefined);
    say(
      `${explainImportError("design", designModel, designed.error)} Showing what the picture literally contains.`,
    );
    showImport(proposalFromReading(live.current.graph, result.reading, `Import ${name}`), name, {
      ...(kept ? { image: { name, dataUrl: kept } } : {}),
    });
  };

  // ---- several at once: align, distribute, copy, paste
  const selectedBoxes = (): Box[] => {
    const fb = view === "icons" ? { w: 128, h: 104 } : { w: 160, h: 56 };
    return flow
      .getNodes()
      .filter((n) => selectedIds.includes(n.id) && n.type !== "area")
      .map((n) => ({
        id: n.id,
        x: n.position.x,
        y: n.position.y,
        w: n.measured?.width ?? (typeof n.style?.width === "number" ? n.style.width : fb.w),
        h: n.measured?.height ?? (typeof n.style?.height === "number" ? n.style.height : fb.h),
      }));
  };
  const arrange = async (op: string) => {
    const boxes = selectedBoxes();
    const [kind, arg] = op.split(":");
    if (boxes.length < (kind === "distribute" ? 3 : 2))
      return say(
        kind === "distribute"
          ? "Select three or more components to distribute them."
          : "Select two or more components first (shift-drag a box around them).",
      );
    const moved =
      kind === "align"
        ? alignBoxes(boxes, arg as AlignMode)
        : distributeBoxes(boxes, arg as DistributeAxis);
    if (!moved.size) return say("Already lined up.");
    if (!(await checkpoint(kind === "align" ? "Align components" : "Distribute components")))
      return;
    const g = live.current.graph;
    const d = diagramOf(g);
    applyCanvas(
      {
        ...g,
        nodes: g.nodes.map((n) => (moved.has(n.id) ? { ...n, position: moved.get(n.id)! } : n)),
        ...(d.shapes.length
          ? {
              diagram: {
                ...d,
                shapes: d.shapes.map((sh) =>
                  moved.has(sh.id) ? { ...sh, position: moved.get(sh.id)! } : sh,
                ),
              },
            }
          : {}),
      },
      { layoutOnly: true },
    );
    say(
      `${kind === "align" ? "Aligned" : "Distributed"} ${moved.size} components. Undo is in the assistant panel.`,
    );
  };
  const copyNow = () => {
    if (!selectedIds.length) return say("Select something to copy first.");
    const clip = copySelection(live.current.graph, selectedIds);
    if (!clip.nodes.length && !clip.shapes.length)
      return say("Custom code cannot be copied: it is locked. Copy it in the code panel.");
    copied.current = clip;
    pastes.current = 0;
    say(
      `Copied ${clip.nodes.length + clip.shapes.length}.${clip.skipped.length ? " Custom code was left out: it is locked." : ""}`,
    );
  };
  const pasteNow = async () => {
    const clip = copied.current;
    if (!clip) return say("Nothing copied yet.");
    if (!(await checkpoint("Paste"))) return;
    pastes.current += 1;
    const step = 40 * pastes.current;
    const r = pasteSelection(live.current.graph, clip, { x: step, y: step });
    applyCanvas(r.graph);
    window.setTimeout(
      () => flow.setNodes((ns) => ns.map((n) => ({ ...n, selected: r.newIds.includes(n.id) }))),
      80,
    );
    say(
      r.warnings.length
        ? `Pasted. ${r.warnings.join(" ")}`
        : `Pasted ${r.newIds.length}. Undo is in the assistant panel.`,
    );
  };
  // The latest handlers, for the one keyboard listener below.
  const shortcut = useRef<(a: ShortcutAction) => void>(() => {});
  shortcut.current = (a) => {
    if (proposal) return;
    if (a === "copy") copyNow();
    else if (a === "paste") void pasteNow();
    else if (a === "duplicate") {
      copyNow();
      if (copied.current) void pasteNow();
    } else if (a === "selectAll")
      flow.setNodes((ns) => ns.map((n) => (n.type === "area" ? n : { ...n, selected: true })));
    else if (a === "tidy") void tidy();
    else if (a === "undo") undoCanvas();
    else if (a === "redo") redoCanvas();
    else if (a === "fit") void flow.fitView({ duration: 300 });
    else if (a === "escape")
      flow.setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (isTypingTarget(el?.tagName ?? "", !!el?.isContentEditable)) return;
      const action = actionFor(e, /Mac|iPhone|iPad/.test(navigator.platform));
      if (!action) return;
      // Escape is also how menus close: let it through untouched.
      if (action !== "escape") e.preventDefault();
      shortcut.current(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** The diagram as an image or a draw.io file, as it looks now (icons or cards, light or dark, areas and groups). */
  const exportAs = async (format: "svg" | "png" | "drawio") => {
    const g = live.current.graph;
    if (!g.nodes.length) return say("Nothing to export yet.");
    const nodes = flow.getNodes().filter((n) => n.type === "low");
    const sizes = new Map(
      nodes
        .filter((n) => n.measured?.width && n.measured?.height)
        .map((n) => [n.id, { w: n.measured!.width!, h: n.measured!.height! }]),
    );
    const fallback = view === "icons" ? { w: 128, h: 104 } : { w: 160, h: 56 };
    const boxes = new Map(
      nodes.map((n) => {
        const s = sizes.get(n.id) ?? fallback;
        return [n.id, { x: n.position.x, y: n.position.y, w: s.w, h: s.h }] as const;
      }),
    );
    const opts = {
      sizes,
      fallback,
      view,
      theme: window.matchMedia?.("(prefers-color-scheme: dark)").matches
        ? ("dark" as const)
        : ("light" as const),
      groups: deriveAreas(g, boxes, { cloud: showCloud }).map((a) => ({
        id: a.id,
        label: a.label,
        tone: a.tone,
        rect: a.rect,
      })),
    };
    const base = g.app.name.replace(/[^\w.-]+/g, "-") || "diagram";
    try {
      if (format === "svg")
        downloadText(`${base}.svg`, diagramToSvg(g, opts), "image/svg+xml;charset=utf-8");
      else if (format === "drawio")
        downloadText(`${base}.drawio`, diagramToDrawio(g, opts), "application/xml;charset=utf-8");
      else downloadBlob(`${base}.png`, await svgToPng(diagramToSvg(g, opts), 2));
      say(
        `Exported ${base}.${format}.${format === "drawio" ? " It is a one-way export: edits in draw.io do not come back." : ""}`,
      );
    } catch (err) {
      say(`Could not export: ${String(err).replace(/^\w*Error: /, "")}`);
    }
  };

  /** Adds a component where a drag was let go and connects it, directly or through a new Function, as one change. */
  const addAndConnect = async (pick: NonNullable<typeof picker>, choice: Choice) => {
    setPicker(undefined);
    const g0 = live.current.graph;
    const from = g0.nodes.find((n) => n.id === pick.fromId);
    if (!from) return;
    const at = flow.screenToFlowPosition({ x: pick.x, y: pick.y });
    if (!(await checkpoint(`Add ${label(choice.kind)} and connect it to ${from.name}`))) return;
    const g = live.current.graph;
    if (!g.nodes.some((n) => n.id === pick.fromId)) return;
    const fresh = newNode(g, choice.kind, freeSpot(g, at));
    const withFresh = { ...g, nodes: [...g.nodes, fresh] };
    const [a, b] = pick.side === "source" ? [pick.fromId, fresh.id] : [fresh.id, pick.fromId];
    // The choice says which it is (see connectChoices); if the rules now disagree, say so rather than do the other.
    const made = choice.how === "direct" ? edgeFor(withFresh, a, b) : undefined;
    if (typeof made === "string") return say(made);
    const next = made
      ? withEdge(withFresh, { id: edgeId(made), ...made })
      : throughFunction(withFresh, a, b);
    if (!next) return say("That connection could not be made.");
    selectNext.current = fresh.id;
    applyCanvas(withSignInCors(next));
    setSelected({ type: "node", id: fresh.id });
    say(
      `Added ${fresh.name} and connected it ${choice.how === "via" ? "through a new Function" : `(${choice.text})`}. Undo is in the assistant panel.`,
    );
  };

  const addNode = (kind: string, position: { x: number; y: number }) => {
    const g = live.current.graph;
    const node = newNode(g, kind, freeSpot(g, position));
    applyCanvas({ ...g, nodes: [...g.nodes, node] });
    selectNext.current = node.id;
    setSelected({ type: "node", id: node.id });
  };

  const updateNode = (id: string, change: (n: GNode) => GNode) => {
    const g = live.current.graph;
    applyCanvas({ ...g, nodes: g.nodes.map((n) => (n.id === id ? change(n) : n)) });
  };

  // The whole project as files: what would be deployed, and what the workbench edits.
  const project = useMemo(
    () => projectFiles(graph, { ...userFiles, [INFRA_FILE]: code }),
    [graph, code, userFiles],
  );

  // ---- saving to the local server
  const stackId = initial.meta.id;
  // One conversation per stack, shared by the canvas chat and the workbench, kept by the server.
  const conversation = useConversation(stackId);
  // A proposal that was waiting when the page was closed comes back with its conversation, if the canvas is still what it was made from.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a conversation that has just been opened is checked
  useEffect(() => {
    if (conversation.loading || proposalNow.current) return;
    const kept = readSession(conversation.session);
    if (!kept) return;
    // Waiting for a yes: the design was never accepted, or it was revised after it was. The canvas must be what the proposal is made from.
    const waiting = JSON.stringify(kept.design) !== kept.appliedDesign;
    const from = kept.acceptedShape === undefined ? kept.base : undefined;
    if (!waiting) return;
    if (
      from
        ? canvasShape(from) !== canvasShape(live.current.graph)
        : kept.acceptedShape !== canvasShape(live.current.graph)
    )
      return;
    const again = proposalFromDesign(
      kept.base,
      {
        ok: true,
        design: kept.design,
        operations: [],
        pulumiLinks: [],
        remaining: [],
        steps: 0,
        ms: 0,
      },
      `Import ${kept.name}`,
    );
    const last = [...conversation.messages].reverse().find((m) => messageView(m).design);
    if (again.proposal)
      setProposal({
        ...again.proposal,
        base: live.current.graph,
        fromImport: true,
        ...(last ? { messageId: last.id } : {}),
      });
  }, [conversation.loading, conversation.chatId]);
  const discussion: Discussion = {
    open: discussionOpen(
      readSession(conversation.session),
      !!proposal?.fromImport,
      canvasShape(graph),
    ),
    busy: designLive !== undefined,
    live: designLive,
    stop: () => designAbort.current?.abort(),
    challenge: challengeDesign,
    linkState,
    approveLink,
  };
  const siteName = (id: string) => graph.nodes.find((n) => n.id === id)?.name ?? "a removed site";
  const latest = useRef<Saved>({ graph, code, userFiles });
  latest.current = { graph, code, userFiles };
  const dirty = useRef(false);
  const saves = useRef<Promise<void>>(Promise.resolve());
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error">("saved");
  // ---- points to go back to: the stack just before each accepted assistant change
  const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([]);
  useEffect(() => {
    backend.api
      .listSnapshots(stackId)
      .then(setSnapshots)
      .catch(() => {});
  }, [backend.api, stackId]);

  /** Saves the stack as it is now. Resolves to false (and says so) if it could not be kept. */
  const checkpoint = useCallback(
    async (label: string, messageId?: string): Promise<boolean> => {
      try {
        const snap = await backend.api.saveSnapshot(stackId, {
          ...latest.current,
          // The request that led to it, shortened: a long request is fine as a label's start.
          label: label.length > 200 ? `${label.slice(0, 199)}…` : label,
          ...(messageId ? { messageId } : {}),
        });
        setSnapshots((list) => [snap, ...list]);
        return true;
      } catch (err) {
        say(`Could not keep a point to go back to: ${String(err).replace(/^\w*Error: /, "")}`);
        return false;
      }
    },
    [stackId, say, backend.api.saveSnapshot],
  );

  /** Puts the canvas, code and files back as they were. The state left behind is kept first, so this can be undone. */
  const restore = useCallback(
    async (snapshotId: string) => {
      try {
        const snap = await backend.api.readSnapshot(stackId, snapshotId);
        if (!(await checkpoint(`Before going back to "${snap.label}"`))) return;
        setProposal(undefined);
        live.current = { graph: snap.graph, code: snap.code };
        setGraph(snap.graph);
        setCode(snap.code);
        backend.liveSync?.pushLocalGraph(stackId, snap.graph);
        // A page has its own history (in its workbench): going back on the stack leaves existing pages as they are.
        setUserFiles(
          filesAfterStackRestore(
            latest.current.userFiles,
            snap.userFiles,
            latest.current.graph,
            snap.graph,
          ),
        );
        setOrigin("canvas");
        say(`Went back to before "${snap.label.slice(0, 60)}"`);
      } catch (err) {
        say(`Could not go back: ${String(err).replace(/^\w*Error: /, "")}`);
      }
    },
    [stackId, checkpoint, say, backend.api.readSnapshot, backend.liveSync],
  );

  const goBack = (messageId: string) => {
    const snap = snapshots.find((x) => x.messageId === messageId);
    return snap ? () => void restore(snap.id) : undefined;
  };
  const onUndo = snapshots[0] ? () => void restore(snapshots[0]!.id) : undefined;

  /** Accepting the assistant's canvas proposal keeps a point to go back to first. */
  const proposalNow = useRef(proposal);
  proposalNow.current = proposal;
  const [accepting, setAccepting] = useState(false);
  const acceptProposal = async () => {
    if (!proposal || accepting) return;
    const accepted = proposal;
    // The proposal was made from the canvas as it was then; edits since would be overwritten.
    if (accepted.base && shapeOf(accepted.base) !== shapeOf(live.current.graph)) {
      say("The canvas changed since this was proposed. Discard it and ask again.");
      return;
    }
    setAccepting(true);
    try {
      if (!(await checkpoint(accepted.request, accepted.messageId))) return;
      // Discarded, or replaced by a new request, while the snapshot was being kept.
      if (proposalNow.current !== accepted) return;
      applyCanvas(accepted.graph);
      setProposal(undefined);
      // An accepted import stays open for discussion for as long as the canvas is what it made.
      const kept = readSession(conversation.session);
      if (accepted.fromImport && kept)
        conversation.writer().setSession(
          sessionRecord({
            ...kept,
            acceptedShape: canvasShape(live.current.graph),
            appliedDesign: JSON.stringify(kept.design),
          }),
        );
    } finally {
      setAccepting(false);
    }
  };

  const [devOpen, setDevOpen] = useState(false);
  const [cloudOpen, setCloudOpen] = useState(() => {
    try {
      const sp = new URL(window.location.href).searchParams;
      return sp.get("cloud") === "1" || sp.has("git_reconnected") || sp.has("git_oauth_error");
    } catch {
      return false;
    }
  });

  /**
   * Writes the latest edits to disk. Saves never overlap, and a save that starts late still sends
   * the newest state, because it reads `latest` when it runs rather than when it was requested.
   */
  const flush = useCallback((): Promise<void> => {
    const next = saves.current.then(async () => {
      if (!dirty.current) return;
      dirty.current = false;
      setSaveState("saving");
      try {
        await backend.api.saveStack(stackId, latest.current);
        setSaveState(dirty.current ? "saving" : "saved");
      } catch (err) {
        dirty.current = true;
        setSaveState("error");
        throw err;
      }
    });
    saves.current = next.catch(() => {});
    return next;
  }, [backend.api, stackId]);

  const firstRender = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: any edit to these three means "needs saving"
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    dirty.current = true;
    setSaveState("saving");
    const timer = window.setTimeout(() => void flush().catch(() => {}), 600);
    return () => window.clearTimeout(timer);
  }, [graph, code, userFiles, flush]);

  // Closing the tab mid-edit: send what is pending. Best effort; browsers cap the size of such a request.
  useEffect(() => {
    const onHide = () => {
      if (!dirty.current) return;
      if (backend.mode === "cloud") {
        void flush().catch(() => {});
        return;
      }
      void fetch(`/api/stacks/${stackId}`, {
        method: "PUT",
        keepalive: true,
        headers: { "content-type": "application/json", "x-ezzo-low": "1" },
        body: JSON.stringify(latest.current),
      }).catch(() => {});
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [backend.mode, flush, stackId]);

  const site = workbench ? graph.nodes.find((n) => n.id === workbench) : undefined;
  const siteTemplate = site ? templateFor(site.kind) : undefined;
  const siteRoot = site && typeof site.props.path === "string" ? `${site.props.path}/` : undefined;
  const siteFiles = useMemo(() => {
    if (!siteRoot) return {};
    return Object.fromEntries(
      Object.entries(project)
        .filter(([path]) => path.startsWith(siteRoot))
        .map(([path, contents]) => [path.slice(siteRoot.length), contents]),
    );
  }, [project, siteRoot]);

  // ---- the open site's own history: its files only, so going back on a page never undoes the infrastructure
  const [siteSnapshots, setSiteSnapshots] = useState<SnapshotSummary[]>([]);
  useEffect(() => {
    setSiteSnapshots([]);
    if (!siteRoot) return;
    let current = true;
    backend.api
      .listSnapshots(stackId, siteRoot)
      .then((list) => current && setSiteSnapshots(list))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [backend.api, stackId, siteRoot]);

  /** Keeps the open site's files as they are now. Resolves to false (and says so) if they could not be kept. */
  const siteCheckpoint = useCallback(
    async (label: string, messageId?: string): Promise<boolean> => {
      if (!siteRoot) return false;
      try {
        const snap = await backend.api.saveSiteSnapshot(stackId, {
          label: label.length > 200 ? `${label.slice(0, 199)}…` : label,
          ...(messageId ? { messageId } : {}),
          site: siteRoot,
          userFiles: filesUnder(latest.current.userFiles, siteRoot),
        });
        setSiteSnapshots((list) => [snap, ...list]);
        return true;
      } catch (err) {
        say(`Could not keep a point to go back to: ${String(err).replace(/^\w*Error: /, "")}`);
        return false;
      }
    },
    [backend.api, stackId, siteRoot, say],
  );

  /** Puts the open site's files back as they were, and nothing else. What is left behind is kept first. */
  const restoreSite = useCallback(
    async (snapshotId: string) => {
      if (!siteRoot) return;
      try {
        const snap = await backend.api.readSiteSnapshot(stackId, snapshotId);
        if (snap.site !== siteRoot) throw new Error("That point belongs to another site");
        if (!(await siteCheckpoint(`Before going back to "${snap.label}"`))) return;
        setUserFiles((files) => replaceSite(files, siteRoot, snap.userFiles));
        say(`Went back to before "${snap.label.slice(0, 60)}"`);
      } catch (err) {
        say(`Could not go back: ${String(err).replace(/^\w*Error: /, "")}`);
      }
    },
    [backend.api, stackId, siteRoot, siteCheckpoint, say],
  );
  const goBackSite = (messageId: string) => {
    const snap = siteSnapshots.find((x) => x.messageId === messageId);
    return snap ? () => void restoreSite(snap.id) : undefined;
  };
  // What the workbench shows now: starter files count too, not only ones the person has edited.
  const siteFilesNow = useRef(siteFiles);
  siteFilesNow.current = siteFiles;

  const selNode =
    selected?.type === "node" ? graph.nodes.find((n) => n.id === selected.id) : undefined;
  // The workbench is for sites the designer manages; a folder written by hand is left to the person's editor.
  const selTemplate = selNode ? templateFor(selNode.kind) : undefined;
  const sitePath = typeof selNode?.props.path === "string" ? selNode.props.path : undefined;
  const siteManaged =
    selTemplate && sitePath ? isManagedSite(userFiles, selTemplate, sitePath) : false;
  const selShape =
    selected?.type === "node"
      ? diagramOf(graph).shapes.find((sh) => sh.id === selected.id)
      : undefined;
  // The areas the code implies (a VPC around what references it, optionally the AWS Cloud), from the components as drawn
  // right now, so they follow a component while it is dragged.
  const visible = useMemo(() => visibleNodeIds(graph, viewFilter), [graph, viewFilter]);
  const areaNodes = useMemo(() => {
    const fallback = view === "icons" ? { w: 128, h: 104 } : { w: 160, h: 56 };
    const boxes = new Map(
      rfNodes
        .filter((n) => n.type === "low" && visible.has(n.id))
        .map((n) => [
          n.id,
          {
            x: n.position.x,
            y: n.position.y,
            w: n.measured?.width ?? fallback.w,
            h: n.measured?.height ?? fallback.h,
          },
        ]),
    );
    return deriveAreas(graph, boxes, { cloud: showCloud }).map((a) => ({
      id: a.id,
      type: "area",
      position: { x: a.rect.x, y: a.rect.y },
      data: { area: a },
      // Explicit size: React Flow hides a node until it has measured it, and these are rebuilt on every move.
      width: a.rect.w,
      height: a.rect.h,
      style: { width: a.rect.w, height: a.rect.h },
      zIndex: -2,
      draggable: false,
      selectable: false,
      deletable: false,
      focusable: false,
    }));
  }, [graph, rfNodes, showCloud, view, visible]);
  // "Compatible with selection": only while a component is selected; otherwise the full list shows.
  const compatible = useMemo(
    () =>
      onlyCompatible && selNode ? (kinds: string[]) => compatibleKinds(selNode, kinds) : undefined,
    [onlyCompatible, selNode],
  );
  const enabledClouds = useMemo(() => cloudsOf(graph), [graph]);
  const palette = useMemo(
    () => paletteForClouds(entries, enabledClouds, query, compatible, selNode),
    [enabledClouds, query, compatible, selNode],
  );
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    try {
      const saved = sessionStorage.getItem(PALETTE_OPEN_KEY);
      if (saved) return JSON.parse(saved) as Record<string, boolean>;
    } catch {}
    const used = new Set(initial.graph.nodes.map((n) => nodeCloud(n.kind)).filter(Boolean));
    if (used.size > 0) {
      return {
        aws: used.has("aws"),
        cloudflare: used.has("cloudflare"),
        annotation: false,
      };
    }
    return {
      aws: initial.graph.app.home !== "cloudflare",
      cloudflare: initial.graph.app.home === "cloudflare",
      annotation: false,
    };
  });
  const setGroupOpen = (key: string, open: boolean) => {
    setOpenGroups((prev) => {
      if (prev[key] === open) return prev;
      const next = { ...prev, [key]: open };
      try {
        sessionStorage.setItem(PALETTE_OPEN_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };
  const searching = query.trim().length > 0;

  const selEdge =
    selected?.type === "edge" ? graph.edges.find((e) => e.id === selected.id) : undefined;
  const lockedCount = graph.nodes.filter((n) => !n.managed).length;

  return (
    <div className="app" data-mobile-pane={mobilePane}>
      <header>
        <button
          type="button"
          onClick={() =>
            void flush()
              .catch(() => {})
              .finally(onBack)
          }
          title="Back to your stacks"
        >
          ← Stacks
        </button>
        <b>{initial.meta.name}</b>
        <span className="pill">SST {sstVersion}</span>
        <CloudPill graph={graph} />
        <span className={`pill save ${saveState}`} role="status">
          {saveState === "saved"
            ? "Saved"
            : saveState === "saving"
              ? "Saving…"
              : "Not saved, will retry on the next edit"}
        </span>
        <button
          type="button"
          onClick={() => setCloudOpen(true)}
          title="Deploy a short-lived preview to your own cloud account through your GitHub Actions"
        >
          Test in cloud
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => setDevOpen(true)}
          title="Deploy this stack to a dev stage in your AWS account"
        >
          Dev stage
        </button>
        {backend.slots?.renderHeaderExtras?.({ stackId: initial.meta.id, graph })}
        <span
          className="status"
          title={`${graph.nodes.length} components · ${graph.edges.length} connections · ${lockedCount} locked · last change from ${origin}`}
        >
          <span className="status-full">
            {graph.nodes.length} components · {graph.edges.length} connections · {lockedCount}{" "}
            locked · last change from {origin}
          </span>
          <span className="status-short" aria-hidden="true">
            {graph.nodes.length} parts · {graph.edges.length} links
          </span>
        </span>
        <ThemeToggle />
      </header>

      <nav className="mobile-pane-bar" aria-label="Workspace panels">
        {(["palette", "canvas", "inspector"] as const).map((pane) => (
          <button
            key={pane}
            type="button"
            className={mobilePane === pane ? "active" : undefined}
            aria-pressed={mobilePane === pane}
            onClick={() => setMobilePane(pane)}
          >
            {pane === "palette" ? "Components" : pane === "canvas" ? "Canvas" : "Inspector"}
          </button>
        ))}
      </nav>

      <aside className="palette" aria-label="Component palette">
        <div className="palette-head">
          <div className="palette-search">
            <svg
              className="palette-search-icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
              <path
                d="M10.75 10.75L14 14"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
            <input
              type="search"
              name="component-search"
              autoComplete="off"
              data-1p-ignore="true"
              data-lpignore="true"
              aria-label="Search components"
              placeholder="Search components"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="palette-hint">Drag onto the canvas, or double-click to add.</div>
          <label className={`compat${selNode ? "" : " off"}`}>
            <input
              type="checkbox"
              checked={onlyCompatible}
              disabled={!selNode}
              onChange={(e) => setOnlyCompatible(e.target.checked)}
            />
            <span>
              Compatible with selection
              <small role="status">
                {selNode
                  ? `${palette.fitting} can connect to ${selNode.name}`
                  : "Select a component first"}
              </small>
            </span>
          </label>
        </div>
        <div className="palette-body">
          {(() => {
            const visibleGroups = palette.groups.filter((g) => g.items.length > 0);
            if (visibleGroups.length === 0) {
              return (
                <div className="palette-empty" role="status">
                  {searching
                    ? `No SST components match “${query.trim()}”.`
                    : "No SST components can connect to the current selection."}
                </div>
              );
            }
            return visibleGroups.map(({ cloud: group, items }) => {
              const isOpen = searching ? true : (openGroups[group] ?? true);
              const byCategory = PALETTE_CATEGORIES.map((cat) => ({
                cat,
                items: items.filter((e) => categoryOf(e.kind) === cat),
              })).filter((c) => c.items.length > 0);
              const showCategories = !searching && byCategory.length > 1;
              return (
                <details
                  key={group}
                  className="palette-group"
                  open={isOpen}
                  onToggle={(e) => {
                    if (!searching) setGroupOpen(group, e.currentTarget.open);
                  }}
                >
                  <summary className="palette-group-head">
                    <span className="palette-group-title">
                      <span className="palette-chevron" aria-hidden="true" />
                      <span className={`dot ${group}`} />
                      {group === "aws" ? "AWS" : "Cloudflare"}
                    </span>
                    <span className="palette-count">{items.length}</span>
                  </summary>
                  {showCategories ? (
                    <div className="palette-cats">
                      {byCategory.map(({ cat, items: catItems }) => (
                        <div key={cat} className="palette-cat">
                          <div className="palette-cat-label">{CATEGORY_LABEL[cat]}</div>
                          <div className="palette-items">
                            {catItems.map((e) => (
                              <button
                                type="button"
                                key={e.kind}
                                className="item"
                                draggable
                                title={plainText(e.description)}
                                onDragStart={(ev) =>
                                  ev.dataTransfer.setData("application/low-kind", e.kind)
                                }
                                onDoubleClick={() =>
                                  addNode(
                                    e.kind,
                                    flow.screenToFlowPosition({
                                      x: window.innerWidth / 2 - 100,
                                      y: window.innerHeight / 2,
                                    }),
                                  )
                                }
                              >
                                <span className={`dot ${group}`} />
                                <span className="item-label">{label(e.kind)}</span>
                                <SiteTag kind={e.kind} />
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="palette-items">
                      {items.map((e) => (
                        <button
                          type="button"
                          key={e.kind}
                          className="item"
                          draggable
                          title={plainText(e.description)}
                          onDragStart={(ev) =>
                            ev.dataTransfer.setData("application/low-kind", e.kind)
                          }
                          onDoubleClick={() =>
                            addNode(
                              e.kind,
                              flow.screenToFlowPosition({
                                x: window.innerWidth / 2 - 100,
                                y: window.innerHeight / 2,
                              }),
                            )
                          }
                        >
                          <span className={`dot ${group}`} />
                          <span className="item-label">{label(e.kind)}</span>
                          <SiteTag kind={e.kind} />
                        </button>
                      ))}
                    </div>
                  )}
                </details>
              );
            });
          })()}
          {(!searching || /annot|group|note|text/i.test(query)) && (
            <details
              className="palette-group"
              open={searching ? true : (openGroups.annotation ?? false)}
              onToggle={(e) => {
                if (!searching) setGroupOpen("annotation", e.currentTarget.open);
              }}
            >
              <summary className="palette-group-head">
                <span className="palette-group-title">
                  <span className="palette-chevron" aria-hidden="true" />
                  Annotation
                </span>
                <span className="palette-count">3</span>
              </summary>
              <div className="palette-items">
                {(
                  [
                    ["group", "Group", "A labelled box to keep components together"],
                    ["note", "Note", "A sticky note"],
                    ["text", "Text", "A piece of text"],
                  ] as const
                ).map(([type, name, hint]) => (
                  <button
                    type="button"
                    key={type}
                    className="item annotation"
                    draggable
                    title={`${hint}. Part of the picture only: it never goes into your code.`}
                    onDragStart={(ev) =>
                      ev.dataTransfer.setData("application/low-kind", `shape:${type}`)
                    }
                    onClick={() =>
                      addShapeAt(
                        type,
                        flow.screenToFlowPosition({
                          x: window.innerWidth / 2 - 100,
                          y: window.innerHeight / 2,
                        }),
                      )
                    }
                  >
                    <span className="dot" />
                    <span className="item-label">{name}</span>
                  </button>
                ))}
              </div>
            </details>
          )}
          <PulumiResults
            query={query}
            clouds={enabledClouds}
            compatible={compatible}
            onAdd={(kind) =>
              addNode(
                kind,
                flow.screenToFlowPosition({
                  x: window.innerWidth / 2 - 100,
                  y: window.innerHeight / 2,
                }),
              )
            }
          />
        </div>
      </aside>

      <main
        className={`canvas${marks ? " dragging" : ""}`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const dropped = e.dataTransfer.files[0];
          if (dropped) {
            e.preventDefault();
            void importFile(dropped);
            return;
          }
          const kind = e.dataTransfer.getData("application/low-kind");
          const at = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
          if (kind.startsWith("shape:")) addShapeAt(kind.slice(6) as DiagramShape["type"], at);
          else if (kind) addNode(kind, at);
        }}
      >
        {graph.nodes.length === 0 && (
          <div className="canvas-empty">
            <strong>Start your stack</strong>
            <p>
              Drag a component from the left (or double-click one). Components tagged{" "}
              <span className="item-tag">site</span> open an editor for the web pages.
            </p>
            <p>Or use Import… to turn an architecture picture into a stack.</p>
          </div>
        )}
        <div className="canvas-tools">
          <CloudsControl
            graph={graph}
            disabled={!!proposal}
            onChange={(next) => applyCanvas(next)}
            onRefuse={(reason) => say(reason)}
          />
          <button
            type="button"
            className="tidy"
            disabled={!!proposal}
            onClick={() => void tidy()}
            title="Arrange the components left to right, with nothing on top of anything. The code does not change."
          >
            Tidy
          </button>
          <button
            type="button"
            className="tidy"
            disabled={historyCounts.undo === 0 || !!proposal}
            title="Undo canvas edit (Cmd/Ctrl+Z)"
            aria-label="Undo canvas edit"
            onClick={undoCanvas}
          >
            ↶
          </button>
          <button
            type="button"
            className="tidy"
            disabled={historyCounts.redo === 0 || !!proposal}
            title="Redo canvas edit (Cmd/Ctrl+Shift+Z)"
            aria-label="Redo canvas edit"
            onClick={redoCanvas}
          >
            ↷
          </button>
          <button
            type="button"
            className="tidy"
            disabled={!!proposal}
            title="Turn a picture of an architecture (PNG, JPG, WebP) or a .drawio file into a proposal. You can also drop it on the canvas."
            onClick={() => importInput.current?.click()}
          >
            Import…
          </button>
          <input
            id="diagram-import-input"
            name="diagramImport"
            ref={importInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,.drawio,.xml,application/pdf"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void importFile(f);
            }}
          />
          <fieldset className="view-switch">
            <legend className="sr-only">How components are drawn</legend>
            {(["icons", "cards"] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>
                {v === "icons" ? "Icons" : "Cards"}
              </button>
            ))}
          </fieldset>
          <details ref={canvasMenuRef} className="canvas-menu">
            <summary title="View options, arrange selection, and export">View</summary>
            <div className="canvas-menu-panel">
              <div className="canvas-menu-group">
                <div className="canvas-menu-label">Display</div>
                <select
                  id="canvas-view-filter"
                  name="viewFilter"
                  className="export-menu"
                  aria-label="Show"
                  value={viewFilter}
                  onChange={(e) => setViewFilter(e.target.value as ViewId)}
                >
                  {VIEWS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.id === "all" ? "Show: everything" : `Show: ${v.label.toLowerCase()}`}
                    </option>
                  ))}
                </select>
                <label
                  className="canvas-menu-check"
                  title="Line components up with their neighbours and a grid while dragging"
                >
                  <input
                    id="canvas-snap-grid"
                    name="snapToGrid"
                    type="checkbox"
                    checked={snapOn}
                    onChange={(e) => setSnapOn(e.target.checked)}
                  />
                  Snap to grid
                </label>
                <label
                  className="canvas-menu-check"
                  title="Draw an AWS Cloud box around every AWS component"
                >
                  <input
                    id="canvas-cloud-box"
                    name="showCloudBox"
                    type="checkbox"
                    checked={showCloud}
                    onChange={(e) => setShowCloud(e.target.checked)}
                  />
                  Cloud box
                </label>
              </div>
              <div className="canvas-menu-group">
                <div className="canvas-menu-label">Arrange &amp; export</div>
                <select
                  className="export-menu"
                  aria-label="Arrange the selection"
                  value=""
                  disabled={selectedIds.length < 2 || !!proposal}
                  title="Select two or more components (shift-drag a box) to line them up"
                  onChange={(e) => {
                    if (e.target.value) {
                      void arrange(e.target.value);
                      if (canvasMenuRef.current) canvasMenuRef.current.open = false;
                    }
                  }}
                >
                  <option value="">Arrange…</option>
                  <option value="align:left">Align left</option>
                  <option value="align:centerX">Align centre</option>
                  <option value="align:right">Align right</option>
                  <option value="align:top">Align top</option>
                  <option value="align:middleY">Align middle</option>
                  <option value="align:bottom">Align bottom</option>
                  <option value="distribute:horizontal">Distribute horizontally</option>
                  <option value="distribute:vertical">Distribute vertically</option>
                </select>
                <select
                  className="export-menu"
                  aria-label="Export the diagram"
                  value=""
                  onChange={(e) => {
                    const v = e.target.value as "svg" | "png" | "drawio" | "";
                    if (v) {
                      void exportAs(v);
                      if (canvasMenuRef.current) canvasMenuRef.current.open = false;
                    }
                  }}
                >
                  <option value="">Export…</option>
                  <option value="svg">SVG image</option>
                  <option value="png">PNG image</option>
                  <option value="drawio">draw.io file (one way)</option>
                </select>
              </div>
            </div>
          </details>
        </div>
        <ShapeContext.Provider value={shapeActions}>
          <DiagramView.Provider value={view}>
            <DropMarks.Provider value={marks}>
              <ReactFlow
                onPointerMove={(e) => {
                  const setCursor = backend.liveSync?.setCursor;
                  if (!setCursor) return;
                  const now = performance.now();
                  if (now - lastCursorSent.current < 40) return;
                  lastCursorSent.current = now;
                  setCursor(
                    initial.meta.id,
                    flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
                  );
                }}
                onPointerLeave={() => backend.liveSync?.setCursor?.(initial.meta.id, null)}
                onMoveEnd={(_, viewport) =>
                  backend.liveSync?.setViewport?.(initial.meta.id, viewport)
                }
                nodes={[
                  ...areaNodes,
                  ...rfNodes.map((n) =>
                    n.type === "low" && !visible.has(n.id) ? { ...n, hidden: true } : n,
                  ),
                ]}
                onNodeDragStart={(_, node) => onNodeDragStart(node)}
                onNodeDrag={(_, node) => onNodeDrag(node)}
                onNodeDragStop={(_, node) => onNodeDragStop(node)}
                edges={rfEdges.map((e) =>
                  visible.has(e.source) && visible.has(e.target) ? e : { ...e, hidden: true },
                )}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onConnectStart={(_, { nodeId, handleType }) => {
                  setToast((t) => (t?.action ? undefined : t));
                  if (nodeId && handleType) setDrag({ id: nodeId, side: handleType });
                }}
                onConnectEnd={(ev, state) => {
                  setDrag(undefined);
                  if (state.toNode || !state.fromNode || !state.fromHandle || proposal) return;
                  const at = "changedTouches" in ev ? ev.changedTouches[0] : ev;
                  if (!at) return;
                  const fromId = state.fromNode.id;
                  const side = state.fromHandle.type;
                  const from = graph.nodes.find((n) => n.id === fromId);
                  if (!from?.managed)
                    return say("Custom code is locked. Edit it in the code panel.");
                  if (!connectChoices(graph, fromId, side, palette.allowedKinds).length)
                    return say(`Nothing in the palette can be connected to ${from.name} this way.`);
                  setPicker({ x: at.clientX, y: at.clientY, fromId, side });
                }}
                onSelectionChange={onSelectionChange}
                nodesDraggable={!proposal}
                nodesConnectable={!proposal}
                elementsSelectable={!proposal}
                fitView
              >
                <Background gap={20} />
                <ViewportPortal>
                  {guides.map((l) => (
                    <div
                      key={`${l.axis}-${l.at}`}
                      className="guide"
                      style={
                        l.axis === "x"
                          ? {
                              left: l.at,
                              top: l.from,
                              width: 0,
                              height: l.to - l.from,
                              borderLeft: "1px dashed var(--accent)",
                            }
                          : {
                              top: l.at,
                              left: l.from,
                              height: 0,
                              width: l.to - l.from,
                              borderTop: "1px dashed var(--accent)",
                            }
                      }
                    />
                  ))}
                  {backend.slots?.renderCanvasOverlay?.({ stackId: initial.meta.id, graph })}
                </ViewportPortal>
                <Panel position="top-left" className="canvas-corner">
                  {diagramOf(graph).title && (
                    <div className="diagram-title">{diagramOf(graph).title}</div>
                  )}
                  <LegendPanel
                    graph={graph}
                    open={showLegend}
                    onToggle={() => setShowLegend(!showLegend)}
                  />
                </Panel>
                <Controls showInteractive={false} />
              </ReactFlow>
            </DropMarks.Provider>
          </DiagramView.Provider>
        </ShapeContext.Provider>
        {picker && (
          <DropPicker
            x={picker.x}
            y={picker.y}
            from={graph.nodes.find((n) => n.id === picker.fromId)?.name ?? ""}
            choices={connectChoices(graph, picker.fromId, picker.side, palette.allowedKinds)}
            onPick={(choice) => void addAndConnect(picker, choice)}
            onClose={() => setPicker(undefined)}
          />
        )}
        <ImportPanel
          {...(pendingImage ? { pending: pendingImage } : {})}
          busy={reading}
          readModel={readModel}
          designModel={designModel}
          models={modelInfos}
          onReadModel={(id) => saveSettings({ ...settings, readModel: id })}
          onDesignModel={(id) => saveSettings({ ...settings, designModel: id })}
          {...(importError ? { error: importError } : {})}
          endpoint={settings.baseUrl}
          onSend={() => void sendImage()}
          onCancel={() => {
            setPendingImage(undefined);
            setImportError(undefined);
          }}
        />
        {proposal && tab !== "assistant" && (
          <div className="banner">
            Proposed change, not applied yet
            <button
              type="button"
              className="primary"
              disabled={accepting}
              onClick={() => void acceptProposal()}
            >
              Accept
            </button>
            <button type="button" disabled={accepting} onClick={() => setProposal(undefined)}>
              Discard
            </button>
          </div>
        )}
        {toast && (
          <div className="toast" role="status">
            <span>{toast.text}</span>
            {toast.action && (
              <>
                <button type="button" className="toast-action" onClick={toast.action.run}>
                  {toast.action.label}
                </button>
                <button type="button" className="toast-quiet" onClick={() => setToast(undefined)}>
                  Dismiss
                </button>
              </>
            )}
          </div>
        )}
      </main>

      <section
        className={`side${tab === "assistant" ? " side-chat" : ""}${codeCollapsed ? " code-collapsed" : ""}`}
      >
        <div className="top">
          <div className="tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "properties"}
              onClick={() => setTab("properties")}
            >
              Properties
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "cost"}
              onClick={() => setTab("cost")}
            >
              Cost
              {graph.nodes.length > 0
                ? ` · ${formatUsd(liveEstimate.totalMonthlyUsd.expected)}`
                : ""}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "files"}
              onClick={() => setTab("files")}
            >
              Files · {Object.keys(allProjectFiles).length}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "logs"}
              onClick={() => setTab("logs")}
            >
              Logs
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "assistant"}
              onClick={() => setTab("assistant")}
            >
              Assistant
            </button>
            {backend.slots?.renderRightPanelExtras && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === "team"}
                onClick={() => setTab("team")}
              >
                Team
              </button>
            )}
          </div>
          <div style={{ display: tab === "assistant" ? "contents" : "none" }}>
            <ErrorBoundary label="Assistant" compact>
              <Chat
                stackId={initial.meta.id}
                conversation={conversation}
                graph={graph}
                proposal={proposal}
                onPropose={setProposal}
                onAccept={() => void acceptProposal()}
                accepting={accepting}
                discussion={discussion}
                goBack={goBack}
                onUndo={onUndo}
                rates={rates}
                projectFiles={allProjectFiles}
                onAcceptFiles={async (changed) => {
                  const nextFiles = { ...latest.current.userFiles, ...changed };
                  latest.current.userFiles = nextFiles;
                  setUserFiles(nextFiles);
                  await flush();
                  const count = Object.keys(changed).length;
                  say(
                    `Applied ${count} file change${count === 1 ? "" : "s"}. Open Test in cloud → Push latest to commit to your repo.`,
                  );
                }}
                prefill={chatPrefill?.text}
                prefillAutoSend={chatPrefill?.autoSend}
                onPrefillConsumed={() => setChatPrefill(undefined)}
              />
            </ErrorBoundary>
          </div>
          {tab === "team" && backend.slots?.renderRightPanelExtras ? (
            <div className="inspector">
              {backend.slots.renderRightPanelExtras({
                stackId: initial.meta.id,
                graph,
                ...(selNode ? { selectedNodeId: selNode.id } : {}),
                ...(selEdge ? { selectedEdgeId: selEdge.id } : {}),
              })}
            </div>
          ) : tab === "assistant" ? null : tab === "logs" ? (
            <ErrorBoundary label="Stack Logs" compact>
              <Suspense
                fallback={
                  <div className="inspector">
                    <div className="sub">Loading logs…</div>
                  </div>
                }
              >
                <LogsPanel
                  stackId={stackId}
                  graph={graph}
                  selectedComponent={
                    selNode &&
                    (selNode.kind === "aws.Function" ||
                      selNode.kind === "cloudflare.Worker" ||
                      selNode.kind === "aws.Auth")
                      ? selNode.name
                      : undefined
                  }
                  onAskAssistant={(prompt) => {
                    setChatPrefill({ text: prompt, autoSend: true });
                    setTab("assistant");
                  }}
                />
              </Suspense>
            </ErrorBoundary>
          ) : tab === "files" ? (
            <ErrorBoundary label="Project Files" compact>
              <Suspense
                fallback={
                  <div className="inspector">
                    <div className="sub">Loading project files…</div>
                  </div>
                }
              >
                <FileExplorer
                  files={allProjectFiles}
                  userFiles={userFiles}
                  onSaveFile={async (path, content) => {
                    const nextFiles = { ...latest.current.userFiles, [path]: content };
                    latest.current.userFiles = nextFiles;
                    setUserFiles(nextFiles);
                    await flush();
                    say(`Saved ${path}.`);
                  }}
                  onRevertFile={async (path) => {
                    const nextFiles = { ...latest.current.userFiles };
                    delete nextFiles[path];
                    latest.current.userFiles = nextFiles;
                    setUserFiles(nextFiles);
                    await flush();
                    say(`Reverted ${path} to generated output.`);
                  }}
                />
              </Suspense>
            </ErrorBoundary>
          ) : tab === "cost" ? (
            <div className="inspector">
              <FinOpsPanel
                graph={graph}
                proposedGraph={proposal?.graph}
                rates={rates}
                refreshingRates={refreshingRates}
                onRefreshRates={refreshRates}
                onUpdateFinOps={(finops) =>
                  applyCanvas({ ...live.current.graph, finops }, { layoutOnly: true })
                }
                onProposeGraph={(next, summary, request) => {
                  const delta = costDelta(live.current.graph, next, { rates });
                  setProposal({
                    graph: next,
                    summary,
                    skipped: [],
                    incomplete: [],
                    request,
                    base: live.current.graph,
                    costDelta: delta,
                  });
                }}
                onAskAssistant={(prompt) => {
                  setChatPrefill({ text: prompt });
                  setTab("assistant");
                }}
                onSelectNode={(nodeId) => {
                  setSelected({ type: "node", id: nodeId });
                  setTab("properties");
                }}
              />
            </div>
          ) : (
            <div className="inspector">
              {selNode ? (
                <NodeInspector
                  key={selNode.id}
                  node={selNode}
                  graph={graph}
                  update={(fn) => updateNode(selNode.id, fn)}
                  connectTo={(targetId) =>
                    onConnect({
                      source: selNode.id,
                      target: targetId,
                      sourceHandle: null,
                      targetHandle: null,
                    })
                  }
                  connectFrom={(sourceId) =>
                    onConnect({
                      source: sourceId,
                      target: selNode.id,
                      sourceHandle: null,
                      targetHandle: null,
                    })
                  }
                  onRemove={() => void flow.deleteElements({ nodes: [{ id: selNode.id }] })}
                  openWorkbench={
                    sitePath && selTemplate && siteManaged
                      ? () => setWorkbench(selNode.id)
                      : undefined
                  }
                  handWritten={Boolean(sitePath && selTemplate && !siteManaged)}
                />
              ) : selShape ? (
                <ShapeInspector
                  key={selShape.id}
                  shape={selShape}
                  onEdit={(patch) => editShape(selShape.id, patch)}
                  onDelete={() => deleteShape(selShape.id)}
                />
              ) : selEdge ? (
                <EdgeInspector
                  key={selEdge.id}
                  edge={selEdge}
                  graph={graph}
                  apply={applyCanvas}
                  select={(id) => setSelected({ type: "edge", id })}
                />
              ) : (
                <>
                  <h3>Nothing selected</h3>
                  <div className="sub">
                    Drag a component from the left onto the canvas. Drag between two components to
                    connect them. Or edit the stack as code (Show code, bottom right): the canvas
                    follows.
                  </div>
                  <TitleField
                    key={diagramOf(graph).title ?? ""}
                    title={diagramOf(graph).title ?? ""}
                    onCommit={(t) =>
                      applyCanvas(setTitle(live.current.graph, t), { layoutOnly: true })
                    }
                  />
                  <SecurityPanel graph={graph} files={userFiles} apply={applyCanvas} />
                </>
              )}
            </div>
          )}
        </div>
        <div className="codepane">
          <div className="bar">
            <span>infra/app.ts</span>
            <span className="codepane-meta">
              <span className="codepane-hint">
                {codeCollapsed ? "the stack as code · two-way sync" : "editable · two-way sync"}
              </span>
              <button
                type="button"
                className="codepane-toggle"
                aria-expanded={!codeCollapsed}
                onClick={toggleCode}
              >
                {codeCollapsed ? "Show code" : "Hide"}
              </button>
            </span>
          </div>
          {!codeCollapsed && (
            <Suspense
              fallback={
                <textarea
                  spellCheck={false}
                  value={code}
                  onChange={(e) => applyCode(e.target.value)}
                />
              }
            >
              <CodeEditor value={code} path="infra/app.ts" onChange={applyCode} />
            </Suspense>
          )}
        </div>
      </section>

      {cloudOpen && (
        <ErrorBoundary label="Test in cloud" onReset={() => setCloudOpen(false)}>
          <Suspense fallback={<PanelSkeleton label="Loading Test in cloud…" />}>
            <CloudPreview
              stackId={stackId}
              stackName={initial.meta.name}
              region={graph.app.region}
              providers={providersOf(graph)}
              graph={graph}
              ensureSaved={flush}
              onAskAssistant={(prompt) => {
                setCloudOpen(false);
                setChatPrefill({ text: prompt, autoSend: true });
                setTab("assistant");
              }}
              onClose={() => setCloudOpen(false)}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {devOpen && (
        <ErrorBoundary label="Dev stage" onReset={() => setDevOpen(false)}>
          <Suspense fallback={<PanelSkeleton label="Loading Dev stage…" />}>
            <DevStage
              stackId={stackId}
              stackName={initial.meta.name}
              region={graph.app.region}
              ensureSaved={flush}
              onOpenCloudPreview={() => {
                setDevOpen(false);
                setCloudOpen(true);
              }}
              onClose={() => setDevOpen(false)}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {site && siteTemplate && siteRoot && (
        <ErrorBoundary label="Frontend Workbench" onReset={() => setWorkbench(undefined)}>
          <Suspense fallback={<PanelSkeleton label="Loading Frontend Workbench…" />}>
            <Workbench
              key={site.id}
              stackId={stackId}
              node={site}
              graph={graph}
              template={siteTemplate as Template}
              files={siteFiles}
              conversation={conversation}
              siteName={siteName}
              getCollabFileText={
                backend.liveSync?.getFileText
                  ? (path) => backend.liveSync?.getFileText?.(initial.meta.id, siteRoot + path)
                  : undefined
              }
              onWrite={(changed) =>
                setUserFiles((f) => ({
                  ...f,
                  ...Object.fromEntries(
                    Object.entries(changed).map(([path, contents]) => [siteRoot + path, contents]),
                  ),
                }))
              }
              onAccept={async (changed, base, label, messageId) => {
                // Files edited since the proposal was made would be overwritten.
                const moved = Object.keys(changed).filter(
                  (path) => (siteFilesNow.current[path] ?? "") !== (base[path] ?? ""),
                );
                if (moved.length) {
                  say(`${moved[0]} changed since this was proposed. Discard it and ask again.`);
                  return false;
                }
                if (!(await siteCheckpoint(label, messageId))) return false;
                setUserFiles((f) => ({
                  ...f,
                  ...Object.fromEntries(
                    Object.entries(changed).map(([path, contents]) => [siteRoot + path, contents]),
                  ),
                }));
                return true;
              }}
              goBack={goBackSite}
              onClose={() => setWorkbench(undefined)}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}

/** Marks a palette item that has a workbench: a starter site to edit with the assistant. */
function SiteTag({ kind }: { kind: string }) {
  if (!templateFor(kind)) return null;
  return (
    <span
      className="item-tag"
      title="Has a workbench: a starter site you can edit with the assistant"
    >
      site
    </span>
  );
}

function NodeInspector({
  node,
  graph,
  update,
  connectTo,
  connectFrom,
  openWorkbench,
  handWritten,
  onRemove,
}: {
  node: GNode;
  graph: Graph;
  update: (fn: (n: GNode) => GNode) => void;
  /** Makes the connection a drag from this component to `targetId` would make. */
  connectTo: (targetId: string) => Outcome;
  /** Makes the connection a drag from `sourceId` to this component would make. */
  connectFrom: (sourceId: string) => Outcome;
  /** Set when this component is a frontend we have a starter for. */
  openWorkbench?: () => void;
  /** A frontend with a starter whose folder was written by hand: no workbench, and the person is told why. */
  handWritten?: boolean;
  /** Removes the component the way the Delete key does, with the same checks. */
  onRemove?: () => void;
}) {
  const [name, setName] = useState(node.name);
  const entry = entries.get(node.kind);
  if (!node.managed) {
    return (
      <>
        <h3>{node.name}</h3>
        <div className="sub">Custom code. The designer shows it but never rewrites it.</div>
        <pre>{node.source}</pre>
      </>
    );
  }
  const props = (entry?.props ?? []).filter(
    (p) => !p.deprecated && !["code-only", "link"].includes(p.control),
  );
  const simple = props.filter((p) => p.control !== "complex");
  const complex = props.filter((p) => p.control === "complex");
  const nameOk =
    PASCAL_CASE.test(name) && !graph.nodes.some((n) => n.id !== node.id && n.name === name);
  const set = (key: string, value: unknown) =>
    update((n) => {
      const next = { ...n.props };
      if (value === undefined || value === "") delete next[key];
      else next[key] = value;
      return { ...n, props: next };
    });

  return (
    <>
      <h3>{label(node.kind)}</h3>
      <div className="sub">{entry?.description ? plainText(entry.description) : node.kind}</div>
      {openWorkbench && (
        <button type="button" className="primary open-wb" onClick={openWorkbench}>
          Open workbench
        </button>
      )}
      {handWritten && (
        <div className="sub">
          This folder holds a site that was not made here, so the workbench does not open it. Edit
          it in your own editor; it is deployed as it is.
        </div>
      )}
      {!openWorkbench && noStarterNote(node.kind) && (
        <div className="sub">{noStarterNote(node.kind)}</div>
      )}
      <div
        className="field"
        title="The component's name in SST. Must start with a capital letter and be unique."
      >
        <span>component</span>
        <input
          aria-label="component"
          type="text"
          className={nameOk ? "" : "bad"}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => (nameOk ? update((n) => renamed(graph, n, name)) : setName(node.name))}
        />
      </div>
      <ConnectSection
        view={connectionView(graph, node.id)}
        name={node.name}
        connectTo={connectTo}
        connectFrom={connectFrom}
      />
      <ObservabilitySection node={node} setProp={set} />
      {isPulumiKind(node.kind) && isLinked(graph, node) && (
        <LinkSettings
          ctor={pulumiCtorOf(node.kind) ?? ""}
          name={node.name}
          link={node.link}
          onChange={(link) => update((n) => ({ ...n, link }))}
        />
      )}
      {isPulumiKind(node.kind) && (
        <PulumiArgs
          ctor={pulumiCtorOf(node.kind) ?? ""}
          provider={pulumiProviderOf(node.kind) ?? "aws"}
          value={node.props}
          onCommit={(next) => update((n) => ({ ...n, props: next }))}
        />
      )}
      {simple.map((p) => {
        const v = node.props[p.name];
        const hint = p.default ? `default ${p.default}` : "";
        return (
          <div className="field" key={p.name} title={plainText(p.description)}>
            <span>{p.name}</span>
            {p.control === "switch" ? (
              <select
                aria-label={p.name}
                value={v === undefined ? "" : String(v)}
                onChange={(e) =>
                  set(p.name, e.target.value === "" ? undefined : e.target.value === "true")
                }
              >
                <option value="">{hint || "not set"}</option>
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            ) : p.control === "select" ? (
              <select
                aria-label={p.name}
                value={typeof v === "string" ? v : ""}
                onChange={(e) => set(p.name, e.target.value)}
              >
                <option value="">{hint || "not set"}</option>
                {p.options?.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ) : p.control === "number" ? (
              <input
                aria-label={p.name}
                type="number"
                value={typeof v === "number" ? v : ""}
                placeholder={hint}
                onChange={(e) =>
                  set(p.name, e.target.value === "" ? undefined : Number(e.target.value))
                }
              />
            ) : (
              <input
                aria-label={p.name}
                type="text"
                value={typeof v === "string" ? v : ""}
                placeholder={
                  hint ||
                  (p.control === "duration"
                    ? "e.g. 30 seconds"
                    : p.control === "size"
                      ? "e.g. 512 MB"
                      : "")
                }
                onChange={(e) => set(p.name, e.target.value)}
              />
            )}
          </div>
        );
      })}
      {complex.length > 0 && (
        <details open={complex.some((p) => node.props[p.name] !== undefined)}>
          <summary>Advanced ({complex.length}) · JSON</summary>
          {complex.map((p) => (
            <JsonField
              key={p.name}
              name={p.name}
              title={plainText(p.description)}
              value={node.props[p.name]}
              onCommit={(v) => set(p.name, v)}
            />
          ))}
        </details>
      )}
      {onRemove && (
        <button
          type="button"
          className="danger remove-node"
          title="Remove this component and its connections. The Delete key does the same."
          onClick={onRemove}
        >
          Remove component
        </button>
      )}
    </>
  );
}

/**
 * The Pulumi resources that match what is typed in the palette's search, from every provider SST bundles. Click one
 * to add it, or drag it onto the canvas. A class that is valid but not in the index (a newer provider version) can
 * still be added by typing its name.
 */
function PulumiResults({
  query,
  clouds,
  compatible,
  onAdd,
}: {
  query: string;
  clouds: readonly Cloud[];
  /** Set while the palette shows only what fits the selection. */
  compatible?: (kinds: string[]) => string[];
  onAdd: (kind: string) => void;
}) {
  const q = query.trim();
  const [hits, setHits] = useState<ProviderHit[]>([]);
  useEffect(() => {
    if (q.length < 2) return setHits([]);
    let current = true;
    // Search wider when filtering, since some of the first matches may not fit.
    searchProviders(q, compatible ? 60 : 24)
      .then((found) => current && setHits(found))
      .catch(() => current && setHits([]));
    return () => {
      current = false;
    };
  }, [q, compatible]);
  const shown = useMemo(() => {
    const allowed = hits.filter((h) => isProviderEnabled(h.provider, clouds));
    if (!compatible) return allowed.slice(0, 12);
    const keep = new Set(compatible(allowed.map((h) => `pulumi:${h.ctor}`)));
    return allowed.filter((h) => keep.has(`pulumi:${h.ctor}`)).slice(0, 12);
  }, [hits, clouds, compatible]);
  const typed = q ? checkPulumiClass(q) : undefined;
  const typedProvider = typed?.ok ? pulumiProviderOf(typed.kind) : undefined;
  const unlisted =
    typed?.ok &&
    (!typedProvider || isProviderEnabled(typedProvider, clouds)) &&
    !hits.some((h) => `pulumi:${h.ctor}` === typed.kind) &&
    (!compatible || compatible([typed.kind]).length)
      ? typed.kind
      : undefined;
  const providerList = PROVIDER_ORDER.filter((p) => isProviderEnabled(p, clouds));
  return (
    <section className="palette-group pulumi-results">
      <div className="palette-group-head">
        <h4>
          <span className="dot pulumi" />
          Pulumi
        </h4>
        {shown.length > 0 && <span className="palette-count">{shown.length}</span>}
      </div>
      {q.length < 2 && (
        <div className="sub">
          Search above for any resource of the {providerList.join(", ")} providers, for example
          {clouds.includes("aws") ? ' "dynamodb table"' : ' "cloudflare record"'}.
        </div>
      )}
      {q.length >= 2 && shown.length === 0 && !unlisted && (
        <div className="sub">
          {compatible
            ? "No Pulumi resource matches that fits the selection."
            : "No Pulumi resource matches."}
        </div>
      )}
      {(shown.length > 0 || unlisted) && (
        <div className="palette-items">
          {shown.map((h) => (
            <button
              type="button"
              key={h.ctor}
              className="item"
              draggable
              title={`${h.ctor}\n${plainText(h.description)}\n\nClick to add, or drag onto the canvas.`}
              onDragStart={(ev) =>
                ev.dataTransfer.setData("application/low-kind", `pulumi:${h.ctor}`)
              }
              onClick={() => onAdd(`pulumi:${h.ctor}`)}
            >
              <span className="dot pulumi" />
              <span className="hit">
                <span>{h.ctor.split(".").at(-1)}</span>
                <small>{h.ctor.split(".").slice(0, -1).join(".")}</small>
              </span>
            </button>
          ))}
          {unlisted && (
            <button type="button" className="item" onClick={() => onAdd(unlisted)}>
              <span className="dot pulumi" />
              <span className="hit">
                <span>Add {unlisted.slice("pulumi:".length)}</span>
                <small>not in the index</small>
              </span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * What a function linked to a Pulumi resource can use: which outputs it reads (`Resource.<Name>.<output>`) and, in
 * `include`, what it may do to the resource. Secret-looking outputs are not offered. Without an `include` the link
 * exposes the outputs and grants no permission, and the notice says so.
 */
function LinkSettings({
  ctor,
  name,
  link,
  onChange,
}: {
  ctor: string;
  name: string;
  link: GNode["link"];
  onChange: (link: NonNullable<GNode["link"]>) => void;
}) {
  const [cls, setCls] = useState<ProviderClass | null>();
  useEffect(() => {
    let current = true;
    setCls(undefined);
    loadProviderClass(ctor)
      .then((found) => current && setCls(found ?? null))
      .catch(() => current && setCls(null));
    return () => {
      current = false;
    };
  }, [ctor]);
  const chosen = link?.outputs ?? [...DEFAULT_LINK_OUTPUTS];
  // The offered outputs, and any already chosen in code that would not be offered.
  const offered = [...new Set([...(cls ? linkableOutputs(cls.outputs) : []), ...chosen])].sort();
  const [include, setInclude] = useState(link?.include ?? "");
  const includeNow = link?.include ?? "";
  useEffect(() => setInclude(includeNow), [includeNow]);
  const set = (outputs: string[], text = includeNow) =>
    onChange({ outputs, ...(text.trim() ? { include: text.trim() } : {}) });
  return (
    <div className="link-settings">
      <h4>Linked</h4>
      <div className="sub">
        A function linked here reads these as <code>Resource.{name}.&lt;output&gt;</code>.
      </div>
      {cls === undefined && <div className="sub">Loading its outputs…</div>}
      <fieldset className="outputs">
        <legend className="sr-only">Outputs a linked function can read</legend>
        {offered.map((o) => (
          <label key={o}>
            <input
              type="checkbox"
              checked={chosen.includes(o)}
              disabled={chosen.length === 1 && chosen[0] === o}
              onChange={(e) =>
                set(e.target.checked ? [...chosen, o] : chosen.filter((x) => x !== o))
              }
            />{" "}
            {o}
            {looksSecret(o) && <span className="req"> looks secret</span>}
          </label>
        ))}
      </fieldset>
      <div className="field">
        <span>include</span>
        <textarea
          aria-label="include"
          className={grantsEverything(include) ? "bad" : ""}
          placeholder={`[sst.aws.permission({ actions: ["s3:GetObject"], resources: [arn] })]`}
          value={include}
          spellCheck={false}
          onChange={(e) => setInclude(e.target.value)}
          onBlur={() => include !== includeNow && set(chosen, include)}
        />
      </div>
      {grantsEverything(include) && (
        <div className="secret-note" role="note">
          This grants everything (a wildcard). Name the actions and the resource instead.
        </div>
      )}
      {!includeNow && (
        <div className="secret-note" role="note">
          Properties only: check permissions. A linked function can read the outputs above but is
          given no permission to use this resource until you write them in <code>include</code>.
        </div>
      )}
    </div>
  );
}

/** A text or number field that is committed when the person leaves it, so the form is not rebuilt on every key. */
function BlurInput({
  label,
  type,
  value,
  required,
  title,
  onCommit,
}: {
  label: string;
  type: "text" | "number";
  value: unknown;
  required?: boolean;
  title?: string;
  onCommit: (v: string | number | undefined) => void;
}) {
  const shown = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const [text, setText] = useState(shown);
  // The value can change from outside (the code panel); show it.
  useEffect(() => setText(shown), [shown]);
  return (
    <div className="field" title={title}>
      <span>
        {label}
        {required && <b className="req"> *</b>}
      </span>
      <input
        aria-label={label}
        type={type}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text === shown) return;
          if (text === "") return onCommit(undefined);
          const n = Number(text);
          if (type === "number" && Number.isNaN(n)) return setText(shown);
          onCommit(type === "number" ? n : text);
        }}
      />
    </div>
  );
}

/** One argument of a provider resource, as the kind of field its type calls for. */
function ArgField({
  arg,
  value,
  onCommit,
}: {
  arg: ProviderArg;
  value: unknown;
  onCommit: (v: unknown) => void;
}) {
  const field = <ArgControl arg={arg} value={value} onCommit={onCommit} />;
  if (!warnsAboutSecret(arg)) return field;
  return (
    <>
      {field}
      <div className="secret-note" role="note">
        Looks like a secret. Whatever you type here is saved as plain text in your code and in git.
        Keep secrets out of it: use <code>sst.Secret</code> in the code panel instead.
      </div>
    </>
  );
}

/** One argument of a provider resource, as the kind of field its type calls for. */
function ArgControl({
  arg,
  value,
  onCommit,
}: {
  arg: ProviderArg;
  value: unknown;
  onCommit: (v: unknown) => void;
}) {
  const title = `${plainText(arg.description)}${arg.description ? "\n" : ""}${arg.type}`;
  const required = !arg.optional;
  if (arg.control === "switch" || arg.control === "select") {
    const options = arg.control === "switch" ? ["true", "false"] : (arg.options ?? []);
    return (
      <div className="field" title={title}>
        <span>
          {arg.name}
          {required && <b className="req"> *</b>}
        </span>
        <select
          aria-label={arg.name}
          value={value === undefined ? "" : String(value)}
          onChange={(e) =>
            onCommit(
              e.target.value === ""
                ? undefined
                : arg.control === "switch"
                  ? e.target.value === "true"
                  : e.target.value,
            )
          }
        >
          <option value="">not set</option>
          {options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      </div>
    );
  }
  if (arg.control === "string" || arg.control === "number")
    return (
      <BlurInput
        label={arg.name}
        type={arg.control === "number" ? "number" : "text"}
        value={value}
        required={required}
        title={title}
        onCommit={onCommit}
      />
    );
  // Lists, maps and structures are written as JSON.
  return <JsonField name={arg.name} title={title} value={value} onCommit={onCommit} />;
}

/**
 * A Pulumi resource's arguments: the required ones first as typed fields from the provider's own types, the rest
 * behind "optional", and all of them as one JSON object for anything the fields do not cover. Plain values only:
 * that is what the code can hold.
 */
function PulumiArgs({
  ctor,
  provider,
  value,
  onCommit,
}: {
  ctor: string;
  provider: RegistryProvider;
  value: Record<string, unknown>;
  onCommit: (v: Record<string, unknown>) => void;
}) {
  const spec = PROVIDER_REGISTRY[provider];
  // undefined while it loads, null when the index does not know this class.
  const [cls, setCls] = useState<ProviderClass | null>();
  useEffect(() => {
    let current = true;
    setCls(undefined);
    loadProviderClass(ctor)
      .then((found) => current && setCls(found ?? null))
      .catch(() => current && setCls(null));
    return () => {
      current = false;
    };
  }, [ctor]);
  const pretty = JSON.stringify(value, null, 2);
  const [text, setText] = useState(pretty);
  const [why, setWhy] = useState<string>();
  // The arguments can change from outside (a field above, the code panel); keep the JSON box in step.
  useEffect(() => setText(pretty), [pretty]);
  const set = (key: string, v: unknown) => {
    const next = { ...value };
    if (v === undefined || v === "") delete next[key];
    else next[key] = v;
    onCommit(next);
  };
  // A deprecated argument is only shown when the code already sets it.
  const usable = (cls?.args ?? []).filter((a) => !a.deprecated || a.name in value);
  const required = usable.filter((a) => !a.optional);
  const optional = usable.filter((a) => a.optional);
  const missing = required.filter((a) => !(a.name in value));
  const field = (a: ProviderArg) => (
    <ArgField key={a.name} arg={a} value={value[a.name]} onCommit={(v) => set(a.name, v)} />
  );
  return (
    <div className="pulumi-args">
      <div className="sub">
        A Pulumi resource from the {spec.label} provider
        {spec.auth === "none"
          ? ", which needs no credentials"
          : `, deployed with your ${spec.label} credentials`}
        . To use another component's value in it, write it in the code panel: it then becomes locked
        code. What you type is saved as plain text in your code and in git, so keep passwords and
        tokens out of it.
      </div>
      {cls?.description && <div className="sub">{plainText(cls.description)}</div>}
      {cls === undefined && <div className="sub">Loading its arguments…</div>}
      {cls === null && (
        <div className="sub">This resource is not in the index, so edit its arguments as JSON.</div>
      )}
      {missing.length > 0 && (
        <div className="secret-note required-note" role="note">
          Still needed: {missing.map((a) => a.name).join(", ")}. The code does not compile until{" "}
          {missing.length > 1 ? "they are" : "it is"} set.
        </div>
      )}
      {required.map(field)}
      {optional.length > 0 && (
        <details>
          <summary>Optional ({optional.length})</summary>
          {optional.map(field)}
        </details>
      )}
      <details open={cls === null}>
        <summary>All arguments · JSON</summary>
        <div className="field">
          <span>arguments</span>
          <textarea
            aria-label="arguments"
            className={why ? "bad" : ""}
            value={text}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              try {
                const parsed: unknown = JSON.parse(text.trim() === "" ? "{}" : text);
                if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
                  return setWhy('The arguments must be an object, such as { "name": "x" }.');
                setWhy(undefined);
                onCommit(parsed as Record<string, unknown>);
              } catch {
                setWhy("That is not valid JSON.");
              }
            }}
          />
        </div>
        {why && (
          <div className="error" role="alert">
            {why}
          </div>
        )}
      </details>
    </div>
  );
}

function JsonField({
  name,
  title,
  value,
  onCommit,
}: {
  name: string;
  title?: string;
  value: unknown;
  onCommit: (v: unknown) => void;
}) {
  const shown = value === undefined ? "" : JSON.stringify(value);
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  // The value can change from outside (the code panel); show it.
  useEffect(() => setText(shown), [shown]);
  return (
    <div className="field" title={title}>
      <span>{name}</span>
      <input
        aria-label={name}
        type="text"
        className={bad ? "bad" : ""}
        value={text}
        placeholder="not set"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text.trim() === "") return onCommit(undefined);
          try {
            onCommit(JSON.parse(text));
            setBad(false);
          } catch {
            setBad(true);
          }
        }}
      />
    </div>
  );
}

function EdgeInspector({
  edge,
  graph,
  apply,
  select,
}: {
  edge: GEdge;
  graph: Graph;
  apply: (g: Graph) => void;
  select: (id: string) => void;
}) {
  const [route, setRoute] = useState(String(edge.props.route ?? ""));
  const stepId = useId();
  const step = diagramOf(graph).steps[edge.id];
  const nameOf = (id: string) => graph.nodes.find((n) => n.id === id)?.name ?? id;
  const routeOk = routeAllowed(graph.nodes.find((n) => n.id === edge.from)?.kind ?? "", route);
  return (
    <>
      <h3>{edge.kind}</h3>
      <div className="sub">
        {nameOf(edge.from)} → {nameOf(edge.to)}
      </div>
      {edge.kind === "route" && (
        <div className="field">
          <span>route</span>
          <input
            aria-label="route"
            type="text"
            className={routeOk ? "" : "bad"}
            value={route}
            onChange={(e) => setRoute(e.target.value)}
            onBlur={() => {
              if (!routeOk || route === edge.props.route) return setRoute(String(edge.props.route));
              const next = { ...edge, props: { route } };
              next.id = edgeId(next);
              // The edge's id follows its route, so its step number moves with it.
              const d = diagramOf(graph);
              const steps = { ...d.steps };
              if (edge.id in steps) {
                steps[next.id] = steps[edge.id]!;
                delete steps[edge.id];
              }
              apply({
                ...graph,
                edges: graph.edges.map((e) => (e.id === edge.id ? next : e)),
                ...(graph.diagram ? { diagram: { ...d, steps } } : {}),
              });
              select(next.id);
            }}
          />
        </div>
      )}
      <div className="field">
        <label htmlFor={stepId}>step</label>
        <input
          id={stepId}
          type="number"
          min={1}
          step={1}
          placeholder={`next: ${nextStep(graph)}`}
          value={step ?? ""}
          title="Number this connection in a request flow (1, 2, 3...). It shows on the connection and in exports; it is not code."
          onChange={(e) => {
            const raw = e.target.value;
            apply(setStep(graph, edge.id, raw === "" ? undefined : Number(raw)));
          }}
        />
      </div>
      <button
        type="button"
        onClick={() => apply({ ...graph, edges: graph.edges.filter((e) => e.id !== edge.id) })}
      >
        Remove connection
      </button>
    </>
  );
}

/** `#/stack/<id>` opens a stack; no hash shows the list. The hash survives a reload. */
const idFromHash = (): string | undefined =>
  /^#\/stack\/([a-zA-Z0-9_-]+)$/.exec(location.hash)?.[1];
const openStack = (id?: string) => {
  location.hash = id ? `#/stack/${id}` : "";
};

const THEME_KEY = "ezzo-low.theme";
function readInitialTheme(): "light" | "dark" {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore
  }
  return typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function ThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark">(readInitialTheme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);
  return (
    <button
      type="button"
      onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
      title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
      aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
    >
      {theme === "dark" ? "☀ Light" : "☾ Dark"}
    </button>
  );
}

export function App() {
  const { api: workspaceApi } = useWorkspaceBackend();
  const [id, setId] = useState(idFromHash);
  const [stack, setStack] = useState<StackContents>();
  const [down, setDown] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const onChange = () => setId(idFromHash());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs the load after "Try again"
  useEffect(() => {
    setStack(undefined);
    setError(undefined);
    if (!id) return;
    let cancelled = false;
    workspaceApi
      .readStack(id)
      .then((loaded) => !cancelled && setStack(loaded))
      .catch((err: Error) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 0) setDown(true);
        else setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [id, attempt, workspaceApi]);

  if (down) {
    return (
      <ServerDown
        onRetry={() => {
          setDown(false);
          setAttempt((n) => n + 1);
        }}
      />
    );
  }
  if (!id) return <StackList onOpen={openStack} onServerDown={() => setDown(true)} />;
  if (error) {
    return (
      <div className="center">
        <div className="card">
          <h2>Could not open this stack</h2>
          <div className="error">{error}</div>
          <button type="button" onClick={() => openStack()}>
            ← Stacks
          </button>
        </div>
      </div>
    );
  }
  if (!stack) return <DesignerSkeleton />;
  return (
    <ErrorBoundary label="Designer" onReset={() => setAttempt((n) => n + 1)}>
      <ReactFlowProvider>
        <Designer key={stack.meta.id} stack={stack} onBack={() => openStack()} />
      </ReactFlowProvider>
    </ErrorBoundary>
  );
}
