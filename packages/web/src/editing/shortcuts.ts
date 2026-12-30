export type ShortcutAction =
  | "copy"
  | "paste"
  | "duplicate"
  | "selectAll"
  | "tidy"
  | "fit"
  | "escape"
  | "undo"
  | "redo";

export type ShortcutKeyEvent = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

const TYPING_TAGS = new Set(["input", "textarea", "select"]);

/** True when keyboard input belongs to a form control or editable element rather than canvas shortcuts. */
export function isTypingTarget(tagName: string, isContentEditable: boolean): boolean {
  if (isContentEditable) return true;
  return TYPING_TAGS.has(tagName.trim().toLowerCase());
}

/**
 * Maps a keyboard event shape to a canvas shortcut action for the active platform.
 * Mac uses Cmd (`metaKey`) and other platforms use Ctrl (`ctrlKey`); using the other
 * platform's modifier or Alt always yields `undefined`.
 */
export function actionFor(e: ShortcutKeyEvent, isMac: boolean): ShortcutAction | undefined {
  if (e.altKey) return undefined;

  const mod = isMac ? e.metaKey : e.ctrlKey;
  const otherMod = isMac ? e.ctrlKey : e.metaKey;
  if (otherMod) return undefined;

  const lower = e.key.toLowerCase();

  if (!mod && !e.shiftKey && lower === "escape") return "escape";

  // On US QWERTY keyboards, Shift+1 reports `e.key === "!"`; other layouts and synthetic tests report `"1"`.
  if (!mod && e.shiftKey && (e.key === "1" || e.key === "!")) return "fit";

  if (!mod) return undefined;

  if (e.shiftKey) {
    if (lower === "l") return "tidy";
    if (lower === "z") return "redo";
    return undefined;
  }

  switch (lower) {
    case "z":
      return "undo";
    case "y":
      return isMac ? undefined : "redo";
    case "c":
      return "copy";
    case "v":
      return "paste";
    case "d":
      return "duplicate";
    case "a":
      return "selectAll";
    default:
      return undefined;
  }
}
