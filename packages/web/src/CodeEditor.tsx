import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import {
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { yCollab } from "y-codemirror.next";
import type * as Y from "yjs";

function languageForPath(path: string): Extension[] {
  const lower = path.toLowerCase();
  if (lower.endsWith(".tsx")) return [javascript({ typescript: true, jsx: true })];
  if (lower.endsWith(".ts") || lower.endsWith(".mts")) return [javascript({ typescript: true })];
  if (lower.endsWith(".jsx")) return [javascript({ jsx: true })];
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return [javascript()];
  if (lower.endsWith(".css")) return [css()];
  if (lower.endsWith(".html") || lower.endsWith(".astro")) return [html()];
  if (lower.endsWith(".json")) return [json()];
  return [];
}

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--code-bg)",
    color: "var(--code-ink)",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "12px",
    lineHeight: "1.55",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "inherit",
  },
  ".cm-content": {
    padding: "10px 0",
    caretColor: "var(--accent, #2563eb)",
  },
  ".cm-line": {
    padding: "0 12px",
  },
  ".cm-gutters": {
    backgroundColor: "var(--code-bg)",
    color: "var(--muted, #64748b)",
    borderRight: "1px solid var(--border, rgba(148, 163, 184, 0.2))",
  },
  "&.cm-focused": {
    outline: "none",
  },
});

export interface CodeEditorProps {
  /** Relative file path used for syntax language detection and accessibility label. */
  path: string;
  /** File contents in standalone (local) mode. Ignored when `yText` is provided. */
  value: string;
  /** Called on user edits in standalone mode. */
  onChange: (next: string) => void;
  /** Disables user editing when true (e.g. generated files, open proposal, or active AI turn). */
  readOnly?: boolean;
  /** Optional shared `Y.Text` for collaborative CRDT editing via `y-codemirror.next`. */
  yText?: Y.Text;
  /** Optional `Y.UndoManager` scoped to `yText` when in collaborative mode. */
  undoManager?: Y.UndoManager;
}

export function CodeEditor({
  path,
  value,
  onChange,
  readOnly = false,
  yText,
  undoManager,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const readOnlyCompRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Rebuild EditorView when switching file path or CRDT binding
  // biome-ignore lint/correctness/useExhaustiveDependencies: value is synced incrementally in the effect below
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const readOnlyComp = readOnlyCompRef.current;
    const extensions: Extension[] = [
      lineNumbers(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      ...languageForPath(path),
      editorTheme,
      EditorView.contentAttributes.of({ "aria-label": `Contents of ${path}` }),
      readOnlyComp.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    ];

    if (yText) {
      extensions.push(yCollab(yText, null, undoManager ? { undoManager } : undefined));
    } else {
      extensions.push(
        history(),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      );
    }

    const state = EditorState.create({
      doc: yText ? yText.toString() : value,
      extensions,
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [path, yText, undoManager]);

  // Keep readOnly compartment in sync without tearing down the editor
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompRef.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  // Sync external string updates in standalone (non-Yjs) mode
  useEffect(() => {
    if (yText) return;
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value, yText]);

  return <div ref={hostRef} className={`cm-host${readOnly ? " cm-readonly" : ""}`} />;
}
