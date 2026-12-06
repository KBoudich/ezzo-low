import { type components, namespace as ns, PROVIDER_REGISTRY } from "@ezzo-low/catalog";
import {
  ALL_CLOUDS,
  type Cloud,
  cloudsOf,
  type Graph,
  type Node,
  nodeCloud,
} from "@ezzo-low/graph";
import { providersOf } from "@ezzo-low/sync";
import { useEffect, useId, useRef } from "react";
import { compatibleKinds } from "./connecting";

type CatalogEntry = typeof components extends ReadonlyMap<string, infer V> ? V : never;

export const CLOUD_LABEL: Record<Cloud, string> = {
  aws: "AWS",
  cloudflare: "Cloudflare",
};

/**
 * Why an enabled cloud cannot be turned off right now, or undefined when it can. A cloud with components on the canvas
 * stays on until they are removed, and at least one cloud must stay on so SST has a state home and provider.
 */
export function cloudLockReason(
  graph: Pick<Graph, "app" | "nodes">,
  cloud: Cloud,
): string | undefined {
  const active = cloudsOf(graph);
  if (!active.includes(cloud)) return undefined;
  const label = CLOUD_LABEL[cloud];
  const onCanvas = graph.nodes.filter((n) => nodeCloud(n.kind) === cloud);
  if (onCanvas.length === 1) {
    return `Cannot turn off ${label} while ${onCanvas[0]!.name} is on the canvas. Remove it first.`;
  }
  if (onCanvas.length === 2) {
    return `Cannot turn off ${label} while ${onCanvas[0]!.name} and ${onCanvas[1]!.name} are on the canvas. Remove them first.`;
  }
  if (onCanvas.length > 2) {
    return `Cannot turn off ${label} while ${onCanvas[0]!.name}, ${onCanvas[1]!.name} and ${onCanvas.length - 2} more are on the canvas. Remove them first.`;
  }
  if (active.length <= 1) {
    const other = CLOUD_LABEL[cloud === "aws" ? "cloudflare" : "aws"];
    return `At least one cloud must stay on. Turn ${other} on first.`;
  }
  return undefined;
}

/**
 * Turns a cloud on or off on `graph`. Turning off the cloud that holds `home` moves `home` to the remaining cloud;
 * turning a second cloud on keeps `home` where it already is when components exist on the canvas, and defaults to AWS
 * on an empty canvas.
 */
export function toggleCloud(
  graph: Graph,
  cloud: Cloud,
): { ok: true; graph: Graph } | { ok: false; reason: string } {
  const active = cloudsOf(graph);
  if (active.includes(cloud)) {
    const reason = cloudLockReason(graph, cloud);
    if (reason) return { ok: false, reason };
    const nextClouds = ALL_CLOUDS.filter((c) => active.includes(c) && c !== cloud);
    const nextHome: Cloud = nextClouds.includes("aws") ? "aws" : "cloudflare";
    return {
      ok: true,
      graph: { ...graph, app: { ...graph.app, clouds: nextClouds, home: nextHome } },
    };
  }
  const nextClouds = ALL_CLOUDS.filter((c) => active.includes(c) || c === cloud);
  const nextHome: Cloud =
    graph.nodes.length > 0 && nextClouds.includes(graph.app.home)
      ? graph.app.home
      : nextClouds.includes("aws")
        ? "aws"
        : "cloudflare";
  return {
    ok: true,
    graph: { ...graph, app: { ...graph.app, clouds: nextClouds, home: nextHome } },
  };
}

/** Whether a Pulumi registry provider is available under the stack's enabled clouds. */
export function isProviderEnabled(provider: string, clouds: readonly Cloud[]): boolean {
  if (provider === "aws" || provider === "cloudflare") return clouds.includes(provider);
  return true;
}

/**
 * The component palette filtered to the stack's enabled clouds. Disabled clouds have no group in `groups` and are left
 * out of `allowedKinds` (used for connection drop choices and compatibility counts).
 */
export function paletteForClouds(
  entries: ReadonlyMap<string, CatalogEntry>,
  clouds: readonly Cloud[],
  query: string,
  compatible: ((kinds: string[]) => string[]) | undefined,
  selNode: Node | undefined,
): {
  groups: { cloud: Cloud; items: CatalogEntry[] }[];
  allowedKinds: string[];
  fitting: number;
} {
  const allowedEntries = [...entries.values()].filter((e) => clouds.includes(ns(e.kind) as Cloud));
  const allowedKinds = allowedEntries.map((e) => e.kind);
  const q = query.trim().toLowerCase();
  const named = allowedEntries.filter((e) => !q || e.kind.toLowerCase().includes(q));
  const keep = new Set(
    compatible ? compatible(named.map((e) => e.kind)) : named.map((e) => e.kind),
  );
  const list = named.filter((e) => keep.has(e.kind));
  return {
    groups: clouds.map((cloud) => ({
      cloud,
      items: list.filter((e) => ns(e.kind) === cloud),
    })),
    allowedKinds,
    fitting: selNode ? compatibleKinds(selNode, allowedKinds).length : 0,
  };
}

/** Text and tooltip of the header pill showing which clouds (and extra providers) the stack uses. */
export function cloudPillOf(graph: Graph): { text: string; title: string } {
  const providers = providersOf(graph);
  const names = providers.map((p) => PROVIDER_REGISTRY[p].label);
  const listText =
    names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const stateLabel = CLOUD_LABEL[graph.app.home === "cloudflare" ? "cloudflare" : "aws"];
  return {
    text: names.join(" + "),
    title: `This stack uses ${listText}. SST keeps its state in ${stateLabel}.`,
  };
}

export function CloudPill({ graph }: { graph: Graph }) {
  const pill = cloudPillOf(graph);
  return (
    <span className="pill cloud-pill" title={pill.title}>
      {pill.text}
    </span>
  );
}

export function CloudsControl({
  graph,
  disabled = false,
  onChange,
  onRefuse,
}: {
  graph: Graph;
  disabled?: boolean;
  onChange: (next: Graph) => void;
  onRefuse?: (reason: string) => void;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const baseId = useId();
  const active = cloudsOf(graph);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as globalThis.Node)) {
        ref.current.open = false;
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && ref.current?.open) ref.current.open = false;
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <details ref={ref} className="clouds-menu">
      <summary title="Choose which clouds are available on this stack">Clouds</summary>
      <fieldset className="clouds-panel">
        <legend className="sr-only">Clouds</legend>
        {ALL_CLOUDS.map((cloud) => {
          const on = active.includes(cloud);
          const reason = on ? cloudLockReason(graph, cloud) : undefined;
          const locked = disabled || !!reason;
          const reasonId = `${baseId}-${cloud}`;
          return (
            <label key={cloud} className={`clouds-option${locked ? " off" : ""}`}>
              <input
                type="checkbox"
                aria-label={CLOUD_LABEL[cloud]}
                aria-describedby={reason ? reasonId : undefined}
                checked={on}
                disabled={disabled}
                aria-disabled={locked || undefined}
                onChange={() => {
                  if (disabled) return;
                  const res = toggleCloud(graph, cloud);
                  if (res.ok) onChange(res.graph);
                  else onRefuse?.(res.reason);
                }}
              />
              <span className="clouds-body">
                <span className="clouds-name">
                  <span className={`dot ${cloud}`} />
                  {CLOUD_LABEL[cloud]}
                </span>
                {reason && (
                  <small id={reasonId} className="cloud-why">
                    {reason}
                  </small>
                )}
              </span>
            </label>
          );
        })}
        <div className="clouds-foot">
          State in {CLOUD_LABEL[graph.app.home === "cloudflare" ? "cloudflare" : "aws"]}. Moving
          state after a deploy orphans existing resources.
        </div>
      </fieldset>
    </details>
  );
}
