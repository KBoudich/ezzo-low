import type { CSSProperties } from "react";

export function Skeleton({
  width,
  height = 14,
  radius = 6,
  style,
  className,
}: {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
  style?: CSSProperties;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={className ? `skel ${className}` : "skel"}
      style={{ width, height, borderRadius: radius, ...style }}
    />
  );
}

/** Matches the StackList rows while stacks are fetched. */
export function StackListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skel-stack-list" role="status" aria-label="Loading stacks">
      {Array.from({ length: rows }, (_, i) => i + 1).map((n) => (
        <div key={`skel-row-${n}`} className="skel-stack-row">
          <div className="skel-stack-meta">
            <Skeleton width={`${42 + (((n - 1) * 17) % 28)}%`} height={15} />
            <Skeleton width={`${26 + (((n - 1) * 13) % 22)}%`} height={11} />
          </div>
          <Skeleton width={64} height={28} radius={6} />
        </div>
      ))}
    </div>
  );
}

/** Matches the 3-column Designer workspace while a stack loads. */
export function DesignerSkeleton() {
  return (
    <div className="app skel-designer" role="status" aria-label="Loading stack workspace">
      <header>
        <Skeleton width={68} height={26} />
        <Skeleton width={180} height={18} />
        <Skeleton width={74} height={20} radius={99} />
        <Skeleton width={96} height={26} />
        <span style={{ marginLeft: "auto", display: "inline-flex", gap: 8 }}>
          <Skeleton width={120} height={16} />
          <Skeleton width={64} height={26} />
        </span>
      </header>
      <aside className="palette">
        <div className="palette-head">
          <Skeleton width="100%" height={30} radius={7} />
        </div>
        <div className="palette-body" style={{ display: "grid", gap: 10 }}>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => (
            <Skeleton key={`skel-pal-${n}`} width={`${62 + (((n - 1) * 11) % 30)}%`} height={20} />
          ))}
        </div>
      </aside>
      <main className="canvas skel-canvas">
        <div className="skel-canvas-nodes">
          <Skeleton width={170} height={64} radius={8} />
          <Skeleton width={180} height={64} radius={8} />
          <Skeleton width={160} height={64} radius={8} />
        </div>
      </main>
      <aside className="side">
        <div className="top" style={{ padding: 14, gap: 10 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <Skeleton width={72} height={24} />
            <Skeleton width={64} height={24} />
            <Skeleton width={76} height={24} />
          </div>
          <Skeleton width="78%" height={16} />
          <Skeleton width="100%" height={32} />
          <Skeleton width="92%" height={32} />
          <Skeleton width="66%" height={14} />
        </div>
        <div className="codepane" style={{ padding: 14, gap: 8 }}>
          <Skeleton width="44%" height={12} className="skel-dark" />
          <Skeleton width="88%" height={12} className="skel-dark" />
          <Skeleton width="72%" height={12} className="skel-dark" />
          <Skeleton width="81%" height={12} className="skel-dark" />
          <Skeleton width="58%" height={12} className="skel-dark" />
        </div>
      </aside>
    </div>
  );
}

/** Matches a lazy-loaded full-height panel (CloudPreview, DevStage, Workbench). */
export function PanelSkeleton({ label = "Loading panel…" }: { label?: string }) {
  return (
    <div className="skel-panel" role="status" aria-label={label}>
      <div className="skel-panel-head">
        <Skeleton width={140} height={18} />
        <Skeleton width={88} height={24} radius={99} />
      </div>
      <div className="skel-panel-body">
        <Skeleton width="64%" height={14} />
        <Skeleton width="100%" height={76} radius={8} />
        <Skeleton width="100%" height={76} radius={8} />
        <Skeleton width="48%" height={32} />
      </div>
    </div>
  );
}
