/** A positioned rectangle on the canvas, used by alignment and snapping helpers. */
export type Box = { id: string; x: number; y: number; w: number; h: number };

export type Point = { x: number; y: number };

export type AlignMode = "left" | "centerX" | "right" | "top" | "middleY" | "bottom";

export type DistributeAxis = "horizontal" | "vertical";

/** Ignores sub-nanopixel float drift so already-aligned boxes are not reported as moved. */
const EPS = 1e-9;

const cleanZero = (n: number): number => (n === 0 ? 0 : n);

const isValidBox = (b: Box): boolean =>
  Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.w) && Number.isFinite(b.h);

/**
 * Computes new top-left positions for boxes aligned to the selection's bounding extreme or centre.
 * Only boxes whose position actually changes are included in the returned map.
 */
export function alignBoxes(boxes: Box[], mode: AlignMode): Map<string, Point> {
  const out = new Map<string, Point>();
  const valid = boxes.filter(isValidBox);
  if (valid.length < 2) return out;

  // Clamp negative dimensions to 0 so malformed inputs cannot invert bounding extremes.
  const norm = valid.map((b) => ({ b, w: Math.max(0, b.w), h: Math.max(0, b.h) }));

  const minX = Math.min(...norm.map(({ b }) => b.x));
  const maxRight = Math.max(...norm.map(({ b, w }) => b.x + w));
  const minY = Math.min(...norm.map(({ b }) => b.y));
  const maxBottom = Math.max(...norm.map(({ b, h }) => b.y + h));
  const centerX = (minX + maxRight) / 2;
  const middleY = (minY + maxBottom) / 2;

  for (const { b, w, h } of norm) {
    let nx = b.x;
    let ny = b.y;
    switch (mode) {
      case "left":
        nx = minX;
        break;
      case "centerX":
        nx = centerX - w / 2;
        break;
      case "right":
        nx = maxRight - w;
        break;
      case "top":
        ny = minY;
        break;
      case "middleY":
        ny = middleY - h / 2;
        break;
      case "bottom":
        ny = maxBottom - h;
        break;
    }
    if (Math.abs(nx - b.x) > EPS || Math.abs(ny - b.y) > EPS) {
      out.set(b.id, { x: cleanZero(nx), y: cleanZero(ny) });
    }
  }
  return out;
}

/**
 * Spaces boxes with equal gaps along an axis while keeping the two outermost boxes fixed.
 * Fewer than 3 boxes returns an empty map; ties along the axis are broken deterministically by `id`.
 * Only boxes whose position actually changes are included in the returned map.
 */
export function distributeBoxes(boxes: Box[], axis: DistributeAxis): Map<string, Point> {
  const out = new Map<string, Point>();
  const valid = boxes.filter(isValidBox);
  if (valid.length < 3) return out;

  const horizontal = axis === "horizontal";
  const ordered = [...valid].sort((a, b) =>
    horizontal ? a.x - b.x || a.id.localeCompare(b.id) : a.y - b.y || a.id.localeCompare(b.id),
  );

  const first = ordered[0]!;
  const last = ordered[ordered.length - 1]!;
  const startOf = (b: Box) => (horizontal ? b.x : b.y);
  const sizeOf = (b: Box) => Math.max(0, horizontal ? b.w : b.h);

  const firstEnd = startOf(first) + sizeOf(first);
  let innerSize = 0;
  for (let i = 1; i < ordered.length - 1; i++) innerSize += sizeOf(ordered[i]!);

  const gap = (startOf(last) - firstEnd - innerSize) / (ordered.length - 1);

  // Accumulate from firstEnd + i * gap to avoid repeated float addition drift across many boxes.
  let seenInner = 0;
  for (let i = 1; i < ordered.length - 1; i++) {
    const b = ordered[i]!;
    const nextPos = firstEnd + i * gap + seenInner;
    seenInner += sizeOf(b);
    if (Math.abs(nextPos - startOf(b)) > EPS) {
      out.set(
        b.id,
        horizontal
          ? { x: cleanZero(nextPos), y: cleanZero(b.y) }
          : { x: cleanZero(b.x), y: cleanZero(nextPos) },
      );
    }
  }
  return out;
}
