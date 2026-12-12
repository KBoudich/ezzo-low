import type { Files } from "@ezzo-low/graph";

/** A starter project for one frontend framework, and what the product needs to know to work with it. */
export type Template = {
  id: string;
  label: string;
  /** Starter files, relative to the site's folder. */
  files: Files;
  /** Props for the SST component that deploys this project. */
  nodeProps(path: string): Record<string, unknown>;
  /**
   * How it can be previewed in the browser:
   * - "bundler": client-side only, bundled with esbuild, no Node runtime needed
   * - "node":    needs a real dev server, so a Node runtime in the browser (WebContainer)
   */
  preview: "bundler" | "node";
  /** The design kit: the theme file (the site's design brief) and the components that read it. */
  kit: {
    /** The theme file, relative to the site's folder. */
    theme: string;
    /** Component files that ship with the template; offered to older sites that lack them. */
    files: Files;
    /** What the model is told about the kit, so it need not read it. */
    guide: string;
    /**
     * The layout pieces (Section, Split, Prose, Media), which sites made before them lack. The model is told
     * `guide` only when `file` holds `marker`; `css`, when given, is appended to an existing `file` that lacks it.
     */
    layout: { file: string; marker: string; guide: string; css?: string };
    /** The motion classes, in the theme file; told to the model only when the theme has them (as `layout`). */
    motion: { file: string; marker: string; guide: string; css?: string };
    /** The data pieces (Stat, NameRow), gated as `layout`. */
    data: { file: string; marker: string; guide: string; css?: string };
    /** The file that must load the theme and kit, and the line that does it. */
    entry: { file: string; line: string };
    /** The file with the page's <head>, which loads the look's web font. */
    head: string;
  };
  /** What a model is told and allowed to do. */
  ai: {
    summary: string;
    rules: string[];
    /** The generated API client the model must call the backend through. */
    apiClient: string;
    /** The generated, locked list of what the site may call (see `apiContractSource`). */
    contract: string;
    /** Where the sign-in module goes when the site is connected to a sign-in server. */
    auth: string;
    /** Path prefixes the model may write under. */
    writable: string[];
    /** Files the model may read but not write, on top of everything outside `writable`. */
    locked: string[];
    /** Files shown to the model as context. */
    context: string[];
  };
};
