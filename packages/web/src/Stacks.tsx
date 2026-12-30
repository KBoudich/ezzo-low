import { defaultRateBundle, estimateStack } from "@ezzo-low/finops";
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
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

const QUICKSTART_SAMPLES = ARCHITECTURE_TEMPLATES.filter(
  (t) => t.category === "starter" && t.id !== "empty",
);
const REFERENCE_TEMPLATES = ARCHITECTURE_TEMPLATES.filter((t) => t.category !== "starter");
const REFERENCE_CATEGORIES: readonly TemplateCategory[] = ["media", "social", "commerce", "core"];

type GalleryFilter = "all" | "aws" | "hybrid" | TemplateCategory;

const FILTER_TABS: ReadonlyArray<{ id: GalleryFilter; label: string }> = [
  { id: "all", label: "All (16)" },
  { id: "aws", label: "AWS Only (8)" },
  { id: "hybrid", label: "Hybrid CF + AWS (8)" },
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
  const [filter, setFilter] = useState<GalleryFilter>("all");
  const [search, setSearch] = useState("");
  const [stackSearch, setStackSearch] = useState("");
  const [stackSort, setStackSort] = useState<"updated" | "name">("updated");
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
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
    setError(undefined);
    try {
      onOpen((await api.createStack(clean, stackStarter)).id);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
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

  const showGallery = stacks !== undefined && (stacks.length === 0 || galleryOpen);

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
            id="new-stack-name"
            name="stackName"
            type="text"
            aria-label="Stack name"
            placeholder="Name of a new stack, e.g. Orders API (or pick a template below)"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
          />
          <select
            id="new-stack-starter"
            name="starter"
            aria-label="Starter"
            title="What the new stack starts with. AWS and Cloudflare can both be turned on or off on the canvas."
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
          <button type="submit" className="primary" disabled={!name.trim() || busy}>
            Create
          </button>
        </form>
        {error && <div className="error">{error}</div>}

        {!stacks ? (
          <StackListSkeleton rows={4} />
        ) : stacks.length === 0 ? (
          <div className="quickstart-samples">
            <div className="sub">
              Quick starters — launch in 1 click (offline, no sign-in or cloud keys required):
            </div>
            <div className="sample-grid">
              {QUICKSTART_SAMPLES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="sample-card"
                  disabled={busy}
                  onClick={() => void createWith(name.trim() || s.name, s.id)}
                >
                  <b>{s.shortLabel}</b>
                  <span className="sub">{s.summary}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {stacks.length > 1 && (
              <div className="stacks-toolbar">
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
            {visibleStacks.length === 0 ? (
              <div className="sub" style={{ padding: "10px 0" }}>
                No stacks match &ldquo;{stackSearch}&rdquo;.
              </div>
            ) : (
              <ul className="stacks">
                {visibleStacks.map((stack) => (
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
                          onClick={() => void deleteOptimistic(stack.id, true)}
                        >
                          Delete anyway
                        </button>
                        <button type="button" onClick={() => setDeployedStack(undefined)}>
                          Keep
                        </button>
                      </span>
                    ) : confirmDelete === stack.id ? (
                      <span className="confirm">
                        {mode === "cloud"
                          ? "Delete this stack from Ezzo Cloud?"
                          : "Delete the folder on disk?"}{" "}
                        <button
                          type="button"
                          className="danger"
                          onClick={() => void deleteOptimistic(stack.id, false)}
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
                        title={
                          mode === "cloud" ? "Delete this stack" : "Delete this stack's folder"
                        }
                      >
                        Delete
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="tpl-toggle-row">
              <button
                type="button"
                aria-expanded={galleryOpen}
                onClick={() => setGalleryOpen((v) => !v)}
              >
                {galleryOpen
                  ? "Hide Reference Architecture Templates"
                  : "Browse 16 Reference Architecture Templates (AWS & Hybrid CF + AWS)"}
              </button>
            </div>
          </>
        )}

        {showGallery && (
          <section className="tpl-gallery" aria-label="Reference Architecture Templates">
            <div className="tpl-gallery-head">
              <div>
                <h3>Reference Architecture Templates</h3>
                <p className="sub">
                  16 production-inspired SST v4 stacks (8 AWS-only vs. 8 Hybrid Cloudflare Edge +
                  AWS Core) with live FinOps Startup cost estimates and Zero-Trust auth wired in.
                  Click any template to create a stack.
                </p>
              </div>
              <input
                type="search"
                className="tpl-search"
                aria-label="Filter architecture templates"
                placeholder="Filter (e.g. Durable Objects, Aurora, Video)…"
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
              <div className="sub">No templates match &ldquo;{search}&rdquo;.</div>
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
                          {tpl.highlights.map((h) => (
                            <span key={h} className="tpl-tag">
                              {h}
                            </span>
                          ))}
                        </span>
                        <span className="tpl-count">{tpl.graph.nodes.length} nodes</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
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
