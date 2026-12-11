import type { Graph } from "@ezzo-low/graph";
import { useEffect, useId, useState } from "react";
import { legendFor } from "./annotation";

/**
 * What the colours and lines on this canvas mean: only the categories and kinds of connection that are on it. The icon
 * swatches use the same tokens as the tiles, the line samples the same classes as the connections.
 */
export function LegendPanel({
  graph,
  open,
  onToggle,
}: {
  graph: Graph;
  open: boolean;
  onToggle: () => void;
}) {
  const legend = legendFor(graph);
  if (!legend.categories.length && !legend.edges.length) return null;
  const toggle = (
    <button
      type="button"
      className="legend-toggle"
      aria-expanded={open}
      title={open ? "Hide the legend" : "Show what the colours and lines mean"}
      onClick={onToggle}
    >
      <span className="legend-chevron" aria-hidden="true">
        {open ? "▾" : "▸"}
      </span>
      Legend
    </button>
  );
  if (!open) return toggle;
  return (
    <section className="legend" aria-label="Legend">
      {toggle}
      <ul>
        {legend.categories.map((c) => (
          <li key={c.category}>
            <span className={`legend-swatch cat-${c.category}`} aria-hidden="true" />
            {c.label}
          </li>
        ))}
      </ul>
      <ul>
        {legend.edges.map((e) => (
          <li key={e.kind}>
            <svg
              className={`legend-line react-flow__edge ${e.className}`}
              width="34"
              height="8"
              aria-hidden="true"
            >
              <path className="react-flow__edge-path" d="M0 4 H34" />
            </svg>
            {e.meaning}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The diagram's title, edited in the inspector when nothing is selected. Part of the picture; never code. */
export function TitleField({ title, onCommit }: { title: string; onCommit: (t: string) => void }) {
  const [text, setText] = useState(title);
  const id = useId();
  useEffect(() => setText(title), [title]);
  return (
    <div className="field stacked">
      <label htmlFor={id}>Diagram title</label>
      <input
        id={id}
        type="text"
        placeholder="Shown on the canvas and in exports"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== title && onCommit(text)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </div>
  );
}
