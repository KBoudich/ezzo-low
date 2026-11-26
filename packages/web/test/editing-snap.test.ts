import { describe, expect, test } from "bun:test";
import { alignmentGuides, type Box, snapToGrid } from "../src/editing/snap";

const box = (id: string, x: number, y: number, w = 100, h = 80): Box => ({ id, x, y, w, h });

describe("snapToGrid", () => {
  test("snaps positive and negative coordinates cleanly and avoids -0", () => {
    expect(snapToGrid({ x: 14, y: 26 }, 20)).toEqual({ x: 20, y: 20 });
    expect(snapToGrid({ x: -13, y: -17 }, 10)).toEqual({ x: -10, y: -20 });
    expect(snapToGrid({ x: -15, y: -5 }, 10)).toEqual({ x: -10, y: 0 });
    const zero = snapToGrid({ x: -0.4, y: -0.1 }, 10);
    expect(Object.is(zero.x, 0)).toBe(true);
    expect(Object.is(zero.y, 0)).toBe(true);
  });

  test("handles grid size of 1 including negative decimals", () => {
    expect(snapToGrid({ x: 3.4, y: 3.6 }, 1)).toEqual({ x: 3, y: 4 });
    expect(snapToGrid({ x: -3.4, y: -3.6 }, 1)).toEqual({ x: -3, y: -4 });
    expect(snapToGrid({ x: -0.2, y: 0.2 }, 1)).toEqual({ x: 0, y: 0 });
  });

  test("non-positive or non-finite grid returns coordinates unchanged", () => {
    expect(snapToGrid({ x: 12.3, y: -4.7 }, 0)).toEqual({ x: 12.3, y: -4.7 });
    expect(snapToGrid({ x: 12.3, y: -4.7 }, -10)).toEqual({ x: 12.3, y: -4.7 });
    expect(snapToGrid({ x: 12.3, y: -4.7 }, Number.NaN)).toEqual({ x: 12.3, y: -4.7 });
  });
});

describe("alignmentGuides", () => {
  test("snaps at the exact threshold and does not snap beyond the threshold", () => {
    const other = box("a", 100, 0, 100, 80);

    // Distance = 5, threshold = 5 -> snaps left-to-left.
    const atThreshold = alignmentGuides(box("m", 105, 200, 100, 80), [other], 5);
    expect(atThreshold.snapped).toEqual({ x: 100, y: 200 });
    expect(atThreshold.lines).toEqual([{ axis: "x", at: 100, from: 0, to: 280 }]);

    // Distance = 5.1, threshold = 5 -> no match.
    const beyond = alignmentGuides(box("m", 105.1, 200, 100, 80), [other], 5);
    expect(beyond.snapped).toEqual({ x: 105.1, y: 200 });
    expect(beyond.lines).toEqual([]);

    // Threshold = 0 matches only exact alignment.
    const exact = alignmentGuides(box("m", 100, 200, 100, 80), [other], 0);
    expect(exact.snapped).toEqual({ x: 100, y: 200 });
    expect(exact.lines).toEqual([{ axis: "x", at: 100, from: 0, to: 280 }]);
  });

  test("snaps centre-to-centre, right-to-left, and both axes simultaneously", () => {
    const topTarget = box("top", 0, 0, 200, 60); // centreX = 100, bottom = 60
    const sideTarget = box("side", 400, 196, 80, 100); // top = 196, middleY = 246, bottom = 296
    // moving: centreX = 53 + 50 = 103 (dist 3 from 100); middleY = 200 + 50 = 250 (dist 4 from 246).
    const moving = box("m", 53, 200, 100, 100);
    const res = alignmentGuides(moving, [topTarget, sideTarget], 5);

    expect(res.snapped).toEqual({ x: 50, y: 196 });
    expect(res.lines).toEqual([
      // Vertical line spans topTarget (y=0..60) down to snapped moving (y=196..296).
      { axis: "x", at: 100, from: 0, to: 296 },
      // Horizontal line spans snapped moving (x=50..150) across to sideTarget (x=400..480).
      { axis: "y", at: 196, from: 50, to: 480 },
    ]);

    // Right edge snapping to another box's left edge.
    const rightToLeft = alignmentGuides(
      box("m", 97, 300, 100, 40), // right = 197
      [box("r", 200, 0, 60, 40)], // left = 200
      5,
    );
    expect(rightToLeft.snapped).toEqual({ x: 100, y: 300 });
    expect(rightToLeft.lines).toEqual([{ axis: "x", at: 200, from: 0, to: 340 }]);
  });

  test("picks the nearest match per axis and spans all boxes participating on the winning guide", () => {
    const far = box("far", 96, 0, 100, 50); // dist 4
    const near1 = box("near1", 102, 40, 100, 50); // dist 2, left = 102
    const near2 = box("near2", 2, 400, 100, 60); // right = 102! also involved on x = 102
    const unrelated = box("u", 500, 900, 50, 50);
    const moving = box("m", 100, 200, 80, 60);

    const res = alignmentGuides(moving, [far, near1, near2, unrelated], 5);
    expect(res.snapped).toEqual({ x: 102, y: 200 });
    expect(res.lines).toEqual([{ axis: "x", at: 102, from: 40, to: 460 }]);
  });

  test("breaks distance ties deterministically regardless of others order", () => {
    const left = box("b", 97, 0, 80, 60); // dist 3, left = 97
    const right = box("a", 103, 0, 80, 60); // dist 3, left = 103
    const moving = box("m", 100, 200, 80, 60);

    const r1 = alignmentGuides(moving, [left, right], 5);
    const r2 = alignmentGuides(moving, [right, left], 5);
    expect(r1).toEqual(r2);
    expect(r1.snapped).toEqual({ x: 97, y: 200 });
    expect(r1.lines).toEqual([{ axis: "x", at: 97, from: 0, to: 260 }]);
  });

  test("ignores itself in others and handles empty or odd inputs without throwing", () => {
    const moving = box("m", 100, 200, 100, 80);
    expect(alignmentGuides(moving, [], 5)).toEqual({ snapped: { x: 100, y: 200 }, lines: [] });
    expect(alignmentGuides(moving, [moving], 5)).toEqual({
      snapped: { x: 100, y: 200 },
      lines: [],
    });
    expect(alignmentGuides(moving, [box("a", 100, 0)], -1)).toEqual({
      snapped: { x: 100, y: 200 },
      lines: [],
    });
    expect(alignmentGuides(moving, [box("bad", Number.NaN, 0)], 5)).toEqual({
      snapped: { x: 100, y: 200 },
      lines: [],
    });
  });
});
