import { label } from "@ezzo-low/catalog";
import { useEffect, useRef, useState } from "react";
import type { Choice } from "./connecting";

/**
 * The short list that opens where a connection drag was let go on empty canvas: only components the connection could be
 * made to (see `connectChoices`). Arrow keys and Enter choose, Escape or a click elsewhere closes it with no change.
 */
export function DropPicker({
  x,
  y,
  from,
  choices,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  /** The component the drag started on, for the list's name. */
  from: string;
  choices: Choice[];
  onPick: (choice: Choice) => void;
  onClose: () => void;
}) {
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const onKey = (e: React.KeyboardEvent) => {
    const last = choices.length - 1;
    if (e.key === "ArrowDown") setActive((i) => Math.min(i + 1, last));
    else if (e.key === "ArrowUp") setActive((i) => Math.max(i - 1, 0));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(last);
    else if (e.key === "Enter" && choices[active]) onPick(choices[active]);
    else if (e.key === "Escape") onClose();
    else return;
    e.preventDefault();
  };
  // Keep it on screen: it opens at the pointer, which may be near an edge.
  const left = Math.max(8, Math.min(x, window.innerWidth - 286));
  const top = Math.max(8, Math.min(y, window.innerHeight - 280));
  return (
    <div
      ref={box}
      className="drop-picker"
      role="listbox"
      tabIndex={0}
      aria-label={`Add a component connected to ${from}`}
      aria-activedescendant={`drop-choice-${active}`}
      style={{ left, top }}
      onKeyDown={onKey}
      onBlur={onClose}
    >
      <div className="drop-picker-title">Add and connect to {from}</div>
      {choices.map((c, i) => (
        <div
          key={c.kind}
          id={`drop-choice-${i}`}
          role="option"
          tabIndex={-1}
          aria-selected={i === active}
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(c);
          }}
        >
          {label(c.kind)} <small>{c.text}</small>
        </div>
      ))}
    </div>
  );
}
