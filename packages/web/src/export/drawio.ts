import type { Graph } from "@ezzo-low/graph";
import { categoryOf } from "../diagramStyle";
import {
  diagramLayout,
  type ExportGroup,
  type ExportOptions,
  edgeLabel,
  edgeStroke,
  groupStroke,
  PALETTES,
  type Rect,
  tint,
  xml,
} from "./layout";

// The Lambda name was supplied in the export contract. These AWS4 styles and other
// resource names are unverified against draw.io.
const AWS_RESOURCES = new Map([
  ["aws.Function", "lambda"],
  ["aws.Dynamo", "dynamodb"],
  ["aws.ApiGatewayV1", "api_gateway"],
  ["aws.ApiGatewayV2", "api_gateway"],
  ["aws.ApiGatewayWebSocket", "api_gateway"],
]);

// AWS4 group style, icon names and colours are unverified against draw.io.
const AWS_GROUPS = {
  cloud: { icon: "group_aws_cloud", stroke: "#232F3E" },
  region: { icon: "group_region", stroke: "#00A4A6" },
  vpc: { icon: "group_vpc", stroke: "#8C4FFF" },
  public: { icon: "group_public_subnet", stroke: "#7AA116" },
  private: { icon: "group_private_subnet", stroke: "#00A4A6" },
};

function groupStyle(
  group: ExportGroup,
  palette: (typeof PALETTES)[ExportOptions["theme"]],
): string {
  const { tone } = group;
  const border = "container=1;collapsible=0;whiteSpace=wrap;html=0;verticalAlign=top;align=left;";
  // The shared group contract has no region tone. Accept an explicit AWS Region label.
  const region = (tone === "neutral" || tone === "cloud") && /^AWS Region\b/i.test(group.label);
  if (tone === "neutral" && !region) {
    return `${border}rounded=1;spacingLeft=8;spacingTop=4;fillColor=none;strokeColor=${groupStroke(tone, palette)};fontColor=${palette.ink};dashed=1;`;
  }
  const { icon, stroke } = AWS_GROUPS[region || tone === "neutral" ? "region" : tone];
  const fill = tone === "public" || tone === "private" ? tint(stroke, palette.bg, 0.1) : "none";
  return `${border}shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.${icon};strokeColor=${stroke};fillColor=${fill};fontColor=${palette.ink};spacingLeft=30;spacingTop=4;dashed=${region ? 1 : 0};`;
}

function contains(outer: Rect, inner: Rect): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.w >= inner.x + inner.w &&
    outer.y + outer.h >= inner.y + inner.h
  );
}

/** Encode an uncompressed one-way draw.io export. Group cells own relative child coordinates. */
export function diagramToDrawio(graph: Graph, opts: ExportOptions): string {
  const { diagram, groups, nodes, annotations, bounds } = diagramLayout(graph, opts);
  const palette = PALETTES[opts.theme];
  const cells = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
  const placedGroups: { group: ExportGroup; cell: string }[] = [];
  const groupById = new Map<string, (typeof placedGroups)[number]>();
  const nodeIds = new Map<string, string>();

  // Groups are sorted outermost first. The last enclosing rectangle is the closest parent.
  const enclosing = (rect: Rect, strict = false) =>
    placedGroups.findLast(
      ({ group }) =>
        (!strict || group.rect.w * group.rect.h > rect.w * rect.h) && contains(group.rect, rect),
    );

  const vertex = (
    label: string,
    style: string,
    rect: Rect,
    parent?: (typeof placedGroups)[number],
  ) => {
    const id = String(cells.length);
    const x = rect.x - (parent?.group.rect.x ?? 0);
    const y = rect.y - (parent?.group.rect.y ?? 0);
    cells.push(
      `<mxCell id="${id}" value="${xml(label)}" style="${xml(style)}" vertex="1" parent="${parent?.cell ?? "1"}"><mxGeometry x="${x}" y="${y}" width="${rect.w}" height="${rect.h}" as="geometry"/></mxCell>`,
    );
    return id;
  };

  for (const group of groups) {
    const cell = vertex(
      group.label,
      groupStyle(group, palette),
      group.rect,
      enclosing(group.rect, true),
    );
    const placed = { group, cell };
    placedGroups.push(placed);
    groupById.set(group.id, placed);
  }

  for (const { node, rect } of nodes) {
    const category = categoryOf(node.kind, node.managed);
    const colour = Object.hasOwn(palette.categories, category)
      ? palette.categories[category]
      : palette.categories.other;
    const aws = node.managed ? AWS_RESOURCES.get(node.kind) : undefined;
    const label = `${node.name}\n${node.kind}`;
    const style = aws
      ? `shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.${aws};html=0;whiteSpace=wrap;verticalLabelPosition=bottom;verticalAlign=top;fillColor=${colour};fontColor=${palette.ink};`
      : `rounded=1;html=0;whiteSpace=wrap;strokeColor=${colour};fillColor=${tint(colour, palette.panel)};fontColor=${palette.ink};`;
    const membership = diagram.members[node.id];
    const parent =
      (membership === undefined ? undefined : groupById.get(membership)) ?? enclosing(rect);
    nodeIds.set(node.id, vertex(label, style, rect, parent));
  }

  for (const { shape, rect } of annotations) {
    const style =
      shape.type === "note"
        ? `shape=note;whiteSpace=wrap;html=0;align=left;verticalAlign=top;spacing=8;fillColor=${palette.noteFill};strokeColor=${palette.noteStroke};fontColor=${palette.noteInk};`
        : `text;whiteSpace=wrap;html=0;align=left;verticalAlign=top;fillColor=none;strokeColor=none;fontColor=${palette.ink};`;
    vertex(shape.label, style, rect, enclosing(rect));
  }

  if (diagram.title) {
    vertex(
      diagram.title,
      `text;html=0;align=left;verticalAlign=middle;fontStyle=1;fontSize=20;fontColor=${palette.ink};`,
      {
        x: bounds.x,
        y: bounds.y - 42,
        w: Math.max(160, Array.from(diagram.title).length * 20),
        h: 30,
      },
    );
  }

  for (const edge of graph.edges) {
    const source = nodeIds.get(edge.from);
    const target = nodeIds.get(edge.to);
    if (!source || !target) continue;
    const { width, dash } = edgeStroke(edge.kind);
    const stroke = edge.kind === "route" ? palette.ink : palette.muted;
    const style = `edgeStyle=orthogonalEdgeStyle;rounded=1;html=0;endArrow=block;strokeWidth=${width};strokeColor=${stroke};fontColor=${palette.ink};${dash ? `dashed=1;dashPattern=${dash};` : ""}`;
    const id = String(cells.length);
    cells.push(
      `<mxCell id="${id}" value="${xml(edgeLabel(edge))}" style="${xml(style)}" edge="1" parent="1" source="${source}" target="${target}"><mxGeometry relative="1" as="geometry"/></mxCell>`,
    );
    const step = diagram.steps[edge.id];
    if (step !== undefined && Number.isInteger(step) && step > 0) {
      const size = Math.max(20, String(step).length * 8 + 6);
      const markerStyle = `ellipse;aspect=fixed;html=0;fillColor=${palette.panel};strokeColor=${stroke};fontColor=${palette.ink};`;
      cells.push(
        `<mxCell id="${cells.length}" value="${step}" style="${markerStyle}" vertex="1" connectable="0" parent="${id}"><mxGeometry x="0" y="16" width="${size}" height="${size}" relative="1" as="geometry"><mxPoint x="${-size / 2}" y="${-size / 2}" as="offset"/></mxGeometry></mxCell>`,
      );
    }
  }

  return [
    "<!-- One-way export from ezzo-low. Edits made in draw.io do not come back. -->",
    '<mxfile><diagram id="ezzo-low" name="Diagram"><mxGraphModel><root>',
    ...cells,
    "</root></mxGraphModel></diagram></mxfile>",
  ].join("\n");
}
