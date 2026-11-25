import { useEffect, useId, useRef, useState } from "react";
import type { ConnectionView, ConnectOption } from "./connecting";

/** What making a connection came to, so it can be said aloud. */
export type Outcome = "made" | "detour" | "refused" | "exists";

/** What a screen reader hears after a choice. A refusal and a detour are also shown as the canvas's own message. */
export function announcement(from: string, option: ConnectOption, outcome: Outcome): string {
  switch (outcome) {
    case "made":
      return `Connected ${from} to ${option.name}: ${option.text}.${option.mark.replaces ? " It replaced the connection that was there." : ""}`;
    case "exists":
      return `${from} is already connected to ${option.name}.`;
    case "detour":
      return `${option.name} is reached through a Function. The message offers to add one.`;
    default:
      return `${from} could not be connected to ${option.name}. The message says why.`;
  }
}

const sentence = (o: ConnectOption) =>
  `${o.name} (${o.kind}, ${o.text}${o.connected ? ", already connected" : ""})`;

/**
 * The inspector's answer to "what can this connect to?": the options, what could connect to it, and what it still
 * needs, with a keyboard-reachable "Connect to…" list. Choosing makes the connection through the same function a drag
 * ends in, so the two cannot differ.
 */
export function ConnectSection({
  view,
  name,
  connectTo,
}: {
  view: ConnectionView;
  name: string;
  connectTo: (targetId: string) => Outcome;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [said, setSaid] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const options = view.outgoing;

  useEffect(() => {
    if (open) list.current?.focus();
  }, [open]);

  if (view.locked) return null;

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const choose = (o: ConnectOption) => {
    const outcome = connectTo(o.id);
    setSaid(announcement(name, o, outcome));
    close();
  };
  const onKey = (e: React.KeyboardEvent) => {
    const last = options.length - 1;
    if (e.key === "ArrowDown") setActive((i) => Math.min(i + 1, last));
    else if (e.key === "ArrowUp") setActive((i) => Math.max(i - 1, 0));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(last);
    else if (e.key === "Enter" && options[active]) choose(options[active]);
    else if (e.key === "Escape") close();
    else return;
    e.preventDefault();
  };

  return (
    <section className="connect" aria-label="Connections">
      <h4>Connections</h4>
      <div className="sr-only" role="status" aria-live="polite">
        {said}
      </div>
      <div className="connect-group">
        <span className="connect-title">Can connect to</span>
        {options.length ? (
          <ul>
            {options.map((o) => (
              <li key={o.id}>{sentence(o)}</li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing on the canvas it can connect to yet.</p>
        )}
      </div>
      {view.incoming.length > 0 && (
        <div className="connect-group">
          <span className="connect-title">Can be connected from</span>
          <ul>
            {view.incoming.map((o) => (
              <li key={o.id}>{sentence(o)}</li>
            ))}
          </ul>
        </div>
      )}
      {view.needs.length > 0 && (
        <div className="connect-group">
          <span className="connect-title">Could also connect, if added</span>
          <ul>
            {view.needs.map((n) => (
              <li key={n.kind}>
                <b>{n.kind}</b>: {n.accepts.join(" or ")}. None on the canvas yet.
              </li>
            ))}
          </ul>
        </div>
      )}
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={options.length === 0}
        onClick={() => {
          setActive(0);
          setOpen((v) => !v);
        }}
      >
        Connect to…
      </button>
      {open && (
        <div
          ref={list}
          className="connect-list"
          role="listbox"
          tabIndex={0}
          aria-label={`Connect ${name} to`}
          aria-activedescendant={`${id}-${active}`}
          onKeyDown={onKey}
          onBlur={() => setOpen(false)}
        >
          {options.map((o, i) => (
            <div
              key={o.id}
              id={`${id}-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(o);
              }}
            >
              {sentence(o)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
