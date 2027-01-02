import type { Node as GNode } from "@ezzo-low/graph";

const RETENTIONS = [
  "1 day",
  "3 days",
  "5 days",
  "1 week",
  "2 weeks",
  "1 month",
  "3 months",
  "6 months",
  "1 year",
  "forever",
] as const;

type CfMode = "worker" | "server" | "workflow";

const CF_OBSERVABLE: Readonly<Record<string, { mode: CfMode; defaultOn: boolean; label: string }>> =
  {
    "cloudflare.Worker": {
      mode: "worker",
      defaultOn: true,
      label: "Workers Observability (Logs)",
    },
    "cloudflare.StaticSiteV2": {
      mode: "server",
      defaultOn: false,
      label: "Edge Server Observability (Logs)",
    },
    "cloudflare.Astro": {
      mode: "server",
      defaultOn: false,
      label: "SSR Worker Observability (Logs)",
    },
    "cloudflare.ReactRouter": {
      mode: "server",
      defaultOn: false,
      label: "SSR Worker Observability (Logs)",
    },
    "cloudflare.TanStackStart": {
      mode: "server",
      defaultOn: false,
      label: "SSR Worker Observability (Logs)",
    },
    "cloudflare.Workflow": {
      mode: "workflow",
      defaultOn: true,
      label: "Workflow Worker Observability (Logs)",
    },
  };

const AWS_OBSERVABLE = new Set([
  "aws.Function",
  "aws.Service",
  "aws.Task",
  "aws.StepFunctions",
  "aws.Bus",
  "aws.Workflow",
]);

function isRec(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function readCfEnabled(props: Record<string, unknown>, mode: CfMode, defaultOn: boolean): boolean {
  const t = props.transform;
  if (!isRec(t)) return defaultOn;
  if (mode === "worker") {
    const w = t.worker;
    if (!isRec(w) || !isRec(w.observability)) return defaultOn;
    return w.observability.enabled !== false;
  }
  const nestedKey = mode === "server" ? "server" : "worker";
  const inner = t[nestedKey];
  if (!isRec(inner) || !isRec(inner.transform) || !isRec(inner.transform.worker)) return defaultOn;
  const obs = inner.transform.worker.observability;
  if (!isRec(obs)) return defaultOn;
  return obs.enabled !== false;
}

function writeCfTransform(
  props: Record<string, unknown>,
  mode: CfMode,
  enabled: boolean,
  defaultOn: boolean,
): Record<string, unknown> | undefined {
  const base = isRec(props.transform) ? { ...props.transform } : {};
  if (mode === "worker") {
    if (enabled === defaultOn && Object.keys(base).length <= 1 && isRec(base.worker)) {
      const restWorker = { ...base.worker };
      delete restWorker.observability;
      if (Object.keys(restWorker).length === 0) return undefined;
    }
    const prevWorker = isRec(base.worker) ? { ...base.worker } : {};
    return { ...base, worker: { ...prevWorker, observability: { enabled } } };
  }
  const nestedKey = mode === "server" ? "server" : "worker";
  const prevOuter = isRec(base[nestedKey]) ? { ...base[nestedKey] } : {};
  const prevInnerTransform = isRec(prevOuter.transform) ? { ...prevOuter.transform } : {};
  const prevInnerWorker = isRec(prevInnerTransform.worker) ? { ...prevInnerTransform.worker } : {};
  return {
    ...base,
    [nestedKey]: {
      ...prevOuter,
      transform: {
        ...prevInnerTransform,
        worker: { ...prevInnerWorker, observability: { enabled } },
      },
    },
  };
}

/**
 * Unified Observability & Logs configuration section in the Properties Inspector for every
 * observable AWS & Cloudflare SST v4 component.
 */
export function ObservabilitySection({
  node,
  setProp,
}: {
  node: GNode;
  setProp: (key: string, value: unknown) => void;
}) {
  const cfSpec = CF_OBSERVABLE[node.kind];
  if (cfSpec) {
    const enabled = readCfEnabled(node.props, cfSpec.mode, cfSpec.defaultOn);
    return (
      <div className="obs-box">
        <div className="obs-head">
          <b>Observability &amp; Logs</b>
          <span className="sub">Cloudflare</span>
        </div>
        <div className="field">
          <span>{cfSpec.label}</span>
          <select
            aria-label={cfSpec.label}
            value={enabled ? "true" : "false"}
            onChange={(e) => {
              const nextEnabled = e.target.value === "true";
              const nextTransform = writeCfTransform(
                node.props,
                cfSpec.mode,
                nextEnabled,
                cfSpec.defaultOn,
              );
              setProp("transform", nextTransform);
            }}
          >
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </div>
      </div>
    );
  }

  if (!AWS_OBSERVABLE.has(node.kind)) return null;

  const rawLogging = node.props.logging;
  const objLogging = isRec(rawLogging) ? rawLogging : {};
  const canDisable =
    node.kind === "aws.Function" ||
    node.kind === "aws.StepFunctions" ||
    node.kind === "aws.Workflow" ||
    node.kind === "aws.Bus";
  const defaultEnabled =
    node.kind === "aws.Function" ||
    node.kind === "aws.Service" ||
    node.kind === "aws.Task" ||
    node.kind === "aws.Workflow";
  const enabled = rawLogging === false ? false : isRec(rawLogging) ? true : defaultEnabled;

  const retention = typeof objLogging.retention === "string" ? objLogging.retention : "";
  const format = typeof objLogging.format === "string" ? objLogging.format : "";
  const level = typeof objLogging.level === "string" ? objLogging.level : "";

  const updateLogging = (patch: Record<string, unknown>) => {
    const next: Record<string, unknown> = { ...objLogging, ...patch };
    for (const k of Object.keys(next)) {
      if (next[k] === "" || next[k] === undefined) delete next[k];
    }
    if (Object.keys(next).length === 0) {
      setProp("logging", defaultEnabled ? undefined : { level: "error" });
    } else {
      setProp("logging", next);
    }
  };

  return (
    <div className="obs-box">
      <div className="obs-head">
        <b>Observability &amp; Logs</b>
        <span className="sub">AWS CloudWatch</span>
      </div>

      {canDisable && (
        <div className="field">
          <span>CloudWatch Logs</span>
          <select
            aria-label="CloudWatch Logs"
            value={enabled ? "true" : "false"}
            onChange={(e) => {
              const on = e.target.value === "true";
              if (!on) {
                setProp("logging", node.kind === "aws.Bus" ? undefined : false);
              } else if (node.kind === "aws.Bus") {
                setProp("logging", { level: "info" });
              } else if (node.kind === "aws.StepFunctions") {
                setProp("logging", { level: "error", retention: "1 month" });
              } else {
                setProp("logging", undefined);
              }
            }}
          >
            <option value="true">Enabled</option>
            <option value="false">Disabled</option>
          </select>
        </div>
      )}

      {enabled && node.kind !== "aws.Bus" && (
        <div className="field">
          <span>Retention</span>
          <select
            aria-label="Log retention"
            value={retention}
            onChange={(e) => updateLogging({ retention: e.target.value || undefined })}
          >
            <option value="">default (1 month)</option>
            {RETENTIONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>
      )}

      {enabled && node.kind === "aws.Function" && (
        <div className="field">
          <span>Log format</span>
          <select
            aria-label="Log format"
            value={format}
            onChange={(e) => updateLogging({ format: e.target.value || undefined })}
          >
            <option value="">default (text)</option>
            <option value="text">text</option>
            <option value="json">json</option>
          </select>
        </div>
      )}

      {enabled && node.kind === "aws.Bus" && (
        <div className="field">
          <span>Log level</span>
          <select
            aria-label="EventBus log level"
            value={level || "info"}
            onChange={(e) => updateLogging({ level: e.target.value })}
          >
            <option value="error">error</option>
            <option value="info">info</option>
            <option value="trace">trace</option>
          </select>
        </div>
      )}

      {enabled && node.kind === "aws.StepFunctions" && (
        <div className="field">
          <span>Log level</span>
          <select
            aria-label="StepFunctions log level"
            value={level || "error"}
            onChange={(e) => updateLogging({ level: e.target.value })}
          >
            <option value="error">error</option>
            <option value="all">all</option>
            <option value="fatal">fatal</option>
          </select>
        </div>
      )}
    </div>
  );
}
