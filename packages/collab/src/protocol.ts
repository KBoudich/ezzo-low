/**
 * Multiplexed binary wire protocol for `ProjectRoom` WebSockets.
 *
 * Frame layout:
 * - `0x00` Yjs Sync: `[0x00, syncType, ...payload]`
 *     - `0x00` SYNC_STEP_1: state vector (`Y.encodeStateVector`)
 *     - `0x01` SYNC_STEP_2: state diff (`Y.encodeStateAsUpdate(doc, remoteStateVector)`)
 *     - `0x02` SYNC_UPDATE: incremental document update
 * - `0x01` Awareness: `[0x01, ...utf8Json(PeerPresenceMessage)]`
 * - `0x02` Governance: `[0x02, ...utf8Json(GovernanceEvent)]` (server-only; client frames dropped)
 * - `0x03` Control:    `[0x03, ...utf8Json(RoomControlEvent)]` (server-only)
 */

export const FRAME_SYNC = 0x00;
export const FRAME_AWARENESS = 0x01;
export const FRAME_GOVERNANCE = 0x02;
export const FRAME_CONTROL = 0x03;

export const SYNC_STEP_1 = 0x00;
export const SYNC_STEP_2 = 0x01;
export const SYNC_UPDATE = 0x02;

export interface PeerPresence {
  clientId: number;
  userId?: string;
  name?: string;
  color?: string;
  cursor?: { x: number; y: number } | null;
  selectedNodeIds?: string[];
  activeFile?: string | null;
  viewport?: { x: number; y: number; zoom: number } | null;
  ts: number;
}

export type AwarenessMessage =
  | { kind: "update"; state: PeerPresence }
  | { kind: "remove"; clientId: number };

export interface GovernanceEvent {
  type: string;
  payload: Record<string, unknown>;
  ts: number;
}

export type RoomControlEvent =
  | { type: "role_updated"; role: "editor" | "viewer" }
  | { type: "evicted"; reason: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeSyncFrame(syncType: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(2 + payload.byteLength));
  out[0] = FRAME_SYNC;
  out[1] = syncType;
  out.set(payload, 2);
  return out;
}

export function encodeJsonFrame(frameType: number, data: unknown): Uint8Array<ArrayBuffer> {
  const jsonBytes = encoder.encode(JSON.stringify(data));
  const out = new Uint8Array(new ArrayBuffer(1 + jsonBytes.byteLength));
  out[0] = frameType;
  out.set(jsonBytes, 1);
  return out;
}

export type DecodedFrame =
  | { type: "sync"; syncType: number; payload: Uint8Array }
  | { type: "awareness"; message: AwarenessMessage }
  | { type: "governance"; event: GovernanceEvent }
  | { type: "control"; event: RoomControlEvent }
  | { type: "unknown" };

export function decodeFrame(bytes: Uint8Array): DecodedFrame {
  if (bytes.byteLength === 0) return { type: "unknown" };
  const frameType = bytes[0];
  if (frameType === FRAME_SYNC) {
    if (bytes.byteLength < 2) return { type: "unknown" };
    return {
      type: "sync",
      syncType: bytes[1]!,
      payload: bytes.subarray(2),
    };
  }
  if (frameType === FRAME_AWARENESS) {
    try {
      const parsed = JSON.parse(decoder.decode(bytes.subarray(1))) as AwarenessMessage;
      return { type: "awareness", message: parsed };
    } catch {
      return { type: "unknown" };
    }
  }
  if (frameType === FRAME_GOVERNANCE) {
    try {
      const parsed = JSON.parse(decoder.decode(bytes.subarray(1))) as GovernanceEvent;
      return { type: "governance", event: parsed };
    } catch {
      return { type: "unknown" };
    }
  }
  if (frameType === FRAME_CONTROL) {
    try {
      const parsed = JSON.parse(decoder.decode(bytes.subarray(1))) as RoomControlEvent;
      return { type: "control", event: parsed };
    } catch {
      return { type: "unknown" };
    }
  }
  return { type: "unknown" };
}
