import type { Files } from "@ezzo-low/graph";

/**
 * What the workbench needs from "something that can show the app".
 * Kept small on purpose so the runtime can be swapped without touching the rest.
 */
export interface PreviewRuntime {
  readonly name: string;
  /** Start from a full set of files. Resolves when the preview is showing. */
  start(files: Files, frame: HTMLIFrameElement, log: (line: string) => void): Promise<void>;
  /** Apply changed files (an AI edit or a keystroke) and drop `removed` ones. Resolves when the preview reflects them. */
  update(changed: Files, removed?: string[]): Promise<void>;
  /** Free whatever the preview holds. The runtime can be started again afterwards. */
  stop(): Promise<void>;
}
