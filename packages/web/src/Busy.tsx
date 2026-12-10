import { useEffect, useState } from "react";
import { formatElapsed, SHOW_ELAPSED_AFTER_MS } from "./elapsed";

/**
 * "Something is running": a pulsing dot, what it is doing, and how long it has been going. The seconds also
 * stand in for the pulse when the person has asked for reduced motion, so a long wait is never just static text.
 */
export function Busy({ label, since }: { label: string; since?: number }) {
  const [start] = useState(() => since ?? Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const ms = now - start;
  return (
    <span className="busy" role="status">
      <span className="busy-dot" aria-hidden="true" />
      {label}
      {ms >= SHOW_ELAPSED_AFTER_MS && <span className="busy-time">{formatElapsed(ms)}</span>}
    </span>
  );
}
