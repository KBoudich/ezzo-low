import { defaultRateBundle, estimateStack } from "@ezzo-low/finops";
import type { Graph } from "@ezzo-low/graph";
import {
  ARCHITECTURE_TEMPLATES,
  type ArchitectureTemplate,
  TEMPLATE_CATEGORY_LABELS,
  type TemplateCategory,
  templateToMarkdown,
} from "@ezzo-low/graph/templates";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type StackMeta, type Starter } from "./api";
import { diagramToSvg } from "./export/svg";
import { formatUsd } from "./FinOpsPanel";
import { deriveAreas } from "./groups";
import { StackListSkeleton } from "./Skeleton";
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
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) : id;
}

function monogram(name: string): string {
  const words = name
    .trim()
    .split(/[\s\-_/]+/)
    .filter(Boolean);
  if (words.length >= 2) return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
  return (name.trim().slice(0, 2) || "ST").toUpperCase();
}

function currentTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "dark" || explicit === "light") return explicit;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function toggleGlobalTheme(): "dark" | "light" {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("ezzo-low.theme", next);
  } catch {}
  return next;
}

/** Renders the real Ezzo Low architecture SVG (actual icons, labels, routes & cloud boxes) seamlessly for card viewports. */
export function renderStackSnapshot(
  graph: Graph,
  theme: "dark" | "light",
  compact = true,
): string | null {
  if (graph.nodes.length === 0) return null;
  const targetGraph: Graph = compact
    ? {
        ...graph,
        diagram: graph.diagram
          ? {
              ...graph.diagram,
              title: undefined,
              shapes: (graph.diagram.shapes ?? []).filter((s) => s.type !== "note"),
            }
          : undefined,
      }
    : graph;
  const fallback = { w: 128, h: 104 };
  const boxes = new Map(
    targetGraph.nodes.map((n) => [
      n.id,
      { x: n.position.x, y: n.position.y, w: fallback.w, h: fallback.h },
    ]),
  );
  const groups = deriveAreas(targetGraph, boxes, { cloud: !compact }).map((a) => ({
    id: a.id,
    label: a.label,
    tone: a.tone,
    rect: a.rect,
  }));
  const rawSvg = diagramToSvg(targetGraph, {
    sizes: new Map(),
    fallback,
    view: "icons",
    theme,
    groups,
  });
  // Make the SVG canvas transparent so the diagram sits seamlessly on the card viewport with zero letterbox seam.
  const svg = rawSvg.replace(/(<svg[^>]*>\n)<rect [^>]+fill="[^"]+"\/>\n/, "$1");
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function readCachedStackThumb(stackId: string): string | null {
  try {
    return localStorage.getItem(`ezzo-low.thumb.${stackId}`);
  } catch {
    return null;
  }
}

const QUICKSTART_SAMPLES = ARCHITECTURE_TEMPLATES.filter((t) => t.category === "starter");
const REFERENCE_TEMPLATES = ARCHITECTURE_TEMPLATES.filter((t) => t.category !== "starter");
const REFERENCE_CATEGORIES: readonly TemplateCategory[] = ["media", "social", "commerce", "core"];

type NavSection = "overview" | "stacks" | "blueprints";
type CloudFilter = "all" | "hybrid" | "aws";
type DomainFilter = "all" | TemplateCategory;

const DOMAIN_ITEMS: ReadonlyArray<{ id: DomainFilter; label: string }> = [
  { id: "all", label: "All domains" },
  { id: "media", label: "Media & streaming" },
  { id: "social", label: "Social & real-time" },
  { id: "commerce", label: "Commerce & SaaS" },
  { id: "core", label: "Core & edge" },
];

function variantLabel(variant: ArchitectureTemplate["variant"]): string {
  if (variant === "hybrid") return "Hybrid CF + AWS";
  if (variant === "cloudflare") return "Cloudflare";
  if (variant === "aws") return "AWS";
  return "Blank";
}

/**
 * Studio-grade Workspace Home: persistent navigation rail, unified ⌘K command bar,
 * real SVG diagram cards (Grid/List), and a non-blocking right-hand Blueprint Inspector.
 */
export function StackList({
  onOpen,
  onServerDown,
}: {
  onOpen: (id: string) => void;
  onServerDown: () => void;
}) {
  const { api, mode } = useWorkspaceBackend();
  const [stacks, setStacks] = useState<StackMeta[]>();
  const [section, setSection] = useState<NavSection>("overview");
  const [cloudFilter, setCloudFilter] = useState<CloudFilter>("all");
  const [domainFilter, setDomainFilter] = useState<DomainFilter>("all");
  const [search, setSearch] = useState("");
  const [stackSort, setStackSort] = useState<"updated" | "name">("updated");
  const [stackLayout, setStackLayout] = useState<"grid" | "list">("grid");
  const [theme, setTheme] = useState<"dark" | "light">(currentTheme);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [creatingId, setCreatingId] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [deployedStack, setDeployedStack] = useState<string>();

  // New stack modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newStarter, setNewStarter] = useState<Starter>("orders");

  // Right-side Blueprint Inspector (opens on click/Inspect; updates on hover when already open)
  const [inspected, setInspected] = useState<ArchitectureTemplate | null>(null);
  const [inspectName, setInspectName] = useState("");
  const [inspectTab, setInspectTab] = useState<"overview" | "guide" | "components">("overview");
  const [copiedDoc, setCopiedDoc] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const obs = new MutationObserver(() => setTheme(currentTheme()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  // Global Cmd/Ctrl+K search shortcut & Esc to close overlays
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === "Escape") {
        if (createOpen) setCreateOpen(false);
        else if (inspected) setInspected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createOpen, inspected]);

  // Pre-compute Idle / Startup / Growth cost tiers once from bundled regional rates.
  const templateMetrics = useMemo(() => {
    const rates = defaultRateBundle("eu-west-1");
    const out = new Map<
      Starter,
      { idle: number; startup: number; growth: number; hasAuth: boolean; hasWeb: boolean }
    >();
    for (const tpl of ARCHITECTURE_TEMPLATES) {
      if (tpl.graph.nodes.length === 0) {
        out.set(tpl.id, { idle: 0, startup: 0, growth: 0, hasAuth: false, hasWeb: false });
      } else {
        const idle = estimateStack(tpl.graph, { rates, preset: "idle" }).totalMonthlyUsd.expected;
        const startup = estimateStack(tpl.graph, { rates, preset: "startup" }).totalMonthlyUsd
          .expected;
        const growth = estimateStack(tpl.graph, { rates, preset: "growth" }).totalMonthlyUsd
          .expected;
        const hasAuth = tpl.graph.nodes.some((n) => n.kind === "aws.Auth");
        const hasWeb = tpl.graph.nodes.some((n) => n.kind.endsWith(".StaticSite"));
        out.set(tpl.id, { idle, startup, growth, hasAuth, hasWeb });
      }
    }
    return out;
  }, []);

  // Pre-render authentic SVG snapshots of every template matching the active theme.
  const templateSnapshots = useMemo(() => {
    const map = new Map<Starter, string | null>();
    for (const tpl of ARCHITECTURE_TEMPLATES) {
      map.set(tpl.id, renderStackSnapshot(tpl.graph, theme));
    }
    return map;
  }, [theme]);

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
    const clean = stackName.trim().slice(0, 60);
    if (!clean || busy) return;
    setBusy(true);
    setCreatingId(stackStarter);
    setError(undefined);
    try {
      onOpen((await api.createStack(clean, stackStarter)).id);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
      setCreatingId(undefined);
    }
  };

  // Live hydrated metadata (real SVG diagram, node count, clouds, cost) for user stacks
  const [stackDetails, setStackDetails] = useState<
    Record<
      string,
      {
        thumb: string | null;
        nodeCount: number;
        clouds: string[];
        startupCost: number;
      }
    >
  >({});

  // Hydrate real SVG diagrams + cloud/node metadata for visible stacks automatically (zero empty [TS] placeholders)
  useEffect(() => {
    if (!stacks || stacks.length === 0) return;
    let cancelled = false;
    const rates = defaultRateBundle("eu-west-1");
    const toFetch = stacks.slice(0, 12);
    void Promise.all(
      toFetch.map(async (s) => {
        try {
          const full = await api.readStack(s.id);
          if (cancelled) return;
          const g = full.graph;
          const thumb = renderStackSnapshot(g, theme, true);
          if (thumb && thumb.length < 180_000) {
            try {
              localStorage.setItem(`ezzo-low.thumb.${s.id}`, thumb);
            } catch {}
          }
          const clouds = [
            ...new Set(
              g.nodes
                .map((n) =>
                  n.kind.startsWith("cloudflare.")
                    ? "cloudflare"
                    : n.kind.startsWith("aws.")
                      ? "aws"
                      : null,
                )
                .filter((c): c is "aws" | "cloudflare" => c !== null),
            ),
          ];
          const startupCost =
            g.nodes.length > 0
              ? estimateStack(g, { rates, preset: "startup" }).totalMonthlyUsd.expected
              : 0;
          setStackDetails((prev) => ({
            ...prev,
            [s.id]: { thumb, nodeCount: g.nodes.length, clouds, startupCost },
          }));
        } catch {
          // keep cached thumbnail fallback if read fails transiently
        }
      }),
    );
    return () => {
      cancelled = true;
    };
  }, [stacks, api, theme]);

  const visibleStacks = useMemo(() => {
    if (!stacks) return [];
    const q = search.trim().toLowerCase();
    const list = q
      ? stacks.filter((s) => `${s.name} ${s.id}`.toLowerCase().includes(q))
      : [...stacks];
    if (stackSort === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      list.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    }
    return list;
  }, [stacks, search, stackSort]);

  const filteredBlueprints = useMemo(() => {
    const q = search.trim().toLowerCase();
    return REFERENCE_TEMPLATES.filter((t) => {
      if (cloudFilter === "aws" && t.variant !== "aws") return false;
      if (cloudFilter === "hybrid" && t.variant !== "hybrid") return false;
      if (domainFilter !== "all" && t.category !== domainFilter) return false;
      if (!q) return true;
      const hay =
        `${t.name} ${t.summary} ${t.doc.tagline} ${t.doc.overview} ${t.doc.bestFor.join(" ")} ${t.highlights.join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [cloudFilter, domainFilter, search]);

  const deleteOptimistic = useCallback(
    async (stackId: string, force = false) => {
      const prev = stacks;
      setConfirmDelete(undefined);
      setDeployedStack(undefined);
      setStacks((cur) => cur?.filter((s) => s.id !== stackId));
      try {
        await api.deleteStack(stackId, force);
      } catch (err) {
        setStacks(prev);
        const status =
          err instanceof ApiError
            ? err.status
            : typeof (err as { status?: unknown })?.status === "number"
              ? (err as { status: number }).status
              : undefined;
        if (!force && status === 409) {
          setDeployedStack(stackId);
        } else {
          fail(err);
        }
      }
    },
    [api, fail, stacks],
  );

  const openInspector = (tpl: ArchitectureTemplate) => {
    setInspected(tpl);
    setInspectName(tpl.name);
    setCopiedDoc(false);
  };

  const inspectedSibling = useMemo(() => {
    if (!inspected?.systemKey) return undefined;
    return ARCHITECTURE_TEMPLATES.find(
      (t) => t.systemKey === inspected.systemKey && t.id !== inspected.id,
    );
  }, [inspected]);

  const copyInspectedDoc = useCallback(async () => {
    if (!inspected) return;
    try {
      await navigator.clipboard.writeText(templateToMarkdown(inspected, inspectName || undefined));
      setCopiedDoc(true);
      window.setTimeout(() => setCopiedDoc(false), 1800);
    } catch {
      // clipboard blocked in non-secure contexts
    }
  }, [inspected, inspectName]);

  const showStacks = section === "overview" || section === "stacks";
  const showBlueprints = section === "overview" || section === "blueprints";
  const liveCount = stacks?.filter((s) => s.previewPhase === "deployed").length ?? 0;

  const inspectedMetrics = inspected ? templateMetrics.get(inspected.id) : undefined;
  const inspectedSnap = inspected ? templateSnapshots.get(inspected.id) : null;
  const inspectedCfNodes = inspected
    ? inspected.graph.nodes.filter((n) => n.kind.startsWith("cloudflare."))
    : [];
  const inspectedAwsNodes = inspected
    ? inspected.graph.nodes.filter((n) => !n.kind.startsWith("cloudflare."))
    : [];

  return (
    <div className={inspected ? "ws-frame has-inspector" : "ws-frame"}>
      {/* Persistent Left Navigation Rail */}
      <aside className="ws-rail" aria-label="Workspace navigation">
        <div className="ws-brand">
          <span className="ws-brand-mark" aria-hidden="true">
            EL
          </span>
          <div className="ws-brand-text">
            <b>Ezzo Low</b>
            <span>{mode === "cloud" ? "Cloud Studio" : "Local SST v4"}</span>
          </div>
        </div>

        <nav className="ws-nav-group" aria-label="Views">
          <button
            type="button"
            className={section === "overview" ? "ws-nav-item active" : "ws-nav-item"}
            onClick={() => setSection("overview")}
          >
            <span>Workspace</span>
            {stacks && <span className="ws-nav-count">{stacks.length}</span>}
          </button>
          <button
            type="button"
            className={section === "stacks" ? "ws-nav-item active" : "ws-nav-item"}
            onClick={() => setSection("stacks")}
          >
            <span>Your stacks</span>
            {liveCount > 0 ? (
              <span className="ws-nav-live">{liveCount} live</span>
            ) : stacks ? (
              <span className="ws-nav-count">{stacks.length}</span>
            ) : null}
          </button>
          <button
            type="button"
            className={section === "blueprints" ? "ws-nav-item active" : "ws-nav-item"}
            onClick={() => setSection("blueprints")}
          >
            <span>Blueprints</span>
            <span className="ws-nav-count">{REFERENCE_TEMPLATES.length}</span>
          </button>
        </nav>

        <div className="ws-rail-divider" />

        <div className="ws-nav-group">
          <div className="ws-rail-heading">Cloud target</div>
          {(
            [
              ["all", "All clouds", REFERENCE_TEMPLATES.length],
              [
                "hybrid",
                "Hybrid CF + AWS",
                REFERENCE_TEMPLATES.filter((t) => t.variant === "hybrid").length,
              ],
              ["aws", "AWS only", REFERENCE_TEMPLATES.filter((t) => t.variant === "aws").length],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              className={cloudFilter === id ? "ws-nav-item active" : "ws-nav-item"}
              onClick={() => {
                setCloudFilter(id);
                if (section === "stacks") setSection("blueprints");
              }}
            >
              <span>{label}</span>
              <span className="ws-nav-count">{count}</span>
            </button>
          ))}
        </div>

        <div className="ws-nav-group">
          <div className="ws-rail-heading">Domains</div>
          {DOMAIN_ITEMS.map((d) => (
            <button
              key={d.id}
              type="button"
              className={domainFilter === d.id ? "ws-nav-item active" : "ws-nav-item"}
              onClick={() => {
                setDomainFilter(d.id);
                if (section === "stacks") setSection("blueprints");
              }}
            >
              <span>{d.label}</span>
            </button>
          ))}
        </div>

        <div className="ws-rail-divider" />

        <div className="ws-nav-group">
          <div className="ws-rail-heading">Quick start</div>
          {QUICKSTART_SAMPLES.map((s) => (
            <button
              key={s.id}
              type="button"
              className={
                inspected?.id === s.id
                  ? "ws-nav-item ws-quick-item active"
                  : "ws-nav-item ws-quick-item"
              }
              disabled={busy}
              title={s.doc.tagline}
              onClick={() => openInspector(s)}
            >
              <span className={`ws-dot cloud-${s.variant}`} aria-hidden="true" />
              <span>{creatingId === s.id ? "Creating…" : s.shortLabel}</span>
            </button>
          ))}
        </div>

        <div className="ws-rail-foot">
          <button
            type="button"
            className="ws-theme-btn"
            onClick={() => setTheme(toggleGlobalTheme())}
          >
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </button>
        </div>
      </aside>

      {/* Main Workspace Column (Topbar spans full width above content + inspector) */}
      <div className={inspected ? "ws-main has-inspector" : "ws-main"}>
        {/* Sticky Command Topbar */}
        <header className={mode === "cloud" ? "ws-topbar cloud-mode" : "ws-topbar"}>
          <div className="ws-search-wrap">
            <input
              ref={searchRef}
              id="stack-list-search"
              name="workspaceSearch"
              type="search"
              aria-label="Search stacks and blueprints"
              placeholder="Search stacks, blueprints, or services (Aurora, Durable Objects)…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <kbd className="ws-kbd">⌘K</kbd>
          </div>
          <button
            type="button"
            className="primary ws-new-btn"
            onClick={() => {
              setNewName("");
              setCreateOpen(true);
            }}
          >
            New stack
          </button>
        </header>

        <div className="ws-body-grid">
          <div className="ws-content">
            {error && <div className="error">{error}</div>}

            {/* Your Stacks */}
            {showStacks && (
              <section className="ws-section" aria-label="Your stacks">
                <div className="ws-section-head">
                  <div className="ws-section-title">
                    <h1>Your stacks</h1>
                    {stacks && <span className="ws-count">{stacks.length}</span>}
                  </div>
                  <div className="ws-controls">
                    {stacks && stacks.length > 1 && (
                      <select
                        id="stack-list-sort"
                        name="stackSort"
                        aria-label="Sort stacks"
                        value={stackSort}
                        onChange={(e) => setStackSort(e.target.value as "updated" | "name")}
                      >
                        <option value="updated">Recently updated</option>
                        <option value="name">Name (A–Z)</option>
                      </select>
                    )}
                    <div className="ws-seg">
                      <button
                        type="button"
                        className={stackLayout === "grid" ? "active" : undefined}
                        aria-pressed={stackLayout === "grid"}
                        onClick={() => setStackLayout("grid")}
                      >
                        Grid
                      </button>
                      <button
                        type="button"
                        className={stackLayout === "list" ? "active" : undefined}
                        aria-pressed={stackLayout === "list"}
                        onClick={() => setStackLayout("list")}
                      >
                        List
                      </button>
                    </div>
                  </div>
                </div>

                {!stacks ? (
                  <StackListSkeleton rows={3} />
                ) : stacks.length === 0 ? (
                  <div className="ws-empty">
                    <b>No stacks in this workspace yet</b>
                    <p className="sub">
                      Create a blank SST v4 stack or pick any production blueprint below to start on
                      the visual canvas.
                    </p>
                    <div className="ws-empty-actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={busy}
                        onClick={() => void createWith("Orders API", "orders")}
                      >
                        Start with Orders API
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void createWith("My Stack", "empty")}
                      >
                        Blank canvas
                      </button>
                    </div>
                  </div>
                ) : visibleStacks.length === 0 ? (
                  <div className="ws-empty">
                    <span className="sub">No stacks match &ldquo;{search}&rdquo;.</span>
                  </div>
                ) : stackLayout === "list" ? (
                  <ul className="ws-stack-table">
                    {visibleStacks.map((stack) => (
                      <li key={stack.id} className="ws-stack-row">
                        <button
                          type="button"
                          className="ws-stack-row-open"
                          onClick={() => onOpen(stack.id)}
                        >
                          <span className="ws-mono-badge" aria-hidden="true">
                            {monogram(stack.name)}
                          </span>
                          <span className="ws-row-name">{stack.name}</span>
                          {stack.previewPhase === "deployed" && (
                            <span className="ws-status-pill live">Live</span>
                          )}
                          {(stack.previewPhase === "deploying" ||
                            stack.previewPhase === "starting") && (
                            <span className="ws-status-pill busy">Deploying</span>
                          )}
                          <code className="ws-row-id" title={stack.id}>
                            {shortId(stack.id)}
                          </code>
                          <span className="ws-row-time">{ago(stack.updatedAt)}</span>
                        </button>
                        {deployedStack === stack.id ? (
                          <div className="ws-inline-confirm">
                            <span>Live resources active</span>
                            <button type="button" onClick={() => onOpen(stack.id)}>
                              Open
                            </button>
                            <button
                              type="button"
                              className="danger"
                              onClick={() => void deleteOptimistic(stack.id, true)}
                            >
                              Force delete
                            </button>
                            <button type="button" onClick={() => setDeployedStack(undefined)}>
                              Keep
                            </button>
                          </div>
                        ) : confirmDelete === stack.id ? (
                          <div className="ws-inline-confirm">
                            <button
                              type="button"
                              className="danger"
                              onClick={() => void deleteOptimistic(stack.id, false)}
                            >
                              Confirm delete
                            </button>
                            <button type="button" onClick={() => setConfirmDelete(undefined)}>
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="ws-row-del"
                            aria-label={`Delete ${stack.name}`}
                            onClick={() => setConfirmDelete(stack.id)}
                          >
                            Delete
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="ws-stack-grid">
                    {visibleStacks.map((stack) => {
                      const detail = stackDetails[stack.id];
                      const thumb = detail ? detail.thumb : readCachedStackThumb(stack.id);
                      const cloudTag =
                        detail &&
                        detail.clouds.includes("aws") &&
                        detail.clouds.includes("cloudflare")
                          ? "hybrid"
                          : detail?.clouds.includes("cloudflare")
                            ? "cloudflare"
                            : detail?.clouds.includes("aws")
                              ? "aws"
                              : null;
                      return (
                        <article key={stack.id} className="ws-stack-card">
                          <button
                            type="button"
                            className="ws-stack-card-btn"
                            onClick={() => onOpen(stack.id)}
                          >
                            <div className="ws-card-viewport">
                              {thumb ? (
                                <img src={thumb} alt={`${stack.name} diagram`} loading="lazy" />
                              ) : detail && detail.nodeCount === 0 ? (
                                <span className="ws-viewport-empty">Empty canvas</span>
                              ) : (
                                <span
                                  className="skel"
                                  style={{ width: "82%", height: "72%", borderRadius: 6 }}
                                />
                              )}
                            </div>
                            <div className="ws-card-meta">
                              <div className="ws-card-title-row">
                                <span className="ws-card-title" title={stack.id}>
                                  {stack.name}
                                </span>
                                {stack.previewPhase === "deployed" && (
                                  <span className="ws-status-pill live">Live</span>
                                )}
                                {(stack.previewPhase === "deploying" ||
                                  stack.previewPhase === "starting") && (
                                  <span className="ws-status-pill busy">Deploying</span>
                                )}
                                {detail && detail.nodeCount > 0 && (
                                  <span className="ws-bp-cost" style={{ marginLeft: "auto" }}>
                                    ~{formatUsd(detail.startupCost)}/mo
                                  </span>
                                )}
                              </div>
                              <div className="ws-card-sub">
                                <span className="ws-card-badges">
                                  {cloudTag && (
                                    <span className={`ws-cloud-tag ${cloudTag}`}>
                                      {cloudTag === "hybrid"
                                        ? "Hybrid CF + AWS"
                                        : cloudTag === "cloudflare"
                                          ? "Cloudflare"
                                          : "AWS"}
                                    </span>
                                  )}
                                  {detail && (
                                    <span>
                                      {detail.nodeCount}{" "}
                                      {detail.nodeCount === 1 ? "component" : "components"}
                                    </span>
                                  )}
                                </span>
                                <span>Updated {ago(stack.updatedAt)}</span>
                              </div>
                            </div>
                          </button>

                          {deployedStack === stack.id ? (
                            <div className="ws-card-confirm">
                              <span>
                                {mode === "cloud"
                                  ? "Live preview is deployed. Removing it first avoids orphaned cloud resources."
                                  : "May still be deployed to dev."}
                              </span>
                              <div className="ws-confirm-actions">
                                <button type="button" onClick={() => onOpen(stack.id)}>
                                  Open to remove
                                </button>
                                <button
                                  type="button"
                                  className="danger"
                                  onClick={() => void deleteOptimistic(stack.id, true)}
                                >
                                  Delete anyway
                                </button>
                                <button type="button" onClick={() => setDeployedStack(undefined)}>
                                  Keep
                                </button>
                              </div>
                            </div>
                          ) : confirmDelete === stack.id ? (
                            <div className="ws-card-confirm">
                              <span>
                                {mode === "cloud"
                                  ? "Delete this stack from Ezzo Cloud?"
                                  : "Delete this stack folder on disk?"}
                              </span>
                              <div className="ws-confirm-actions">
                                <button
                                  type="button"
                                  className="danger"
                                  onClick={() => void deleteOptimistic(stack.id, false)}
                                >
                                  Delete
                                </button>
                                <button type="button" onClick={() => setConfirmDelete(undefined)}>
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="ws-card-del"
                              aria-label={`Delete ${stack.name}`}
                              title="Delete stack"
                              onClick={() => setConfirmDelete(stack.id)}
                            >
                              ×
                            </button>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Reference Architecture Blueprints */}
            {showBlueprints && (
              <section className="ws-section" aria-label="Production architecture blueprints">
                <div className="ws-section-head">
                  <div>
                    <div className="ws-section-title">
                      <h2>Architecture blueprints</h2>
                      <span className="ws-count">{filteredBlueprints.length}</span>
                    </div>
                    <p className="ws-section-desc">
                      Click any blueprint to inspect its full diagram, cost tiers, and services, or
                      launch directly into a new stack.
                    </p>
                  </div>
                </div>

                {filteredBlueprints.length === 0 ? (
                  <div className="ws-empty">
                    <span className="sub">No blueprints match the active filter.</span>
                  </div>
                ) : (
                  <div className="ws-bp-grid">
                    {filteredBlueprints.map((tpl) => {
                      const m = templateMetrics.get(tpl.id);
                      const snap = templateSnapshots.get(tpl.id);
                      const isSelected = inspected?.id === tpl.id;
                      return (
                        <article
                          key={tpl.id}
                          className={isSelected ? "ws-bp-card selected" : "ws-bp-card"}
                        >
                          <button
                            type="button"
                            className="ws-bp-trigger"
                            onMouseEnter={() => {
                              if (inspected) openInspector(tpl);
                            }}
                            onClick={() => openInspector(tpl)}
                          >
                            <div className="ws-bp-viewport">
                              {snap ? (
                                <img
                                  src={snap}
                                  alt={`${tpl.name} architecture diagram`}
                                  loading="lazy"
                                />
                              ) : (
                                <span className="sub">Blank canvas</span>
                              )}
                            </div>
                            <div className="ws-bp-body">
                              <div className="ws-bp-top">
                                <b>{tpl.name}</b>
                                <span className="ws-bp-cost">~{formatUsd(m?.startup ?? 0)}/mo</span>
                              </div>
                              <p className="ws-bp-summary">{tpl.summary}</p>
                              <div className="ws-bp-tags">
                                {tpl.highlights.slice(0, 3).map((tag) => (
                                  <span key={tag} className="ws-bp-tag">
                                    {tag}
                                  </span>
                                ))}
                              </div>
                              <div className="ws-bp-foot">
                                <span className={`ws-cloud-tag ${tpl.variant}`}>
                                  {variantLabel(tpl.variant)}
                                </span>
                                <span className="ws-bp-nodes">
                                  {tpl.graph.nodes.length} components
                                </span>
                              </div>
                            </div>
                          </button>
                          <div className="ws-bp-hover-actions">
                            <button
                              type="button"
                              className="ws-bp-action"
                              onClick={() => openInspector(tpl)}
                            >
                              Inspect
                            </button>
                            <button
                              type="button"
                              className="primary ws-bp-action"
                              disabled={busy}
                              onClick={() => void createWith(tpl.name, tpl.id)}
                            >
                              {creatingId === tpl.id ? "Creating…" : "Use blueprint"}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>

          {/* Non-Blocking Right Architecture Inspector Drawer (sits cleanly below the 56px topbar) */}
          {inspected && (
            <aside className="ws-inspector" aria-label={`${inspected.name} blueprint details`}>
              <div className="ws-insp-head">
                <div className="ws-insp-head-main">
                  <h3>{inspected.name}</h3>
                  <div className="ws-insp-meta-row">
                    <span className={`ws-cloud-tag ${inspected.variant}`}>
                      {variantLabel(inspected.variant)}
                    </span>
                    {inspectedSibling && (
                      <button
                        type="button"
                        className="ws-insp-switch"
                        onClick={() => openInspector(inspectedSibling)}
                        title={`Compare with ${inspectedSibling.name}`}
                      >
                        Compare {inspectedSibling.variant === "hybrid" ? "Hybrid" : "AWS"} ⇄
                      </button>
                    )}
                    <button
                      type="button"
                      className="ws-insp-copy"
                      onClick={() => void copyInspectedDoc()}
                      title="Copy full architecture documentation as Markdown"
                    >
                      {copiedDoc ? "Copied ✓" : "Copy doc"}
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  className="ws-insp-close"
                  aria-label="Close inspector"
                  onClick={() => setInspected(null)}
                >
                  ×
                </button>
              </div>

              <div
                className="ws-insp-tabs"
                role="tablist"
                aria-label="Blueprint documentation tabs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectTab === "overview"}
                  className={inspectTab === "overview" ? "ws-insp-tab active" : "ws-insp-tab"}
                  onClick={() => setInspectTab("overview")}
                >
                  Overview
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectTab === "guide"}
                  className={inspectTab === "guide" ? "ws-insp-tab active" : "ws-insp-tab"}
                  onClick={() => setInspectTab("guide")}
                >
                  How it works
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectTab === "components"}
                  className={inspectTab === "components" ? "ws-insp-tab active" : "ws-insp-tab"}
                  onClick={() => setInspectTab("components")}
                >
                  Components ({inspected.graph.nodes.length})
                </button>
              </div>

              <div className="ws-insp-body">
                {inspectTab === "overview" && (
                  <>
                    {inspectedSnap && (
                      <div className="ws-insp-diagram">
                        <img src={inspectedSnap} alt={`${inspected.name} full architecture`} />
                      </div>
                    )}

                    <div className="ws-insp-block">
                      <p className="ws-insp-tagline">{inspected.doc.tagline}</p>
                      <p className="ws-insp-summary">{inspected.doc.overview}</p>
                    </div>

                    <div className="ws-insp-block">
                      <div className="ws-insp-label">Estimated monthly cost (eu-west-1)</div>
                      <div className="ws-insp-costs">
                        <div className="ws-cost-cell">
                          <span>Idle</span>
                          <b>{formatUsd(inspectedMetrics?.idle ?? 0)}</b>
                        </div>
                        <div className="ws-cost-cell active">
                          <span>Startup</span>
                          <b>{formatUsd(inspectedMetrics?.startup ?? 0)}</b>
                        </div>
                        <div className="ws-cost-cell">
                          <span>Growth</span>
                          <b>{formatUsd(inspectedMetrics?.growth ?? 0)}</b>
                        </div>
                      </div>
                    </div>

                    <div className="ws-insp-block">
                      <div className="ws-insp-label">Architecture trade-offs</div>
                      <div className="ws-insp-callout">{inspected.doc.architectureTradeoffs}</div>
                    </div>

                    <div className="ws-insp-block">
                      <div className="ws-insp-label">Best for</div>
                      <ul className="ws-insp-list">
                        {inspected.doc.bestFor.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  </>
                )}

                {inspectTab === "guide" && (
                  <>
                    <div className="ws-insp-block">
                      <div className="ws-insp-label">Request & data flow</div>
                      <ol className="ws-insp-steps">
                        {inspected.doc.howItWorks.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ol>
                    </div>

                    <div className="ws-insp-block">
                      <div className="ws-insp-label">Scale, FinOps & security notes</div>
                      <ul className="ws-insp-list">
                        {inspected.doc.scaleAndCostNotes.map((note) => (
                          <li key={note}>{note}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="ws-insp-block">
                      <div className="ws-insp-label">Quick test after deploy</div>
                      <ol className="ws-insp-steps">
                        {inspected.doc.quickTestSteps.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ol>
                    </div>
                  </>
                )}

                {inspectTab === "components" && (
                  <>
                    {inspected.graph.nodes.length === 0 ? (
                      <p className="ws-insp-summary">
                        Blank canvas — drag components from the palette or prompt the AI Architect
                        once created.
                      </p>
                    ) : (
                      <>
                        {inspectedCfNodes.length > 0 && (
                          <div className="ws-insp-block">
                            <div className="ws-insp-label">
                              Cloudflare Edge ({inspectedCfNodes.length})
                            </div>
                            <div className="ws-insp-chips">
                              {inspectedCfNodes.map((n) => (
                                <span key={n.id} className="ws-chip cf" title={n.kind}>
                                  <b>{n.name}</b>
                                  <span>{n.kind.replace("cloudflare.", "")}</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {inspectedAwsNodes.length > 0 && (
                          <div className="ws-insp-block">
                            <div className="ws-insp-label">
                              AWS Core ({inspectedAwsNodes.length})
                            </div>
                            <div className="ws-insp-chips">
                              {inspectedAwsNodes.map((n) => (
                                <span key={n.id} className="ws-chip aws" title={n.kind}>
                                  <b>{n.name}</b>
                                  <span>{n.kind.replace("aws.", "")}</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>

              <form
                className="ws-insp-foot"
                onSubmit={(e) => {
                  e.preventDefault();
                  void createWith(inspectName || inspected.name, inspected.id);
                }}
              >
                <input
                  id="inspector-stack-name"
                  name="inspectStackName"
                  type="text"
                  aria-label="Stack name"
                  value={inspectName}
                  maxLength={60}
                  onChange={(e) => setInspectName(e.target.value)}
                  placeholder="Stack name"
                />
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || !(inspectName.trim() || inspected.name)}
                >
                  {creatingId === inspected.id ? "Creating…" : "Create stack"}
                </button>
              </form>
            </aside>
          )}
        </div>
      </div>

      {/* Clean New Stack Modal Dialog */}
      {createOpen && (
        <div className="ws-modal-layer">
          <button
            type="button"
            className="ws-modal-scrim"
            aria-label="Close dialog"
            onClick={() => setCreateOpen(false)}
          />
          <form
            className="ws-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Create new stack"
            onSubmit={(e) => {
              e.preventDefault();
              void createWith(newName, newStarter);
            }}
          >
            <div className="ws-modal-head">
              <h3>New stack</h3>
              <button
                type="button"
                className="ws-insp-close"
                aria-label="Close"
                onClick={() => setCreateOpen(false)}
              >
                ×
              </button>
            </div>
            <label className="ws-field">
              <span>Stack name</span>
              <input
                id="new-stack-name"
                name="stackName"
                type="text"
                required
                maxLength={60}
                placeholder="e.g. Orders API"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            <label className="ws-field">
              <span>Template</span>
              <select
                id="new-stack-starter"
                name="starter"
                value={newStarter}
                onChange={(e) => setNewStarter(e.target.value as Starter)}
              >
                <optgroup label={TEMPLATE_CATEGORY_LABELS.starter}>
                  {ARCHITECTURE_TEMPLATES.filter((t) => t.category === "starter").map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.shortLabel}
                    </option>
                  ))}
                </optgroup>
                {REFERENCE_CATEGORIES.map((cat) => (
                  <optgroup key={cat} label={TEMPLATE_CATEGORY_LABELS[cat]}>
                    {REFERENCE_TEMPLATES.filter((t) => t.category === cat).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.shortLabel}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <div className="ws-modal-foot">
              <button type="button" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="primary" disabled={!newName.trim() || busy}>
                {busy ? "Creating…" : "Create stack"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
