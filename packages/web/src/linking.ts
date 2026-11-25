import type { Graph, Node } from "@ezzo-low/graph";
import { isLinked } from "@ezzo-low/sync";

/**
 * A Pulumi resource that something is linked to but that has no permissions written for the link yet: a linked
 * function can read its outputs, and can do nothing to the resource until `include` says what. Shown as a badge on
 * the node and as a notice in the inspector, until the person writes `include`.
 */
export const needsPermissions = (graph: Graph, node: Node): boolean =>
  isLinked(graph, node) && !node.link?.include;

/** A line of `include` that grants everything: a wildcard action or resource. Warned about, never written by the designer. */
export const grantsEverything = (include: string): boolean =>
  /(["'`])\*\1|\b[a-z0-9-]+:\*(["'`])/i.test(include);
