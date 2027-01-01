import { defaultRateBundle, estimateStack } from "@ezzo-low/finops";
import type { Graph } from "@ezzo-low/graph";
import {
  ARCHITECTURE_TEMPLATES,
  type ArchitectureTemplate,
  TEMPLATE_CATEGORY_LABELS,
  type TemplateCategory,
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
  return id.length > 14 ? `${id.slice(0, 8)}…` : id;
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

/** Renders the real Ezzo Low architecture SVG (actual icons, labels, routes & cloud boxes) as an img data URL. */
export function renderStackSnapshot(graph: Graph, theme: "dark" | "light"): string | null {
  if (graph.nodes.length === 0) return null;
  const fallback = { w: 128, h: 104 };
  const boxes = new Map(
    graph.nodes.map((n) => [
      n.id,
      { x: n.position.x, y: n.position.y, w: fallback.w, h: fallback.h },
    ]),
  );
  const groups = deriveAreas(graph, boxes, { cloud: true }).map((a) => ({
    id: a.id,
    label: a.label,
    tone: a.tone,
    rect: a.rect,
  }));
  const svg = diagramToSvg(graph, {
    sizes: new Map(),
    fallback,
    view: "icons",
    theme,
    groups,
  });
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

type GalleryFilter = "all" | "aws" | "hybrid" | TemplateCategory;

const FILTER_TABS: ReadonlyArray<{ id: GalleryFilter; label: string }> = [
  { id: "all", label: "All (16)" },
  { id: "hybrid", label: "Hybrid CF + AWS (8)" },
  { id: "aws", label: "AWS Only (8)" },
  { id: "media", label: "Media" },
  { id: "social", label: "Social & Chat" },
  { id: "commerce", label: "Commerce & SaaS" },
  { id: "core", label: "Core" },
];

function variantBadgeLabel(variant: ArchitectureTemplate["variant"]): string {
  if (variant === "hybrid") return "CF + AWS";
  if (variant === "cloudflare") return "Cloudflare";
  if (variant === "aws") return "AWS";
  return "Blank";
}

/** The workspace home screen: active stacks with real snapshots, quick starters, and interactive blueprint previews. */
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
  const [filter, setFilter] = useState<GalleryFilter>("all");
  const [search, setSearch] = useState("");
  const [stackSearch, setStackSearch] = useState("");
  const [stackSort, setStackSort] = useState<"updated" | "name">("updated");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [creatingId, setCreatingId] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [deployedStack, setDeployedStack] = useState<string>();
  const [theme, setTheme] = useState<"dark" | "light">(currentTheme);

  // Hover / Quick-Inspect blueprint preview state
  const [previewTpl, setPreviewTpl] = useState<ArchitectureTemplate | null>(null);
  const [pinnedPreview, setPinnedPreview] = useState(false);
  const hoverTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const obs = new MutationObserver(() => setTheme(currentTheme()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!previewTpl) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPreviewTpl(null);
        setPinnedPreview(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewTpl]);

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

  // Pre-render authentic SVG snapshots of every architecture template matching the active theme.
  const templateSnapshots = useMemo(() => {
    const map = new Map<Starter, string | null>();
    for (const tpl of ARCHITECTURE_TEMPLATES) {
      map.set(tpl.id, renderStackSnapshot(tpl.graph, theme));
    }
    return map;
  }, [theme]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return REFERENCE_TEMPLATES.filter((t) => {
      if (filter === "aws" && t.variant !== "aws") return false;
      if (filter === "hybrid" && t.variant !== "hybrid") return false;
      if (
        (filter === "media" || filter === "social" || filter === "commerce" || filter === "core") &&
        t.category !== filter
      ) {
        return false;
      }
      if (!q) return true;
      const hay = `${t.name} ${t.summary} ${t.highlights.join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [filter, search]);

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

  const create = () => createWith(name, starter);

  const visibleStacks = useMemo(() => {
    if (!stacks) return [];
    const q = stackSearch.trim().toLowerCase();
    const list = q
      ? stacks.filter((s) => `${s.name} ${s.id}`.toLowerCase().includes(q))
      : [...stacks];
    if (stackSort === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      list.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    }
    return list;
  }, [stacks, stackSearch, stackSort]);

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

  const scheduleHoverOpen = (tpl: ArchitectureTemplate) => {
    window.clearTimeout(closeTimer.current);
    if (pinnedPreview) return;
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      setPreviewTpl(tpl);
    }, 320);
  };

  const scheduleHoverClose = () => {
    window.clearTimeout(hoverTimer.current);
    if (pinnedPreview) return;
    closeTimer.current = window.setTimeout(() => {
      setPreviewTpl(null);
    }, 180);
  };

  const activeMetrics = previewTpl ? templateMetrics.get(previewTpl.id) : undefined;
  const activeSnap = previewTpl ? templateSnapshots.get(previewTpl.id) : null;

  return (
    <div className="home-shell">
      <div className="home-inner">
        {/* Hero & Command Create Bar */}
        <section className="home-hero" aria-label="Create or open a stack">
          <div className="home-hero-head">
            <div>
              <div className="home-eyebrow">
                <span className="home-eyebrow-dot" aria-hidden="true" />
                {mode === "cloud"
                  ? "Ezzo Cloud · Real-time SST v4 Workspace"
                  : "Local OSS · Real SST v4 Project Folders"}
              </div>
              <h1 className="home-title">Architecture Workspace</h1>
              <p className="home-subtitle">
                {mode === "cloud"
                  ? "Design, price, and deploy multi-cloud AWS & Cloudflare stacks synced live with your team."
                  : "Every stack is a real SST v4 project on disk — bidirectional TypeScript sync, zero lock-in."}
              </p>
            </div>
            {stacks && (
              <div className="home-stats">
                <div className="home-stat">
                  <span className="home-stat-num">{stacks.length}</span>
                  <span className="home-stat-label">
                    {stacks.length === 1 ? "Stack" : "Stacks"}
                  </span>
                </div>
                <div className="home-stat">
                  <span className="home-stat-num">{ARCHITECTURE_TEMPLATES.length}</span>
                  <span className="home-stat-label">Blueprints</span>
                </div>
              </div>
            )}
          </div>

          <form
            className="home-create-bar"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <input
              id="new-stack-name"
              name="stackName"
              type="text"
              aria-label="New stack name"
              placeholder="Name a new stack (e.g. Orders API) or launch any blueprint below…"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
            />
            <select
              id="new-stack-starter"
              name="starter"
              aria-label="Starter template"
              title="Initial template. AWS and Cloudflare can both be toggled on the canvas."
              value={starter}
              onChange={(e) => setStarter(e.target.value as Starter)}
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
            <button
              type="submit"
              className="primary home-create-btn"
              disabled={!name.trim() || busy}
            >
              {busy && creatingId === starter ? "Creating…" : "+ Create stack"}
            </button>
          </form>
          {error && <div className="error">{error}</div>}
        </section>

        {/* Active Workspace Stacks */}
        <section className="home-section" aria-label="Your stacks">
          <div className="home-section-head">
            <div className="home-section-title">
              <h2>Your Stacks</h2>
              {stacks && stacks.length > 0 && (
                <span className="home-count-pill">{stacks.length}</span>
              )}
            </div>
            {stacks && stacks.length > 1 && (
              <div className="home-stack-controls">
                <input
                  id="stack-list-search"
                  name="stackSearch"
                  type="search"
                  aria-label="Search your stacks"
                  placeholder={`Search ${stacks.length} stacks…`}
                  value={stackSearch}
                  onChange={(e) => setStackSearch(e.target.value)}
                />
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
              </div>
            )}
          </div>

          {!stacks ? (
            <StackListSkeleton rows={3} />
          ) : stacks.length === 0 ? (
            <div className="home-empty-state">
              <div>
                <b>No stacks yet</b>
                <p className="sub">
                  Pick a 1-click starter below or browse the 16 production blueprints to launch your
                  first SST v4 canvas.
                </p>
              </div>
            </div>
          ) : visibleStacks.length === 0 ? (
            <div className="home-empty-state">
              <span className="sub">No stacks match &ldquo;{stackSearch}&rdquo;.</span>
            </div>
          ) : (
            <div className="home-stack-grid">
              {visibleStacks.map((stack) => {
                const thumb = readCachedStackThumb(stack.id);
                return (
                  <div key={stack.id} className="stack-card">
                    <button
                      type="button"
                      className="stack-card-main"
                      onClick={() => onOpen(stack.id)}
                    >
                      {thumb ? (
                        <div className="stack-card-thumb">
                          <img src={thumb} alt="" loading="lazy" />
                        </div>
                      ) : null}
                      <div className="stack-card-row">
                        <span className="stack-monogram" aria-hidden="true">
                          {monogram(stack.name)}
                        </span>
                        <span className="stack-card-info">
                          <span className="stack-card-title-row">
                            <span className="stack-card-name">{stack.name}</span>
                            {stack.previewPhase === "deployed" && (
                              <span className="stack-live-pill deployed">● Live</span>
                            )}
                            {(stack.previewPhase === "deploying" ||
                              stack.previewPhase === "starting") && (
                              <span className="stack-live-pill busy">● Deploying</span>
                            )}
                          </span>
                          <span className="stack-card-meta">
                            <span>Updated {ago(stack.updatedAt)}</span>
                            <span className="stack-meta-sep" aria-hidden="true">
                              ·
                            </span>
                            <code title={stack.id}>{shortId(stack.id)}</code>
                          </span>
                        </span>
                        <span className="stack-card-arrow" aria-hidden="true">
                          →
                        </span>
                      </div>
                    </button>

                    {deployedStack === stack.id ? (
                      <div className="stack-card-confirm">
                        <span>
                          {mode === "cloud"
                            ? "Live cloud preview is still deployed — deleting leaves AWS/Cloudflare resources running."
                            : "May still be deployed to dev."}
                        </span>
                        <div className="stack-confirm-btns">
                          <button type="button" onClick={() => onOpen(stack.id)}>
                            {mode === "cloud" ? "Open to remove" : "Open"}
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
                      <div className="stack-card-confirm">
                        <span>
                          {mode === "cloud" ? "Delete from Ezzo Cloud?" : "Delete folder on disk?"}
                        </span>
                        <div className="stack-confirm-btns">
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
                        className="stack-delete-btn"
                        aria-label={`Delete ${stack.name}`}
                        title={
                          mode === "cloud" ? "Delete this stack" : "Delete this stack's folder"
                        }
                        onClick={() => setConfirmDelete(stack.id)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Quick Starters Rail */}
        <section className="home-section" aria-label="Quick starters">
          <div className="home-section-head">
            <div className="home-section-title">
              <h2>Quick Starters</h2>
              <span className="sub">Launch in 1 click · works offline</span>
            </div>
          </div>
          <div className="home-starter-grid">
            {QUICKSTART_SAMPLES.map((s) => {
              const m = templateMetrics.get(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  className="starter-card"
                  disabled={busy}
                  onClick={() => void createWith(name.trim() || s.name, s.id)}
                >
                  <div className="starter-card-top">
                    <b>{s.shortLabel}</b>
                    <span className={`tpl-pill cloud-${s.variant}`}>
                      {variantBadgeLabel(s.variant)}
                    </span>
                  </div>
                  <span className="sub starter-card-desc">{s.summary}</span>
                  <div className="starter-card-foot">
                    <span>
                      {s.graph.nodes.length === 0
                        ? "Start fresh"
                        : `${s.graph.nodes.length} nodes · ~${formatUsd(m?.startup ?? 0)}/mo`}
                    </span>
                    <span className="starter-launch">
                      {creatingId === s.id ? "Creating…" : "Launch →"}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Visual Reference Architecture Blueprints with Real SVG Snapshots & Hover Preview */}
        <section className="home-section" aria-label="Reference Architecture Blueprints">
          <div className="home-section-head">
            <div>
              <div className="home-section-title">
                <h2>Production Architecture Blueprints</h2>
                <span className="home-count-pill">{REFERENCE_TEMPLATES.length}</span>
              </div>
              <p className="sub home-section-sub">
                Hover any blueprint to inspect its full diagram, cost tiers, and services — or click
                to create a stack immediately.
              </p>
            </div>
            <input
              id="tpl-gallery-search"
              name="templateSearch"
              type="search"
              className="tpl-search"
              aria-label="Filter architecture templates"
              placeholder="Filter (Durable Objects, Aurora, Video)…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div
            className="tpl-filters"
            role="tablist"
            aria-label="Filter templates by cloud or domain"
          >
            {FILTER_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={filter === t.id ? "active" : undefined}
                aria-pressed={filter === t.id}
                onClick={() => setFilter(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {filteredTemplates.length === 0 ? (
            <div className="home-empty-state">
              <span className="sub">No blueprints match &ldquo;{search}&rdquo;.</span>
            </div>
          ) : (
            <div className="tpl-grid">
              {filteredTemplates.map((tpl) => {
                const m = templateMetrics.get(tpl.id);
                const snap = templateSnapshots.get(tpl.id);
                return (
                  <article key={tpl.id} className={`tpl-card variant-${tpl.variant}`}>
                    <button
                      type="button"
                      className="tpl-card-trigger"
                      disabled={busy}
                      onMouseEnter={() => scheduleHoverOpen(tpl)}
                      onMouseLeave={scheduleHoverClose}
                      onClick={() => void createWith(name.trim() || tpl.name, tpl.id)}
                    >
                      <div className="tpl-snap-frame">
                        {snap ? (
                          <img
                            src={snap}
                            alt={`${tpl.name} architecture diagram`}
                            className="tpl-snap-img"
                            loading="lazy"
                          />
                        ) : (
                          <span className="sub">Blank canvas</span>
                        )}
                      </div>
                      <div className="tpl-card-body">
                        <div className="tpl-card-top">
                          <b>{tpl.name}</b>
                          <span className="tpl-badges">
                            <span className={`tpl-pill cloud-${tpl.variant}`}>
                              {variantBadgeLabel(tpl.variant)}
                            </span>
                            <span
                              className="tpl-pill cost"
                              title="Estimated monthly cost (Startup preset)"
                            >
                              ~{formatUsd(m?.startup ?? 0)}/mo
                            </span>
                          </span>
                        </div>
                        <span className="sub tpl-summary">{tpl.summary}</span>
                        <div className="tpl-card-foot">
                          <span className="tpl-tags">
                            {tpl.highlights.slice(0, 4).map((h) => (
                              <span key={h} className="tpl-tag">
                                {h}
                              </span>
                            ))}
                          </span>
                          <span className="tpl-count">
                            {creatingId === tpl.id
                              ? "Creating…"
                              : `${tpl.graph.nodes.length} nodes →`}
                          </span>
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="tpl-inspect-btn"
                      aria-label={`Inspect ${tpl.name} architecture`}
                      title="Inspect full diagram & cost breakdown"
                      onClick={(e) => {
                        e.stopPropagation();
                        window.clearTimeout(hoverTimer.current);
                        window.clearTimeout(closeTimer.current);
                        setPinnedPreview(true);
                        setPreviewTpl(tpl);
                      }}
                    >
                      ⤢ Inspect
                    </button>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <footer className="home-footer">
          {mode === "cloud"
            ? "Deleting a stack removes it from this Ezzo Cloud workspace. Already-deployed cloud resources stay untouched until removed."
            : "Deleting a stack removes its local folder only. Stacks that may still be deployed to dev require confirmation."}
        </footer>
      </div>

      {/* Rich Blueprint Hover / Quick-Inspect Preview Overlay */}
      {previewTpl && (
        <div className={pinnedPreview ? "tpl-preview-backdrop pinned" : "tpl-preview-backdrop"}>
          {pinnedPreview && (
            <button
              type="button"
              className="tpl-preview-scrim"
              aria-label="Close preview"
              onClick={() => {
                setPreviewTpl(null);
                setPinnedPreview(false);
              }}
            />
          )}
          <section
            className="tpl-preview-sheet"
            role="dialog"
            aria-label={`${previewTpl.name} architecture preview`}
            onMouseEnter={() => window.clearTimeout(closeTimer.current)}
            onMouseLeave={scheduleHoverClose}
          >
            <div className="tpl-preview-head">
              <div>
                <div className="tpl-preview-title-row">
                  <h3>{previewTpl.name}</h3>
                  <span className={`tpl-pill cloud-${previewTpl.variant}`}>
                    {variantBadgeLabel(previewTpl.variant)}
                  </span>
                  {activeMetrics?.hasWeb && <span className="tpl-pill">StaticSite UI</span>}
                  {activeMetrics?.hasAuth && <span className="tpl-pill">OpenAuth JWT</span>}
                </div>
                <p className="sub">{previewTpl.summary}</p>
              </div>
              <button
                type="button"
                className="tpl-preview-close"
                aria-label="Close preview"
                onClick={() => {
                  setPreviewTpl(null);
                  setPinnedPreview(false);
                }}
              >
                ×
              </button>
            </div>

            {activeSnap && (
              <div className="tpl-preview-diagram">
                <img src={activeSnap} alt={`${previewTpl.name} full architecture`} />
              </div>
            )}

            <div className="tpl-preview-meta">
              <div className="tpl-preview-costs">
                <div className="tpl-cost-tier">
                  <span>Idle</span>
                  <b>~{formatUsd(activeMetrics?.idle ?? 0)}/mo</b>
                </div>
                <div className="tpl-cost-tier active">
                  <span>Startup</span>
                  <b>~{formatUsd(activeMetrics?.startup ?? 0)}/mo</b>
                </div>
                <div className="tpl-cost-tier">
                  <span>Growth</span>
                  <b>~{formatUsd(activeMetrics?.growth ?? 0)}/mo</b>
                </div>
              </div>

              <div className="tpl-preview-components">
                <span className="tpl-preview-label">
                  Components ({previewTpl.graph.nodes.length} nodes ·{" "}
                  {previewTpl.graph.edges.length} links)
                </span>
                <div className="tpl-comp-chips">
                  {previewTpl.graph.nodes.map((n) => (
                    <span
                      key={n.id}
                      className={`tpl-comp-chip ${n.kind.startsWith("cloudflare.") ? "cf" : "aws"}`}
                      title={n.kind}
                    >
                      <b>{n.name}</b>
                      <span>{n.kind.replace(/^(aws|cloudflare)\./, "")}</span>
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="tpl-preview-foot">
              <span className="sub">
                {pinnedPreview ? "Press Esc to close" : "Click Inspect or press Esc to dismiss"}
              </span>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => {
                  const target = previewTpl;
                  setPreviewTpl(null);
                  setPinnedPreview(false);
                  void createWith(name.trim() || target.name, target.id);
                }}
              >
                {creatingId === previewTpl.id ? "Creating…" : "Create stack from blueprint →"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
