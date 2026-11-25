import { isFrontend } from "@ezzo-low/catalog";
import type { Files, Graph } from "@ezzo-low/graph";

/**
 * A site and the infrastructure are two workspaces in one project folder. These keep their histories apart: going
 * back on a page puts back only that page's files, and going back on the stack leaves the pages alone.
 */

/** The folder of every site on the canvas, with a trailing slash: `packages/web/`. */
export function siteRoots(graph: Graph): string[] {
  return graph.nodes
    .filter((n) => isFrontend(n.kind) && typeof n.props.path === "string" && n.props.path !== "")
    .map((n) => `${n.props.path as string}/`);
}

/** The files inside one folder. */
export function filesUnder(files: Files, root: string): Files {
  return Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith(root)));
}

/** `files` with everything inside `root` replaced by `site`. A file the site no longer has is removed. */
export function replaceSite(files: Files, root: string, site: Files): Files {
  return {
    ...Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith(root))),
    ...site,
  };
}

/**
 * The files after going back to a stack snapshot. A site that exists both now and in the snapshot keeps its
 * current files, because its own history is the way to undo a page. A site that only existed then comes back
 * with it, and a site that only exists now is removed with its component.
 */
export function filesAfterStackRestore(
  current: Files,
  snapshot: Files,
  currentGraph: Graph,
  snapshotGraph: Graph,
): Files {
  const before = new Set(siteRoots(snapshotGraph));
  const kept = siteRoots(currentGraph).filter((root) => before.has(root));
  let files = { ...snapshot };
  for (const root of kept) files = replaceSite(files, root, filesUnder(current, root));
  return files;
}
