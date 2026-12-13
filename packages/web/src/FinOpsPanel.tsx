import {
  BUILTIN_SCALES,
  estimateScaleMatrix,
  type FinOpsFinding,
  finopsFindings,
  fixFinopsFinding,
  type NodeCost,
  type RateBundle,
  SCALE_PROFILES,
} from "@ezzo-low/finops";
import type { FinOpsConfig, Graph, ScalePreset, UsageProfile } from "@ezzo-low/graph";
import { useMemo, useState } from "react";

export function formatUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return "<$0.01";
  if (n < 10) return `$${n.toFixed(2)}`;
  if (n < 1000) return `$${Math.round(n)}`;
  return `$${(n / 1000).toFixed(1)}k`;
}

function defaultFinOps(graph: Graph): FinOpsConfig {
  return {
    preset: graph.finops?.preset ?? "startup",
    includeFreeTier: graph.finops?.includeFreeTier ?? false,
    ...(graph.finops?.custom ? { custom: graph.finops.custom } : {}),
    ...(graph.finops?.monthlyBudgetUsd !== undefined
      ? { monthlyBudgetUsd: graph.finops.monthlyBudgetUsd }
      : {}),
    overrides: graph.finops?.overrides ?? {},
  };
}

export function FinOpsPanel({
  graph,
  proposedGraph,
  rates,
  refreshingRates = false,
  onRefreshRates,
  onUpdateFinOps,
  onProposeGraph,
  onAskAssistant,
  onSelectNode,
}: {
  graph: Graph;
  proposedGraph?: Graph;
  rates: RateBundle;
  refreshingRates?: boolean;
  onRefreshRates?: () => void;
  /** Updates `graph.finops` (layoutOnly metadata — never rewrites infra code). */
  onUpdateFinOps: (next: FinOpsConfig) => void;
  /** Stages a safe FinOps optimization as a standard canvas Proposal (Accept / Discard). */
  onProposeGraph: (next: Graph, summary: string[], request: string) => void;
  /** Sends a pre-filled architectural adaptation prompt to the Assistant tab. */
  onAskAssistant: (prompt: string) => void;
  onSelectNode: (nodeId: string) => void;
}) {
  const [expandedNode, setExpandedNode] = useState<string>();
  const cfg = defaultFinOps(graph);

  const matrix = useMemo(() => estimateScaleMatrix(graph, { rates }), [graph, rates]);
  const proposedMatrix = useMemo(
    () => (proposedGraph ? estimateScaleMatrix(proposedGraph, { rates }) : undefined),
    [proposedGraph, rates],
  );
  const active = matrix.active;
  const findings = useMemo(() => finopsFindings(graph, active, rates), [graph, active, rates]);

  const setPreset = (preset: ScalePreset) => {
    const custom: UsageProfile | undefined =
      preset === "custom" ? (cfg.custom ?? active.profile) : cfg.custom;
    onUpdateFinOps({ ...cfg, preset, ...(custom ? { custom } : {}) });
  };

  const setCustomField = <K extends keyof UsageProfile>(key: K, value: number) => {
    const base = cfg.custom ?? active.profile;
    onUpdateFinOps({
      ...cfg,
      preset: "custom",
      custom: { ...base, [key]: value },
    });
  };

  const setBudget = (raw: string) => {
    const val = Number(raw);
    const { monthlyBudgetUsd: _drop, ...rest } = cfg;
    onUpdateFinOps(Number.isFinite(val) && val > 0 ? { ...rest, monthlyBudgetUsd: val } : rest);
  };

  const setNodeOverride = (nodeId: string, field: "monthlyRequests" | "storageGb", raw: string) => {
    const val = raw.trim() === "" ? undefined : Number(raw);
    const prev = cfg.overrides[nodeId] ?? {};
    const nextNode = { ...prev };
    if (val === undefined || !Number.isFinite(val) || val < 0) {
      delete nextNode[field];
    } else {
      nextNode[field] = val;
    }
    const overrides = { ...cfg.overrides };
    if (Object.keys(nextNode).length === 0) delete overrides[nodeId];
    else overrides[nodeId] = nextNode;
    onUpdateFinOps({ ...cfg, overrides });
  };

  const applyFinding = (f: FinOpsFinding) => {
    const next = fixFinopsFinding(graph, f);
    if (!next) return;
    onProposeGraph(next, [`${f.name}: ${f.fixLabel ?? f.code}`], f.message);
  };

  const sortedNodes = useMemo(
    () => [...active.nodes].sort((a, b) => b.totalMonthlyUsd.expected - a.totalMonthlyUsd.expected),
    [active.nodes],
  );

  const fixedShare =
    active.totalMonthlyUsd.expected > 0
      ? Math.min(100, Math.round((active.fixedMonthlyUsd / active.totalMonthlyUsd.expected) * 100))
      : 0;
  const overBudget =
    cfg.monthlyBudgetUsd !== undefined && active.totalMonthlyUsd.expected > cfg.monthlyBudgetUsd;

  return (
    <section className="finops-panel" aria-label="FinOps cost estimation">
      <fieldset className="finops-scale-bar" aria-label="Traffic scale preset">
        {BUILTIN_SCALES.map((id) => (
          <button
            key={id}
            type="button"
            className={cfg.preset === id ? "active" : undefined}
            aria-pressed={cfg.preset === id}
            title={SCALE_PROFILES[id].summary}
            onClick={() => setPreset(id)}
          >
            {SCALE_PROFILES[id].short}
          </button>
        ))}
        <button
          type="button"
          className={cfg.preset === "custom" ? "active" : undefined}
          aria-pressed={cfg.preset === "custom"}
          onClick={() => setPreset("custom")}
        >
          Custom
        </button>
      </fieldset>

      {cfg.preset === "custom" && (
        <div className="finops-custom">
          <label>
            <span>Requests / mo</span>
            <input
              type="number"
              min={0}
              step={100000}
              value={active.profile.monthlyRequests}
              onChange={(e) =>
                setCustomField("monthlyRequests", Math.max(0, Number(e.target.value)))
              }
            />
          </label>
          <label>
            <span>Storage (GB)</span>
            <input
              type="number"
              min={0}
              step={10}
              value={active.profile.storageGb}
              onChange={(e) => setCustomField("storageGb", Math.max(0, Number(e.target.value)))}
            />
          </label>
          <label>
            <span>Egress (GB/mo)</span>
            <input
              type="number"
              min={0}
              step={50}
              value={active.profile.egressGb}
              onChange={(e) => setCustomField("egressGb", Math.max(0, Number(e.target.value)))}
            />
          </label>
          <label>
            <span>Avg duration (ms)</span>
            <input
              type="number"
              min={1}
              step={25}
              value={active.profile.avgDurationMs}
              onChange={(e) => setCustomField("avgDurationMs", Math.max(1, Number(e.target.value)))}
            />
          </label>
        </div>
      )}

      <div className="finops-summary">
        <div className="finops-total-row">
          <div>
            <div className={`finops-total${overBudget ? " over-budget" : ""}`}>
              {formatUsd(active.totalMonthlyUsd.expected)}
              <span className="finops-unit">/mo</span>
            </div>
            <div className="finops-range">
              Range {formatUsd(active.totalMonthlyUsd.low)} –{" "}
              {formatUsd(active.totalMonthlyUsd.high)}
              {" · "}Fixed {formatUsd(active.fixedMonthlyUsd)} ({fixedShare}%)
            </div>
          </div>
          <span className="finops-coverage" title="Managed SST components priced automatically">
            {active.coverage.estimated}/{active.coverage.total} priced
          </span>
        </div>

        <div className="finops-bar" aria-hidden="true">
          <div className="finops-bar-fixed" style={{ width: `${fixedShare}%` }} />
        </div>

        <div className="finops-controls">
          <label className="finops-check">
            <input
              type="checkbox"
              checked={cfg.includeFreeTier}
              onChange={(e) => onUpdateFinOps({ ...cfg, includeFreeTier: e.target.checked })}
            />
            Include Free Tier
          </label>
          <label className="finops-budget">
            Budget $/mo
            <input
              type="number"
              min={1}
              placeholder="none"
              value={cfg.monthlyBudgetUsd ?? ""}
              onChange={(e) => setBudget(e.target.value)}
            />
          </label>
        </div>

        <div className="finops-meta">
          <span>
            {active.region} ·{" "}
            {active.rateInfo.awsSource === "live-api" ? "Live AWS API" : "Snapshot"} (
            {active.rateInfo.awsFetchedAt.slice(0, 10)})
          </span>
          {onRefreshRates && (
            <button type="button" disabled={refreshingRates} onClick={onRefreshRates}>
              {refreshingRates ? "Refreshing…" : "Refresh"}
            </button>
          )}
        </div>
      </div>

      <ScalingCurve matrix={matrix} proposed={proposedMatrix} activePreset={cfg.preset} />

      <div className="finops-section">
        <h4>Components ({sortedNodes.length})</h4>
        {sortedNodes.length === 0 ? (
          <p className="sub">Add components to the canvas to estimate monthly spend.</p>
        ) : (
          <ul className="finops-nodes">
            {sortedNodes.map((nc) => (
              <NodeCostRow
                key={nc.nodeId}
                node={nc}
                total={active.totalMonthlyUsd.expected}
                expanded={expandedNode === nc.nodeId}
                override={cfg.overrides[nc.nodeId]}
                onToggle={() =>
                  setExpandedNode((cur) => (cur === nc.nodeId ? undefined : nc.nodeId))
                }
                onSelect={() => onSelectNode(nc.nodeId)}
                onOverride={(field, val) => setNodeOverride(nc.nodeId, field, val)}
              />
            ))}
          </ul>
        )}
      </div>

      {findings.length > 0 && (
        <div className="finops-section">
          <h4>Recommendations ({findings.length})</h4>
          <ul className="finops-findings">
            {findings.map((f) => (
              <li key={`${f.target}:${f.code}`} className={`finops-finding sev-${f.severity}`}>
                <div className="finops-finding-msg">{f.message}</div>
                <div className="finops-finding-actions">
                  {f.autoFixable ? (
                    <button type="button" className="primary" onClick={() => applyFinding(f)}>
                      {f.fixLabel ?? "Propose fix"}
                    </button>
                  ) : (
                    f.assistantPrompt && (
                      <button type="button" onClick={() => onAskAssistant(f.assistantPrompt!)}>
                        Ask assistant…
                      </button>
                    )
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ScalingCurve({
  matrix,
  proposed,
  activePreset,
}: {
  matrix: ReturnType<typeof estimateScaleMatrix>;
  proposed?: ReturnType<typeof estimateScaleMatrix>;
  activePreset: ScalePreset;
}) {
  const vals = BUILTIN_SCALES.map((s) => matrix.tiers[s].totalMonthlyUsd.expected);
  const propVals = proposed
    ? BUILTIN_SCALES.map((s) => proposed.tiers[s].totalMonthlyUsd.expected)
    : undefined;
  const max = Math.max(1, ...vals, ...(propVals ?? []));
  const W = 280;
  const H = 86;
  const padX = 20;
  const padY = 14;
  const xAt = (i: number) => padX + (i * (W - padX * 2)) / (BUILTIN_SCALES.length - 1);
  const yAt = (v: number) => H - padY - (v / max) * (H - padY * 2);
  const pathOf = (arr: number[]) =>
    arr.map((v, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");

  return (
    <div className="finops-curve">
      <div className="finops-curve-head">
        <span>Scaling curve</span>
        <span className="finops-curve-peak">
          Peak 100x: {formatUsd(vals[vals.length - 1] ?? 0)}/mo
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H + 18}`}
        className="finops-svg"
        role="img"
        aria-label="Monthly cost across traffic scales"
      >
        <path
          d={pathOf(vals)}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="finops-line"
        />
        {propVals && (
          <path
            d={pathOf(propVals)}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray="4 3"
            className="finops-line-proposed"
          />
        )}
        {BUILTIN_SCALES.map((s, i) => (
          <g key={s}>
            <circle
              cx={xAt(i)}
              cy={yAt(vals[i] ?? 0)}
              r={activePreset === s ? 4 : 2.5}
              className={activePreset === s ? "finops-dot active" : "finops-dot"}
            />
            <text x={xAt(i)} y={H + 12} textAnchor="middle" className="finops-axis-label">
              {SCALE_PROFILES[s].short}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function NodeCostRow({
  node,
  total,
  expanded,
  override,
  onToggle,
  onSelect,
  onOverride,
}: {
  node: NodeCost;
  total: number;
  expanded: boolean;
  override?: { monthlyRequests?: number; storageGb?: number };
  onToggle: () => void;
  onSelect: () => void;
  onOverride: (field: "monthlyRequests" | "storageGb", value: string) => void;
}) {
  const share = total > 0 ? Math.round((node.totalMonthlyUsd.expected / total) * 100) : 0;
  return (
    <li className="finops-node">
      <div className="finops-node-head">
        <button
          type="button"
          className="finops-node-name"
          onClick={onSelect}
          title={`Select ${node.name}`}
        >
          <b>{node.name}</b>
          <span className="finops-node-kind">{node.kind}</span>
        </button>
        <button
          type="button"
          className="finops-node-cost"
          onClick={onToggle}
          aria-expanded={expanded}
        >
          {node.status === "unestimated" ? "?" : formatUsd(node.totalMonthlyUsd.expected)}
          {node.status !== "unestimated" && share > 0 && (
            <span className="finops-node-share">{share}%</span>
          )}
        </button>
      </div>
      {expanded && (
        <div className="finops-node-details">
          {node.reason && <div className="sub">{node.reason}</div>}
          {node.items.length > 0 && (
            <ul className="finops-items">
              {node.items.map((item) => (
                <li key={item.label}>
                  <span>
                    {item.label} <em className="finops-tag">{item.kind}</em>
                  </span>
                  <span>{formatUsd(item.monthlyUsd)}</span>
                </li>
              ))}
            </ul>
          )}
          {node.assumptions.length > 0 && (
            <div className="finops-assumptions">{node.assumptions.join(" · ")}</div>
          )}
          <div className="finops-overrides">
            <label>
              Req/mo
              <input
                type="number"
                min={0}
                placeholder="auto"
                value={override?.monthlyRequests ?? ""}
                onChange={(e) => onOverride("monthlyRequests", e.target.value)}
              />
            </label>
            <label>
              Storage GB
              <input
                type="number"
                min={0}
                placeholder="auto"
                value={override?.storageGb ?? ""}
                onChange={(e) => onOverride("storageGb", e.target.value)}
              />
            </label>
          </div>
        </div>
      )}
    </li>
  );
}
