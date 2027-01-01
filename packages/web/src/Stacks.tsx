import { defaultRateBundle, estimateStack } from "@ezzo-low/finops";
import type { Graph } from "@ezzo-low/graph";
import {
  ARCHITECTURE_TEMPLATES,
  type ArchitectureTemplate,
  TEMPLATE_CATEGORY_LABELS,
  type TemplateCategory,
} from "@ezzo-low/graph/templates";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, type StackMeta, type Starter } from "./api";
import { formatUsd } from "./FinOpsPanel";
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

/**
 * Miniature SVG topology preview rendered directly from a template's real graph coordinates.
 * Amber nodes = AWS, blue nodes = Cloudflare, dashed/neutral = custom.
 */
function TemplateMiniGraph({ graph }: { graph: Graph }) {
  const { nodes, edges } = graph;
  if (nodes.length === 0) {
    return (
      <div className="tpl-minimap tpl-minimap-empty" aria-hidden="true">
        <span>Empty canvas</span>
      </div>
    );
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.position.x < minX) minX = n.position.x;
    if (n.position.x > maxX) maxX = n.position.x;
    if (n.position.y < minY) minY = n.position.y;
    if (n.position.y > maxY) maxY = n.position.y;
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const W = 280;
  const H = 74;
  const padX = 18;
  const padY = 14;
  const pos = new Map<string, { x: number; y: number }>();
  for (const n of nodes) {
    const x = nodes.length === 1 ? W / 2 : padX + ((n.position.x - minX) / spanX) * (W - padX * 2);
    const y = nodes.length === 1 ? H / 2 : padY + ((n.position.y - minY) / spanY) * (H - padY * 2);
    pos.set(n.id, { x, y });
  }
  return (
    <div className="tpl-minimap" aria-hidden="true">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height="74"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        {edges.map((e) => {
          const a = pos.get(e.from);
          const b = pos.get(e.to);
          if (!a || !b) return null;
          return (
            <line
              key={e.id}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              className="tpl-mini-edge"
              strokeWidth="1.2"
            />
          );
        })}
        {nodes.map((n) => {
          const p = pos.get(n.id)!;
          const tone = n.kind.startsWith("cloudflare.")
            ? "cf"
            : n.kind.startsWith("aws.")
              ? "aws"
              : "other";
          return (
            <rect
              key={n.id}
              x={p.x - 5}
              y={p.y - 3.5}
              width="10"
              height="7"
              rx="2"
              className={`tpl-mini-node ${tone}`}
            />
          );
        })}
      </svg>
    </div>
  );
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

/** The workspace home screen: active stacks, quick starters, and visual architecture blueprints. */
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
  /** A stack the server refused to delete because it may still be deployed. */
  const [deployedStack, setDeployedStack] = useState<string>();

  // Pre-compute Startup monthly cost estimates once from bundled regional rates.
  const templateCosts = useMemo(() => {
    const rates = defaultRateBundle("eu-west-1");
    const out = new Map<Starter, number>();
    for (const tpl of ARCHITECTURE_TEMPLATES) {
      if (tpl.graph.nodes.length === 0) {
        out.set(tpl.id, 0);
      } else {
        out.set(tpl.id, estimateStack(tpl.graph, { rates }).totalMonthlyUsd.expected);
      }
    }
    return out;
  }, []);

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
        if (!force && err instanceof ApiError && err.status === 409) {
          setDeployedStack(stackId);
        } else {
          fail(err);
        }
      }
    },
    [api, fail, stacks],
  );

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
              {visibleStacks.map((stack) => (
                <div key={stack.id} className="stack-card">
                  <button
                    type="button"
                    className="stack-card-main"
                    onClick={() => onOpen(stack.id)}
                  >
                    <span className="stack-monogram" aria-hidden="true">
                      {monogram(stack.name)}
                    </span>
                    <span className="stack-card-info">
                      <span className="stack-card-name">{stack.name}</span>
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
                  </button>

                  {deployedStack === stack.id ? (
                    <div className="stack-card-confirm">
                      <span>May still be deployed to dev.</span>
                      <div className="stack-confirm-btns">
                        <button type="button" onClick={() => onOpen(stack.id)}>
                          Open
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
                      title={mode === "cloud" ? "Delete this stack" : "Delete this stack's folder"}
                      onClick={() => setConfirmDelete(stack.id)}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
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
              const est = templateCosts.get(s.id) ?? 0;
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
                        : `${s.graph.nodes.length} nodes · ~${formatUsd(est)}/mo`}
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

        {/* Visual Reference Architecture Blueprints */}
        <section className="home-section" aria-label="Reference Architecture Blueprints">
          <div className="home-section-head">
            <div>
              <div className="home-section-title">
                <h2>Production Architecture Blueprints</h2>
                <span className="home-count-pill">{REFERENCE_TEMPLATES.length}</span>
              </div>
              <p className="sub home-section-sub">
                Full-stack SST v4 systems (AWS-only vs. Hybrid Cloudflare Edge + AWS Core) with live
                FinOps estimates, Zero-Trust OpenAuth, and StaticSite frontends wired in.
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
                const est = templateCosts.get(tpl.id) ?? 0;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    className={`tpl-card variant-${tpl.variant}`}
                    disabled={busy}
                    onClick={() => void createWith(name.trim() || tpl.name, tpl.id)}
                  >
                    <TemplateMiniGraph graph={tpl.graph} />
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
                            ~{formatUsd(est)}/mo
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
    </div>
  );
}
