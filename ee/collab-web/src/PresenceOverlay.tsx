import type { PeerPresence } from "@ezzo-low/collab/protocol";

const FALLBACK_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2"];

function colorForPeer(peer: PeerPresence): string {
  return peer.color ?? FALLBACK_COLORS[Math.abs(peer.clientId) % FALLBACK_COLORS.length]!;
}

/**
 * Renders live remote peer cursors and name pills inside React Flow's `<ViewportPortal>`
 * (in flow coordinates so zoom/pan stays aligned).
 */
export function MultiplayerCursors({ peers }: { peers: PeerPresence[] }) {
  return (
    <>
      {peers.map((peer) => {
        if (!peer.cursor) return null;
        const color = colorForPeer(peer);
        const label = peer.name ?? `Peer ${peer.clientId}`;
        return (
          <div
            key={peer.clientId}
            className="ee-remote-cursor"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              transform: `translate3d(${peer.cursor.x}px, ${peer.cursor.y}px, 0)`,
              transition: "transform 80ms linear",
              pointerEvents: "none",
              zIndex: 50,
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill={color}
              aria-hidden="true"
              style={{ display: "block", filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.35))" }}
            >
              <path d="M1 1l5 13 2.2-4.8L13 7 1 1z" />
            </svg>
            <span
              style={{
                display: "inline-block",
                marginLeft: "10px",
                marginTop: "-2px",
                padding: "1px 6px",
                borderRadius: "999px",
                background: color,
                color: "#fff",
                fontSize: "11px",
                fontWeight: 600,
                whiteSpace: "nowrap",
              }}
            >
              {label}
            </span>
          </div>
        );
      })}
    </>
  );
}

/**
 * Renders active collaborator avatar pills inside `<header>`, with click-to-follow viewport support.
 */
export function PresenceAvatars({
  peers,
  connectionStatus,
  onFollowPeer,
}: {
  peers: PeerPresence[];
  connectionStatus: "connecting" | "connected" | "disconnected";
  onFollowPeer?: (peer: PeerPresence) => void;
}) {
  return (
    <section
      className="ee-presence-bar"
      style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
      aria-label="Active collaborators"
    >
      <span
        className="pill"
        title={`Multiplayer room: ${connectionStatus}`}
        style={{
          fontSize: "11px",
          opacity: connectionStatus === "connected" ? 1 : 0.65,
        }}
      >
        {connectionStatus === "connected" ? "Live" : connectionStatus}
      </span>
      {peers.map((peer) => {
        const color = colorForPeer(peer);
        const initials = (peer.name ?? "?")
          .split(/\s+/)
          .map((p) => p[0]?.toUpperCase() ?? "")
          .join("")
          .slice(0, 2);
        return (
          <button
            key={peer.clientId}
            type="button"
            title={`Follow ${peer.name ?? "collaborator"}`}
            onClick={() => onFollowPeer?.(peer)}
            style={{
              width: "24px",
              height: "24px",
              borderRadius: "999px",
              border: "2px solid var(--bg, #fff)",
              background: color,
              color: "#fff",
              fontSize: "10px",
              fontWeight: 700,
              cursor: onFollowPeer ? "pointer" : "default",
              padding: 0,
            }}
          >
            {initials || "?"}
          </button>
        );
      })}
    </section>
  );
}
