import { diagramOf, type Edge, type Graph } from "@ezzo-low/graph";
import { type Category, edgeLook } from "../diagramStyle";

export type Rect = { x: number; y: number; w: number; h: number };

export type ExportGroup = {
  id: string;
  label: string;
  tone: "neutral" | "public" | "private" | "vpc" | "cloud";
  rect: Rect;
};

export type ExportOptions = {
  sizes: Map<string, { w: number; h: number }>;
  fallback: { w: number; h: number };
  view: "icons" | "cards";
  theme: "light" | "dark";
  /** Derived canvas groups. Free groups are also read from the graph. */
  groups: ExportGroup[];
};

// Keep the category and surface colours in sync with styles.css for portable exports.
export const PALETTES = {
  light: {
    bg: "#f6f5f1",
    panel: "#ffffff",
    ink: "#1c1b18",
    muted: "#6b6a63",
    line: "#dedcd3",
    categories: {
      compute: "#c2410c",
      storage: "#15803d",
      database: "#1d4ed8",
      network: "#7c3aed",
      api: "#be185d",
      messaging: "#a16207",
      security: "#b91c1c",
      web: "#0f766e",
      other: "#6b6a63",
      custom: "#6b6a63",
    },
    cloud: "#232f3e",
    noteFill: "#fff3bc",
    noteInk: "#493617",
    noteStroke: "#ae8637",
  },
  dark: {
    bg: "#151412",
    panel: "#1e1d1a",
    ink: "#ece9df",
    muted: "#9b998f",
    line: "#34322d",
    categories: {
      compute: "#fb923c",
      storage: "#4ade80",
      database: "#7dabff",
      network: "#c4b5fd",
      api: "#f472b6",
      messaging: "#facc15",
      security: "#f87171",
      web: "#2dd4bf",
      other: "#9b998f",
      custom: "#9b998f",
    },
    cloud: "#94a3b8",
    noteFill: "#473a21",
    noteInk: "#ffedb5",
    noteStroke: "#ab8844",
  },
} satisfies Record<
  ExportOptions["theme"],
  {
    bg: string;
    panel: string;
    ink: string;
    muted: string;
    line: string;
    categories: Record<Category, string>;
    cloud: string;
    noteFill: string;
    noteInk: string;
    noteStroke: string;
  }
>;

export function groupStroke(
  tone: ExportGroup["tone"],
  palette: (typeof PALETTES)[ExportOptions["theme"]],
): string {
  switch (tone) {
    case "public":
      return palette.categories.storage;
    case "private":
      return palette.categories.web;
    case "vpc":
      return palette.categories.network;
    case "cloud":
      return palette.cloud;
    default:
      return palette.muted;
  }
}

export function tint(foreground: string, background: string, amount = 0.14): string {
  const channels = [1, 3, 5].map((start) => {
    const front = Number.parseInt(foreground.slice(start, start + 2), 16);
    const back = Number.parseInt(background.slice(start, start + 2), 16);
    return Math.round(front * amount + back * (1 - amount))
      .toString(16)
      .padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

export function xml(value: string): string {
  let clean = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    // XML 1.0 excludes control characters and unpaired UTF-16 surrogates.
    if (
      code === 9 ||
      code === 10 ||
      code === 13 ||
      (code >= 32 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      code >= 0x10000
    ) {
      clean += character;
    }
  }
  return clean
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
    .replaceAll("\n", "&#10;")
    .replaceAll("\r", "&#13;")
    .replaceAll("\t", "&#9;");
}

function coordinate(value: number): number {
  return Number.isFinite(value) ? Math.max(-1e9, Math.min(1e9, value)) : 0;
}

function dimension(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.max(1, Math.min(1e9, value)) : fallback;
}

function rect(x: number, y: number, w: number, h: number, fallback = { w: 120, h: 80 }): Rect {
  return {
    x: coordinate(x),
    y: coordinate(y),
    w: dimension(w, dimension(fallback.w, 120)),
    h: dimension(h, dimension(fallback.h, 80)),
  };
}

export function boundsOf(rects: readonly Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, w: 0, h: 0 };
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const { x, y, w, h } of rects) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + w);
    bottom = Math.max(bottom, y + h);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export function edgeLabel(edge: Edge): string {
  if (edge.kind !== "ref" && edge.kind !== "route") return edge.kind;
  const value = edge.props[edge.kind === "ref" ? "prop" : "route"];
  try {
    return String(value);
  } catch {
    return edge.kind;
  }
}

const EDGE_STROKES: Record<string, { width: number; dash?: string; round?: boolean }> = {
  "edge-route": { width: 2 },
  "edge-link": { width: 1.5, dash: "7 5" },
  "edge-subscribe": { width: 2, dash: "2 5", round: true },
  "edge-schedule": { width: 1.5, dash: "10 4 2 4" },
  "edge-url": { width: 1 },
  "edge-ref": { width: 1.5, dash: "1 5", round: true },
};

export function edgeStroke(kind: Edge["kind"]) {
  const look = edgeLook(kind);
  return EDGE_STROKES[look.className] ?? { width: 1.5 };
}

export function diagramLayout(graph: Graph, options: ExportOptions) {
  const diagram = diagramOf(graph);
  const groups = new Map(
    options.groups.map((group) => [
      group.id,
      { ...group, rect: rect(group.rect.x, group.rect.y, group.rect.w, group.rect.h) },
    ]),
  );
  const annotations = [];
  for (const shape of diagram.shapes) {
    const box = rect(shape.position.x, shape.position.y, shape.size.width, shape.size.height);
    if (shape.type === "group") {
      groups.set(shape.id, {
        id: shape.id,
        label: shape.label,
        tone: shape.tone ?? "neutral",
        rect: box,
      });
    } else {
      annotations.push({ shape, rect: box });
    }
  }
  const orderedGroups = [...groups.values()].sort(
    (a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h,
  );
  const nodes = graph.nodes.map((node) => {
    const size = options.sizes.get(node.id) ?? options.fallback;
    return { node, rect: rect(node.position.x, node.position.y, size.w, size.h, options.fallback) };
  });
  const nodeRects = new Map(nodes.map(({ node, rect }) => [node.id, rect]));
  const bounds = boundsOf([
    ...orderedGroups.map((group) => group.rect),
    ...nodes.map(({ rect }) => rect),
    ...annotations.map(({ rect }) => rect),
  ]);
  return { diagram, groups: orderedGroups, nodes, nodeRects, annotations, bounds };
}
