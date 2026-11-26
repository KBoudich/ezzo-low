import { describe, expect, test } from "bun:test";
import { actionFor, isTypingTarget, type ShortcutKeyEvent } from "../src/editing/shortcuts";

const key = (k: string, mods: Partial<Omit<ShortcutKeyEvent, "key">> = {}): ShortcutKeyEvent => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("isTypingTarget", () => {
  test("detects form inputs case-insensitively and contentEditable elements", () => {
    expect(isTypingTarget("input", false)).toBe(true);
    expect(isTypingTarget("INPUT", false)).toBe(true);
    expect(isTypingTarget("textarea", false)).toBe(true);
    expect(isTypingTarget("TEXTAREA", false)).toBe(true);
    expect(isTypingTarget("select", false)).toBe(true);
    expect(isTypingTarget("SELECT", false)).toBe(true);
    expect(isTypingTarget("div", true)).toBe(true);
    expect(isTypingTarget("", true)).toBe(true);
  });

  test("returns false for non-editable canvas and layout elements", () => {
    expect(isTypingTarget("div", false)).toBe(false);
    expect(isTypingTarget("BODY", false)).toBe(false);
    expect(isTypingTarget("svg", false)).toBe(false);
    expect(isTypingTarget("button", false)).toBe(false);
    expect(isTypingTarget("", false)).toBe(false);
  });
});

describe("actionFor", () => {
  test("maps all shortcuts on Mac (Cmd)", () => {
    expect(actionFor(key("c", { metaKey: true }), true)).toBe("copy");
    expect(actionFor(key("C", { metaKey: true }), true)).toBe("copy");
    expect(actionFor(key("v", { metaKey: true }), true)).toBe("paste");
    expect(actionFor(key("d", { metaKey: true }), true)).toBe("duplicate");
    expect(actionFor(key("a", { metaKey: true }), true)).toBe("selectAll");
    expect(actionFor(key("l", { metaKey: true, shiftKey: true }), true)).toBe("tidy");
    expect(actionFor(key("L", { metaKey: true, shiftKey: true }), true)).toBe("tidy");
    expect(actionFor(key("1", { shiftKey: true }), true)).toBe("fit");
    expect(actionFor(key("!", { shiftKey: true }), true)).toBe("fit");
    expect(actionFor(key("Escape"), true)).toBe("escape");
  });

  test("maps all shortcuts on Windows/Linux (Ctrl)", () => {
    expect(actionFor(key("c", { ctrlKey: true }), false)).toBe("copy");
    expect(actionFor(key("v", { ctrlKey: true }), false)).toBe("paste");
    expect(actionFor(key("d", { ctrlKey: true }), false)).toBe("duplicate");
    expect(actionFor(key("a", { ctrlKey: true }), false)).toBe("selectAll");
    expect(actionFor(key("l", { ctrlKey: true, shiftKey: true }), false)).toBe("tidy");
    expect(actionFor(key("L", { ctrlKey: true, shiftKey: true }), false)).toBe("tidy");
    expect(actionFor(key("1", { shiftKey: true }), false)).toBe("fit");
    expect(actionFor(key("!", { shiftKey: true }), false)).toBe("fit");
    expect(actionFor(key("Escape"), false)).toBe("escape");
  });

  test("never fires when the other platform modifier is used", () => {
    // Ctrl on Mac must never trigger any shortcut.
    expect(actionFor(key("c", { ctrlKey: true }), true)).toBeUndefined();
    expect(actionFor(key("v", { ctrlKey: true }), true)).toBeUndefined();
    expect(actionFor(key("d", { ctrlKey: true }), true)).toBeUndefined();
    expect(actionFor(key("a", { ctrlKey: true }), true)).toBeUndefined();
    expect(actionFor(key("l", { ctrlKey: true, shiftKey: true }), true)).toBeUndefined();
    expect(actionFor(key("c", { metaKey: true, ctrlKey: true }), true)).toBeUndefined();
    expect(actionFor(key("1", { ctrlKey: true, shiftKey: true }), true)).toBeUndefined();
    expect(actionFor(key("Escape", { ctrlKey: true }), true)).toBeUndefined();

    // Cmd (metaKey) on Windows/Linux must never trigger any shortcut.
    expect(actionFor(key("c", { metaKey: true }), false)).toBeUndefined();
    expect(actionFor(key("v", { metaKey: true }), false)).toBeUndefined();
    expect(actionFor(key("d", { metaKey: true }), false)).toBeUndefined();
    expect(actionFor(key("a", { metaKey: true }), false)).toBeUndefined();
    expect(actionFor(key("l", { metaKey: true, shiftKey: true }), false)).toBeUndefined();
    expect(actionFor(key("c", { ctrlKey: true, metaKey: true }), false)).toBeUndefined();
    expect(actionFor(key("1", { metaKey: true, shiftKey: true }), false)).toBeUndefined();
    expect(actionFor(key("Escape", { metaKey: true }), false)).toBeUndefined();
  });

  test("ignores alt-modified keys and mismatched shift combinations", () => {
    expect(actionFor(key("c", { metaKey: true, altKey: true }), true)).toBeUndefined();
    expect(actionFor(key("d", { ctrlKey: true, altKey: true }), false)).toBeUndefined();
    expect(
      actionFor(key("l", { metaKey: true, shiftKey: true, altKey: true }), true),
    ).toBeUndefined();
    expect(actionFor(key("1", { shiftKey: true, altKey: true }), true)).toBeUndefined();
    expect(actionFor(key("Escape", { altKey: true }), false)).toBeUndefined();

    // Extra or missing Shift rejects non-matching shortcuts.
    expect(actionFor(key("c", { metaKey: true, shiftKey: true }), true)).toBeUndefined();
    expect(actionFor(key("l", { metaKey: true }), true)).toBeUndefined();
    expect(actionFor(key("1"), true)).toBeUndefined();
    expect(actionFor(key("!"), false)).toBeUndefined();
    expect(actionFor(key("1", { metaKey: true, shiftKey: true }), true)).toBeUndefined();
    expect(actionFor(key("Escape", { shiftKey: true }), true)).toBeUndefined();
    expect(actionFor(key(""), true)).toBeUndefined();
  });
});
