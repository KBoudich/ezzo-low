import type { Graph } from "@ezzo-low/graph";
import { categoryOf, glyphOf } from "../diagramStyle";
import { DRAWINGS } from "../Glyph";
import {
  boundsOf,
  diagramLayout,
  type ExportOptions,
  edgeLabel,
  edgeStroke,
  groupStroke,
  PALETTES,
  type Rect,
  tint,
  xml,
} from "./layout";

export type { ExportGroup, ExportOptions } from "./layout";

function rectangle(box: Rect, attributes: string): string {
  return `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" ${attributes}/>`;
}

function text(x: number, y: number, value: string, attributes: string): string {
  return `<text x="${x}" y="${y}" ${attributes}>${xml(value)}</text>`;
}

function textWidth(value: string, fontSize: number): number {
  // Allow more room for wide characters when browser font metrics are unavailable.
  return (
    Array.from(value).reduce((width, char) => width + (char.charCodeAt(0) > 127 ? 1.1 : 0.85), 0) *
    fontSize
  );
}

function wrap(value: string, width: number, fontSize: number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r\n?|\n/u)) {
    let line = "";
    for (const word of paragraph.trim().split(/\s+/u)) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && textWidth(candidate, fontSize) > width) {
        lines.push(line);
        line = "";
      }
      if (textWidth(word, fontSize) <= width) {
        line = line ? `${line} ${word}` : word;
        continue;
      }
      for (const character of word) {
        if (line && textWidth(line + character, fontSize) > width) {
          lines.push(line);
          line = "";
        }
        line += character;
      }
    }
    lines.push(line);
  }
  return lines;
}

function edgePath(source: Rect, target: Rect) {
  const fromX = source.x + source.w;
  const fromY = source.y + source.h / 2;
  const toX = target.x;
  const toY = target.y + target.h / 2;
  if (toX - fromX >= 24) {
    const x = (fromX + toX) / 2;
    return {
      path: `M ${fromX} ${fromY} H ${x} V ${toY} H ${toX}`,
      endX: toX,
      endY: toY,
      labelX: x,
      labelY: (fromY + toY) / 2,
      bounds: boundsOf([
        { x: fromX, y: fromY, w: 0, h: 0 },
        { x: toX, y: toY, w: 0, h: 0 },
      ]),
    };
  }

  // Reverse links and self-links need clearance on both sides for the right-facing arrow.
  const right = Math.max(fromX, toX) + 20;
  const left = Math.min(fromX, toX) - 20;
  const bottom = Math.max(source.y + source.h, target.y + target.h) + 20;
  const top = Math.min(fromY, toY);
  return {
    path: `M ${fromX} ${fromY} H ${right} V ${bottom} H ${left} V ${toY} H ${toX}`,
    endX: toX,
    endY: toY,
    labelX: (left + right) / 2,
    labelY: bottom,
    bounds: { x: left, y: top, w: right - left, h: bottom - top },
  };
}

/** Render the canvas and its free and derived groups as a standalone SVG, with no DOM or external styles. */
export function diagramToSvg(graph: Graph, opts: ExportOptions): string {
  const { diagram, groups, nodes, nodeRects, annotations, bounds } = diagramLayout(graph, opts);
  const palette = PALETTES[opts.theme];
  const extents = [bounds];
  const backdrop: string[] = [];
  const paths: string[] = [];
  const foreground: string[] = [];
  const labels: string[] = [];
  const caption = (
    x: number,
    y: number,
    value: string,
    size: number,
    centered = false,
    bold = false,
    fill: string = palette.ink,
  ) => {
    const w = textWidth(value, size);
    extents.push({ x: centered ? x - w / 2 : x, y: y - size, w, h: size * 1.25 });
    return text(
      x,
      y,
      value,
      `font-size="${size}" fill="${fill}"${centered ? ' text-anchor="middle"' : ""}${bold ? ' font-weight="600"' : ""}`,
    );
  };

  for (const group of groups) {
    const { rect, tone, label } = group;
    const stroke = groupStroke(tone, palette);
    const fill = tone === "public" || tone === "private" ? tint(stroke, palette.bg, 0.1) : "none";
    const dash = tone === "neutral" ? ' stroke-dasharray="6 4"' : "";
    backdrop.push(
      rectangle(rect, `rx="9" fill="${fill}" stroke="${stroke}" stroke-width="1.5"${dash}`),
    );
    backdrop.push(caption(rect.x + 12, rect.y + 20, label, 12, false, true, stroke));
  }

  for (const edge of graph.edges) {
    const source = nodeRects.get(edge.from);
    const target = nodeRects.get(edge.to);
    if (!source || !target) continue;
    const route = edgePath(source, target);
    const { width, dash, round } = edgeStroke(edge.kind);
    const stroke = edge.kind === "route" ? palette.ink : palette.muted;
    const { endX, endY, labelX, labelY } = route;
    extents.push(route.bounds);
    paths.push(
      `<path d="${route.path}" fill="none" stroke="${stroke}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ""}${round ? ' stroke-linecap="round"' : ""}/>`,
    );
    paths.push(`<path d="M ${endX} ${endY} l -8 -4 v 8 Z" fill="${stroke}"/>`);
    const value = edgeLabel(edge);
    const w = textWidth(value, 11) + 8;
    const step = diagram.steps[edge.id];
    const stepValue = step !== undefined && Number.isInteger(step) && step > 0 ? String(step) : "";
    const radius = stepValue ? Math.max(9, textWidth(stepValue, 10) / 2 + 2) : 0;
    const labelBox = { x: labelX - w / 2, y: labelY - radius - 21, w, h: 16 };
    extents.push(labelBox);
    labels.push(rectangle(labelBox, `rx="3" fill="${palette.panel}"`));
    labels.push(caption(labelX, labelBox.y + 12, value, 11, true));
    if (stepValue) {
      extents.push({ x: labelX - radius, y: labelY - radius, w: radius * 2, h: radius * 2 });
      labels.push(
        `<circle cx="${labelX}" cy="${labelY}" r="${radius}" fill="${palette.panel}" stroke="${stroke}"/>`,
      );
      labels.push(caption(labelX, labelY + 3.5, stepValue, 10, true, true));
    }
  }

  for (const { shape, rect } of annotations) {
    const note = shape.type === "note";
    const padding = note ? 10 : 0;
    const size = note ? 12 : 14;
    if (note)
      foreground.push(
        rectangle(rect, `rx="6" fill="${palette.noteFill}" stroke="${palette.noteStroke}"`),
      );
    const lines = wrap(shape.label, Math.max(size, rect.w - padding * 2), size);
    const fontSize = Math.min(size, Math.max(1, (rect.h - padding * 2) / (1.25 * lines.length)));
    lines.forEach((line, index) => {
      foreground.push(
        caption(
          rect.x + padding,
          rect.y + padding + fontSize * (1 + 1.25 * index),
          line,
          fontSize,
          false,
          false,
          note ? palette.noteInk : palette.ink,
        ),
      );
    });
  }

  for (const { node, rect } of nodes) {
    const category = categoryOf(node.kind, node.managed);
    const colour = Object.hasOwn(palette.categories, category)
      ? palette.categories[category]
      : palette.categories.other;
    const icon = DRAWINGS[glyphOf(node.kind, node.managed)];
    const cards = opts.view === "cards";
    const size = Math.max(1, Math.min(cards ? 28 : 44, rect.w - 8, rect.h - (cards ? 8 : 34)));
    const tile = {
      x: cards ? rect.x + 8 : rect.x + (rect.w - size) / 2,
      y: cards ? rect.y + (rect.h - size) / 2 : rect.y + 4,
      w: size,
      h: size,
    };
    if (cards)
      foreground.push(rectangle(rect, `rx="8" fill="${palette.panel}" stroke="${palette.line}"`));
    foreground.push(
      rectangle(
        tile,
        `rx="${Math.min(10, size / 4)}" fill="${tint(colour, palette.panel)}" stroke="${colour}"${category === "custom" ? ' stroke-dasharray="3 2"' : ""}`,
      ),
    );
    extents.push(tile);
    if (typeof icon === "string") {
      const glyphScale = Math.min(1, (size * 0.6) / 24);
      const offset = (size - 24 * glyphScale) / 2;
      foreground.push(
        `<path d="${icon}" transform="translate(${tile.x + offset} ${tile.y + offset}) scale(${glyphScale})" fill="none" stroke="${colour}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    }
    const x = cards ? tile.x + tile.w + 8 : rect.x + rect.w / 2;
    const y = cards ? rect.y + rect.h / 2 : tile.y + size + 16;
    foreground.push(caption(x, y, node.name, 12, !cards, true));
    foreground.push(caption(x, y + 13, node.kind, 9, !cards, false, palette.muted));
  }

  const contentBounds = boundsOf(extents);
  const title = diagram.title
    ? caption(contentBounds.x, contentBounds.y - 15, diagram.title, 20, false, true)
    : "";
  const fullBounds = boundsOf(extents);
  const margin = 24;
  const frame = {
    x: Math.floor(fullBounds.x - margin),
    y: Math.floor(fullBounds.y - margin),
    w: 0,
    h: 0,
  };
  frame.w = Math.ceil(fullBounds.x + fullBounds.w + margin) - frame.x;
  frame.h = Math.ceil(fullBounds.y + fullBounds.h + margin) - frame.y;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.w}" height="${frame.h}" viewBox="${frame.x} ${frame.y} ${frame.w} ${frame.h}" font-family="system-ui, sans-serif">`,
    rectangle(frame, `fill="${palette.bg}"`),
    ...backdrop,
    ...paths,
    ...foreground,
    ...labels,
    title,
    "</svg>",
  ]
    .filter(Boolean)
    .join("\n");
}
