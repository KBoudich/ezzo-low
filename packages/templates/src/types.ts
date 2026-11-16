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
  /** What a model is told and allowed to do. */
  ai: {
    summary: string;
    rules: string[];
    /** The generated API client the model must call the backend through. */
    apiClient: string;
    /** Path prefixes the model may write under. */
    writable: string[];
    /** Files the model may read but not write, on top of everything outside `writable`. */
    locked: string[];
    /** Files shown to the model as context. */
    context: string[];
  };
};
