import type { Box, Point } from "./align";

export type { Box, Point };

/** A guide line to draw across aligned boxes: vertical for `axis: "x"`, horizontal for `axis: "y"`. */
export type GuideLine = { axis: "x" | "y"; at: number; from: number; to: number };

export type AlignmentGuidesResult = { snapped: Point; lines: GuideLine[] };

const EPS = 1e-9;

const cleanZero = (n: number): number => (n === 0 ? 0 : n);

const isValidBox = (b: Box): boolean =>
  Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.w) && Number.isFinite(b.h);

/**
 * Snaps a point to the nearest multiple of `grid` on each axis.
 * Non-positive or non-finite grid sizes leave the point unchanged.
 */
export function snapToGrid(p: Point, grid: number): Point {
  if (!Number.isFinite(grid) || grid <= 0) {
    return { x: cleanZero(p.x), y: cleanZero(p.y) };
  }
  const snap = (v: number) => (Number.isFinite(v) ? cleanZero(Math.round(v / grid) * grid) : v);
  return { x: snap(p.x), y: snap(p.y) };
}

type NormBox = { id: string; x: number; y: number; w: number; h: number };

type Match = {
  dist: number;
  movingIdx: number;
  otherIdx: number;
  at: number;
  movingOffset: number;
  otherId: string;
};

const anchorsOf = (start: number, size: number): [number, number, number] => [
  start,
  start + size / 2,
  start + size,
];

function bestAxisMatch(
  movingStart: number,
  movingSize: number,
  others: NormBox[],
  axis: "x" | "y",
  threshold: number,
): Match | undefined {
  const movingOffsets: [number, number, number] = [0, movingSize / 2, movingSize];
  let best: Match | undefined;

  for (const other of others) {
    const otherAnchors = axis === "x" ? anchorsOf(other.x, other.w) : anchorsOf(other.y, other.h);
    for (let mi = 0; mi < 3; mi++) {
      const mOffset = movingOffsets[mi]!;
      const mVal = movingStart + mOffset;
      for (let oi = 0; oi < 3; oi++) {
        const at = otherAnchors[oi]!;
        const dist = Math.abs(at - mVal);
        if (dist > threshold + EPS) continue;
        const candidate: Match = {
          dist,
          movingIdx: mi,
          otherIdx: oi,
          at,
          movingOffset: mOffset,
          otherId: other.id,
        };
        if (!best || isBetterMatch(candidate, best)) best = candidate;
      }
    }
  }
  return best;
}

/** Deterministic total order for ties: nearest distance, then left/top-first anchors, then position and id. */
function isBetterMatch(a: Match, b: Match): boolean {
  if (Math.abs(a.dist - b.dist) > EPS) return a.dist < b.dist;
  if (a.movingIdx !== b.movingIdx) return a.movingIdx < b.movingIdx;
  if (a.otherIdx !== b.otherIdx) return a.otherIdx < b.otherIdx;
  if (Math.abs(a.at - b.at) > EPS) return a.at < b.at;
  return a.otherId.localeCompare(b.otherId) < 0;
}

/**
 * Snaps `moving`'s left/centre/right and top/middle/bottom anchors to the nearest matching anchor
 * among `others` within `threshold`, and returns the guide lines spanning all involved boxes.
 * Any box in `others` sharing `moving.id` is ignored so a box never snaps to itself.
 */
export function alignmentGuides(
  moving: Box,
  others: Box[],
  threshold: number,
): AlignmentGuidesResult {
  const unchanged: AlignmentGuidesResult = {
    snapped: { x: cleanZero(moving.x), y: cleanZero(moving.y) },
    lines: [],
  };
  if (!isValidBox(moving) || !Number.isFinite(threshold) || threshold < 0) return unchanged;

  const movingW = Math.max(0, moving.w);
  const movingH = Math.max(0, moving.h);
  const candidates: NormBox[] = others
    .filter((o) => o.id !== moving.id && isValidBox(o))
    .map((o) => ({ id: o.id, x: o.x, y: o.y, w: Math.max(0, o.w), h: Math.max(0, o.h) }));

  if (candidates.length === 0) return unchanged;

  const bestX = bestAxisMatch(moving.x, movingW, candidates, "x", threshold);
  const bestY = bestAxisMatch(moving.y, movingH, candidates, "y", threshold);

  const snappedX = bestX ? cleanZero(bestX.at - bestX.movingOffset) : cleanZero(moving.x);
  const snappedY = bestY ? cleanZero(bestY.at - bestY.movingOffset) : cleanZero(moving.y);

  // Compute guide spans from the snapped box so intersecting x and y guides meet at the snapped corners.
  const lines: GuideLine[] = [];
  if (bestX) {
    let from = snappedY;
    let to = snappedY + movingH;
    for (const o of candidates) {
      if (anchorsOf(o.x, o.w).some((a) => Math.abs(a - bestX.at) <= EPS)) {
        from = Math.min(from, o.y);
        to = Math.max(to, o.y + o.h);
      }
    }
    lines.push({ axis: "x", at: cleanZero(bestX.at), from: cleanZero(from), to: cleanZero(to) });
  }
  if (bestY) {
    let from = snappedX;
    let to = snappedX + movingW;
    for (const o of candidates) {
      if (anchorsOf(o.y, o.h).some((a) => Math.abs(a - bestY.at) <= EPS)) {
        from = Math.min(from, o.x);
        to = Math.max(to, o.x + o.w);
      }
    }
    lines.push({ axis: "y", at: cleanZero(bestY.at), from: cleanZero(from), to: cleanZero(to) });
  }

  return { snapped: { x: snappedX, y: snappedY }, lines };
}
