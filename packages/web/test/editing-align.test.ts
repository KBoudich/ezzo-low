import { describe, expect, test } from "bun:test";
import { alignBoxes, type Box, distributeBoxes } from "../src/editing/align";

const box = (id: string, x: number, y: number, w = 100, h = 80): Box => ({ id, x, y, w, h });

const apply = (boxes: Box[], moves: Map<string, { x: number; y: number }>): Box[] =>
  boxes.map((b) => {
    const p = moves.get(b.id);
    return p ? { ...b, x: p.x, y: p.y } : b;
  });

describe("alignBoxes", () => {
  const sample: Box[] = [
    box("a", 10, 20, 100, 60), // right 110, bottom 80
    box("b", 50, 100, 200, 40), // right 250, bottom 140
    box("c", 200, 180, 100, 120), // right 300, bottom 300
  ];
  // Bounding box: x in [10, 300] (centerX = 155), y in [20, 300] (middleY = 160).

  test("left aligns to minimum x and omits already-aligned boxes", () => {
    const moves = alignBoxes(sample, "left");
    expect(moves.has("a")).toBe(false);
    expect(moves.get("b")).toEqual({ x: 10, y: 100 });
    expect(moves.get("c")).toEqual({ x: 10, y: 180 });
    expect(moves.size).toBe(2);
    // Idempotent on second pass.
    expect(alignBoxes(apply(sample, moves), "left").size).toBe(0);
  });

  test("centerX aligns horizontal centres to the selection centre", () => {
    const moves = alignBoxes(sample, "centerX");
    expect(moves.get("a")).toEqual({ x: 105, y: 20 }); // 155 - 50
    expect(moves.get("b")).toEqual({ x: 55, y: 100 }); // 155 - 100
    expect(moves.get("c")).toEqual({ x: 105, y: 180 }); // 155 - 50
    expect(alignBoxes(apply(sample, moves), "centerX").size).toBe(0);
  });

  test("right aligns right edges to maximum right and omits already-aligned boxes", () => {
    const moves = alignBoxes(sample, "right");
    expect(moves.get("a")).toEqual({ x: 200, y: 20 });
    expect(moves.get("b")).toEqual({ x: 100, y: 100 });
    expect(moves.has("c")).toBe(false);
    expect(alignBoxes(apply(sample, moves), "right").size).toBe(0);
  });

  test("top aligns to minimum y and omits already-aligned boxes", () => {
    const moves = alignBoxes(sample, "top");
    expect(moves.has("a")).toBe(false);
    expect(moves.get("b")).toEqual({ x: 50, y: 20 });
    expect(moves.get("c")).toEqual({ x: 200, y: 20 });
    expect(alignBoxes(apply(sample, moves), "top").size).toBe(0);
  });

  test("middleY aligns vertical centres to the selection middle", () => {
    const moves = alignBoxes(sample, "middleY");
    expect(moves.get("a")).toEqual({ x: 10, y: 130 }); // 160 - 30
    expect(moves.get("b")).toEqual({ x: 50, y: 140 }); // 160 - 20
    expect(moves.get("c")).toEqual({ x: 200, y: 100 }); // 160 - 60
    expect(alignBoxes(apply(sample, moves), "middleY").size).toBe(0);
  });

  test("bottom aligns bottom edges to maximum bottom and omits already-aligned boxes", () => {
    const moves = alignBoxes(sample, "bottom");
    expect(moves.get("a")).toEqual({ x: 10, y: 240 });
    expect(moves.get("b")).toEqual({ x: 50, y: 260 });
    expect(moves.has("c")).toBe(false);
    expect(alignBoxes(apply(sample, moves), "bottom").size).toBe(0);
  });

  test("0, 1, and 2 boxes behave cleanly", () => {
    const modes = ["left", "centerX", "right", "top", "middleY", "bottom"] as const;
    for (const mode of modes) {
      expect(alignBoxes([], mode).size).toBe(0);
      expect(alignBoxes([box("only", 40, 60)], mode).size).toBe(0);
    }
    const two = [box("a", 0, 0, 100, 50), box("b", 100, 50, 100, 50)];
    expect(alignBoxes(two, "left")).toEqual(new Map([["b", { x: 0, y: 50 }]]));
    expect(alignBoxes(two, "bottom")).toEqual(new Map([["a", { x: 0, y: 50 }]]));
  });

  test("handles negative coordinates, non-finite values, and does not mutate input", () => {
    const neg = [box("a", -200, -100, 50, 40), box("b", -50, 20, 50, 40)];
    const before = JSON.stringify(neg);
    expect(alignBoxes(neg, "left")).toEqual(new Map([["b", { x: -200, y: 20 }]]));
    expect(alignBoxes(neg, "centerX")).toEqual(
      new Map([
        ["a", { x: -125, y: -100 }],
        ["b", { x: -125, y: 20 }],
      ]),
    );
    expect(JSON.stringify(neg)).toBe(before);

    // Odd non-finite boxes are ignored without throwing.
    const odd = [box("bad", Number.NaN, 0), box("a", 0, 0), box("b", 20, 0)];
    expect(alignBoxes(odd, "left")).toEqual(new Map([["b", { x: 0, y: 0 }]]));
  });
});

describe("distributeBoxes", () => {
  test("fewer than 3 boxes returns an empty map on both axes", () => {
    for (const axis of ["horizontal", "vertical"] as const) {
      expect(distributeBoxes([], axis).size).toBe(0);
      expect(distributeBoxes([box("a", 0, 0)], axis).size).toBe(0);
      expect(distributeBoxes([box("a", 0, 0), box("b", 300, 300)], axis).size).toBe(0);
    }
  });

  test("horizontal creates equal gaps and keeps outermost boxes fixed", () => {
    // a: [0, 100], b: [120, 170] (w=50), c: [300, 380] (w=80)
    // Total inner span = 300 - 100 = 200; inner width = 50; 2 gaps of 75 -> b moves to 175.
    const boxes = [box("c", 300, 10, 80, 40), box("a", 0, 5, 100, 40), box("b", 120, 20, 50, 40)];
    const moves = distributeBoxes(boxes, "horizontal");
    expect(moves).toEqual(new Map([["b", { x: 175, y: 20 }]]));
    expect(moves.has("a")).toBe(false);
    expect(moves.has("c")).toBe(false);
    // Already evenly spaced: nothing moves.
    expect(distributeBoxes(apply(boxes, moves), "horizontal").size).toBe(0);
  });

  test("vertical creates equal gaps across 4 differently sized boxes", () => {
    // a: [0, 20], b: [25, 65] (h=40), c: [70, 90] (h=20), d: [200, 260]
    // Space between a.bottom (20) and d.top (200) is 180; inner heights = 60; 3 gaps of 40.
    // b -> 20 + 40 = 60 (ends 100); c -> 100 + 40 = 140 (ends 160); gap to d = 200 - 160 = 40.
    const boxes = [
      box("d", 10, 200, 80, 60),
      box("b", 20, 25, 80, 40),
      box("a", 30, 0, 80, 20),
      box("c", 40, 70, 80, 20),
    ];
    const moves = distributeBoxes(boxes, "vertical");
    expect(moves).toEqual(
      new Map([
        ["b", { x: 20, y: 60 }],
        ["c", { x: 40, y: 140 }],
      ]),
    );
    expect(distributeBoxes(apply(boxes, moves), "vertical").size).toBe(0);
  });

  test("tie-breaking is deterministic by id regardless of input order", () => {
    // Three boxes share x = 0; id order is a, b, c so a stays first, c stays last, b goes between.
    const b1 = [box("c", 0, 0, 40, 40), box("a", 0, 10, 40, 40), box("b", 0, 20, 40, 40)];
    const b2 = [box("b", 0, 20, 40, 40), box("c", 0, 0, 40, 40), box("a", 0, 10, 40, 40)];
    const m1 = distributeBoxes(b1, "horizontal");
    const m2 = distributeBoxes(b2, "horizontal");
    expect(m1).toEqual(m2);
    // Outermost are a and c (both at x=0); gap = (0 - 40 - 40) / 2 = -40 -> b stays at 0 (no move).
    expect(m1.size).toBe(0);

    // Two tied at x = 0 plus a third at x = 200: a (first by id) stays at 0, b moves between a and c.
    const tied1 = [box("b", 0, 10, 40, 40), box("a", 0, 20, 40, 40), box("c", 200, 30, 40, 40)];
    const tied2 = [box("a", 0, 20, 40, 40), box("c", 200, 30, 40, 40), box("b", 0, 10, 40, 40)];
    // gap = (200 - 40 - 40) / 2 = 60 -> b moves to 40 + 60 = 100.
    expect(distributeBoxes(tied1, "horizontal")).toEqual(new Map([["b", { x: 100, y: 10 }]]));
    expect(distributeBoxes(tied2, "horizontal")).toEqual(new Map([["b", { x: 100, y: 10 }]]));
  });

  test("handles overlapping boxes (negative gaps) and negative coordinates without throwing", () => {
    const crowded = [box("a", -100, 0, 80, 40), box("b", -90, 0, 80, 40), box("c", -60, 0, 80, 40)];
    // firstEnd = -20, last.x = -60, innerSize = 80 -> gap = (-60 - (-20) - 80) / 2 = -60 -> b.x = -80.
    expect(distributeBoxes(crowded, "horizontal")).toEqual(new Map([["b", { x: -80, y: 0 }]]));
  });
});
