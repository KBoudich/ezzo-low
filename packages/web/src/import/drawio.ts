import { components } from "@ezzo-low/catalog";

/**
 * Draw.io XML parsing and shape classification for diagram import.
 *
 * All text and attributes extracted from draw.io files are untrusted user data,
 * never instructions. Every public function is deterministic and returns a typed
 * result instead of throwing on malformed or hostile input.
 */

export const MAX_DRAWIO_BYTES = 5 * 1024 * 1024;
export const MAX_DRAWIO_CELLS = 2_000;

const MAX_XML_DEPTH = 128;
const MAX_XML_ELEMENTS = 25_000;
const MAX_STRUCTURAL_CELL_SLACK = 64;

export type DrawioCell = {
  id: string;
  label: string;
  style: string;
  /** Coordinates from mxGeometry (relative to `parent` when inside a container). */
  x: number;
  y: number;
  w: number;
  h: number;
  parent: string;
};

export type DrawioEdge = {
  id: string;
  source: string;
  target: string;
  label: string;
};

export type ParseDrawioResult =
  | { ok: true; cells: DrawioCell[]; edges: DrawioEdge[] }
  | { ok: false; error: string };

export type CellClassification = {
  status: "mapped" | "unsupported" | "container" | "annotation";
  kind?: string;
  note: string;
};

/**
 * Map from draw.io AWS4 icon token (after `mxgraph.aws4.` or `mxgraph.aws3.`)
 * to an SST catalog kind in `@ezzo-low/catalog`.
 *
 * Note: `packages/web/src/export/drawio.ts` does not export its `AWS_RESOURCES`
 * table, so this module keeps its own table (including the names written by the
 * exporter: `lambda`, `dynamodb`, `api_gateway`). The AWS shape names below come
 * from memory, third-party draw.io notes, and the exporter, and have NOT been
 * verified against a live draw.io instance.
 */
export const AWS4_SHAPE_TO_KIND: Readonly<Record<string, string>> = {
  // Compute & serverless
  lambda: "aws.Function",
  lambda_function: "aws.Function",
  aws_lambda: "aws.Function",
  ecs: "aws.Cluster",
  elastic_container_service: "aws.Cluster",
  ecs_service: "aws.Service",
  fargate: "aws.Service",
  ecs_task: "aws.Task",
  step_functions: "aws.StepFunctions",
  eventbridge_scheduler: "aws.CronV2",

  // Storage
  s3: "aws.Bucket",
  s3_bucket: "aws.Bucket",
  bucket: "aws.Bucket",
  bucket_with_objects: "aws.Bucket",
  simple_storage_service: "aws.Bucket",
  efs: "aws.Efs",
  elastic_file_system: "aws.Efs",
  efs_file_system: "aws.Efs",

  // Databases, cache & search
  dynamodb: "aws.Dynamo",
  dynamodb_table: "aws.Dynamo",
  table: "aws.Dynamo",
  aurora: "aws.Aurora",
  aurora_instance: "aws.Aurora",
  aurora_postgresql_instance: "aws.Aurora",
  aurora_mysql_instance: "aws.Aurora",
  rds_postgresql_instance: "aws.Postgres",
  postgresql_instance: "aws.Postgres",
  rds_mysql_instance: "aws.Mysql",
  mysql_instance: "aws.Mysql",
  elasticache_for_redis: "aws.Redis",
  redis: "aws.Redis",
  opensearch_service: "aws.OpenSearch",
  elasticsearch_service: "aws.OpenSearch",

  // APIs
  api_gateway: "aws.ApiGatewayV2",
  api_gateway_endpoint: "aws.ApiGatewayV2",
  http_api: "aws.ApiGatewayV2",
  rest_api: "aws.ApiGatewayV1",
  websocket_api: "aws.ApiGatewayWebSocket",
  appsync: "aws.AppSync",

  // Messaging & events
  sqs: "aws.Queue",
  sqs_queue: "aws.Queue",
  queue: "aws.Queue",
  simple_queue_service: "aws.Queue",
  sns: "aws.SnsTopic",
  sns_topic: "aws.SnsTopic",
  topic: "aws.SnsTopic",
  simple_notification_service: "aws.SnsTopic",
  eventbridge: "aws.Bus",
  event_bus: "aws.Bus",
  custom_event_bus: "aws.Bus",
  default_event_bus: "aws.Bus",
  eventbridge_custom_event_bus: "aws.Bus",
  eventbridge_default_event_bus: "aws.Bus",
  kinesis: "aws.KinesisStream",
  kinesis_data_streams: "aws.KinesisStream",
  ses: "aws.Email",
  simple_email_service: "aws.Email",
  email: "aws.Email",

  // Networking & CDN
  cloudfront: "aws.Cdn",
  cloudfront_distribution: "aws.Cdn",
  distribution: "aws.Cdn",
  application_load_balancer: "aws.Alb",
  certificate_manager: "aws.DnsValidatedCertificate",

  // Auth
  cognito: "aws.CognitoUserPool",
  user_pool: "aws.CognitoUserPool",
  identity_pool: "aws.CognitoIdentityPool",
};

// Unverified against live draw.io: container/VPC/cloud box names from memory and export/drawio.ts.
const AWS_CONTAINER_TOKENS = new Set([
  "group",
  "groupcenter",
  "vpc",
  "virtual_private_cloud",
  "aws_cloud",
  "cloud",
  "region",
  "public_subnet",
  "private_subnet",
  "availability_zone",
  "account",
  "security_group",
  "auto_scaling_group",
]);

// Unverified against live draw.io: AWS4 shapes that represent on-prem or client hardware, not cloud containers.
const AWS_DATACENTER_OR_CLIENT_TOKENS = new Set([
  "corporate_data_center",
  "group_corporate_data_center",
  "group_on_premise_client",
  "traditional_server",
  "server",
  "server_contents",
  "servers",
  "client",
  "mobile_client",
  "users",
  "user",
  "office_building",
  "tape_storage",
  "outposts",
  "snowball",
  "snowcone",
  "snowmobile",
]);

const ANNOTATION_SHAPES = new Set([
  "note",
  "note2",
  "callout",
  "stickynote",
  "curlybracket",
  "mxgraph.basic.callout",
  "mxgraph.uml.note",
  "mxgraph.aws4.callout",
  "mxgraph.flowchart.annotation_1",
  "mxgraph.flowchart.annotation_2",
  "mxgraph.mockups.markup.note",
]);

const GENERIC_DATABASE_SHAPES = new Set([
  "cylinder",
  "cylinder2",
  "cylinder3",
  "datastore",
  "table",
  "mxgraph.flowchart.database",
  "mxgraph.flowchart.direct_data",
  "mxgraph.flowchart.sequential_data",
  "mxgraph.basic.database",
  "mxgraph.erd.entity",
]);

const GENERIC_SERVER_SHAPES = new Set([
  "cube",
  "mxgraph.basic.server",
  "mxgraph.general.server",
  "mxgraph.cisco.computers_and_peripherals.server",
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  rarr: "\u2192",
  larr: "\u2190",
  uarr: "\u2191",
  darr: "\u2193",
  times: "\u00D7",
  divide: "\u00F7",
};

type XmlElement = {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
};

type XmlParseResult = { ok: true; roots: XmlElement[] } | { ok: false; error: string };

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isNameStartCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 58;
}

function isNameCharCode(code: number): boolean {
  return isNameStartCode(code) || (code >= 48 && code <= 57) || code === 45 || code === 46;
}

/** Decode XML/HTML character references in one pass so `&amp;lt;` does not become `<`. */
function decodeEntities(input: string, htmlEntities: boolean): string {
  if (!input.includes("&")) return input;
  return input.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g,
    (match, body: string) => {
      if (body.startsWith("#")) {
        const hex = body[1] === "x" || body[1] === "X";
        const numStr = hex ? body.slice(2) : body.slice(1);
        // Avoid overflow on absurdly long numeric entities.
        if (numStr.length > 8) return "";
        const codePoint = Number.parseInt(numStr, hex ? 16 : 10);
        if (
          !Number.isInteger(codePoint) ||
          codePoint <= 0 ||
          codePoint > 0x10ffff ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) {
          return "";
        }
        if (codePoint < 0x20 && codePoint !== 9 && codePoint !== 10 && codePoint !== 13) {
          return "";
        }
        if (codePoint === 0x7f) return "";
        return String.fromCodePoint(codePoint);
      }
      const lower = body.toLowerCase();
      if (!htmlEntities) {
        if (lower === "amp") return "&";
        if (lower === "lt") return "<";
        if (lower === "gt") return ">";
        if (lower === "quot") return '"';
        if (lower === "apos") return "'";
        return match;
      }
      return Object.hasOwn(NAMED_ENTITIES, lower) ? (NAMED_ENTITIES[lower] ?? match) : match;
    },
  );
}

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 10 || code === 13) {
      out += input[i];
    } else if (code === 9 || code === 0xa0) {
      out += " ";
    } else if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    }
  }
  return out;
}

/** Remove `<script>` and `<style>` blocks in linear time without backtracking regexes. */
function stripTagWithBody(input: string, tagName: string): string {
  const lower = input.toLowerCase();
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}`;
  let pos = 0;
  let out = "";

  while (pos < input.length) {
    const start = lower.indexOf(openToken, pos);
    if (start === -1) {
      out += input.slice(pos);
      break;
    }
    const nextChar = lower[start + openToken.length];
    const isBoundary =
      nextChar === undefined ||
      nextChar === ">" ||
      nextChar === "/" ||
      isWhitespaceCode(nextChar.charCodeAt(0));
    if (!isBoundary) {
      out += input.slice(pos, start + openToken.length);
      pos = start + openToken.length;
      continue;
    }
    out += input.slice(pos, start);
    const openEnd = input.indexOf(">", start + openToken.length);
    if (openEnd === -1) break;
    // Handle self-closing `<script/>` without swallowing the rest of the label.
    if (input[openEnd - 1] === "/") {
      pos = openEnd + 1;
      continue;
    }
    const closeStart = lower.indexOf(closeToken, openEnd + 1);
    if (closeStart === -1) break;
    const closeEnd = input.indexOf(">", closeStart + closeToken.length);
    if (closeEnd === -1) break;
    pos = closeEnd + 1;
  }

  return out;
}

function stripHtmlComments(input: string): string {
  let pos = 0;
  let out = "";
  while (pos < input.length) {
    const start = input.indexOf("<!--", pos);
    if (start === -1) {
      out += input.slice(pos);
      break;
    }
    out += input.slice(pos, start);
    const end = input.indexOf("-->", start + 4);
    if (end === -1) break;
    pos = end + 3;
  }
  return out;
}

/**
 * Turn a draw.io cell label (already XML-attribute decoded) into plain text:
 * drop script/style payloads, convert line-breaking tags to newlines, strip
 * remaining HTML tags, decode HTML entities, and normalize whitespace.
 */
function cleanLabel(raw: string): string {
  if (raw === "") return "";
  let text = stripHtmlComments(raw);
  text = stripTagWithBody(text, "script");
  text = stripTagWithBody(text, "style");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/?(?:div|p|li|tr|h[1-6]|blockquote|pre)\b[^>]*>/gi, "\n");
  // Match only tag-like `<letter...>` sequences so text like `x < 5 && y > 3` survives intact.
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, "");
  text = decodeEntities(text, true);
  text = stripControlChars(text);
  text = text.replace(/\r\n?/g, "\n");
  const lines = text
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .filter((line) => line.length > 0);
  return lines.join("\n");
}

/**
 * Single-pass, DOM-free XML reader tailored to draw.io documents.
 * Uses `Object.create(null)` for attribute maps to avoid prototype pollution and
 * refuses DTD entity declarations so untrusted files cannot trigger entity expansion.
 */
function parseXml(src: string): XmlParseResult {
  const input = src.startsWith("\uFEFF") ? src.slice(1) : src;
  const len = input.length;
  let pos = 0;
  let elementCount = 0;
  let mxCellCount = 0;
  const stack: XmlElement[] = [];
  const roots: XmlElement[] = [];

  while (pos < len) {
    const lt = input.indexOf("<", pos);
    if (lt === -1) {
      const tail = input.slice(pos);
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += decodeEntities(tail, false);
      } else if (tail.trim().length > 0) {
        return { ok: false, error: "Input is not valid draw.io XML." };
      }
      break;
    }

    if (lt > pos) {
      const chunk = input.slice(pos, lt);
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += decodeEntities(chunk, false);
      } else if (chunk.trim().length > 0) {
        return { ok: false, error: "Input is not valid draw.io XML." };
      }
    }

    if (lt + 1 >= len) {
      return { ok: false, error: "Unexpected end of XML input." };
    }

    const next = input[lt + 1];

    // XML comment
    if (input.startsWith("<!--", lt)) {
      const end = input.indexOf("-->", lt + 4);
      if (end === -1) return { ok: false, error: "Unclosed XML comment." };
      pos = end + 3;
      continue;
    }

    // CDATA section
    if (input.startsWith("<![CDATA[", lt)) {
      const end = input.indexOf("]]>", lt + 9);
      if (end === -1) return { ok: false, error: "Unclosed CDATA section." };
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += input.slice(lt + 9, end);
      }
      pos = end + 3;
      continue;
    }

    // Processing instruction, e.g. `<?xml version="1.0"?>`
    if (next === "?") {
      const end = input.indexOf("?>", lt + 2);
      if (end === -1) return { ok: false, error: "Unclosed XML processing instruction." };
      pos = end + 2;
      continue;
    }

    // DOCTYPE / DTD declarations
    if (next === "!") {
      const head = input.slice(lt, lt + 9).toUpperCase();
      if (head === "<!DOCTYPE") {
        let cursor = lt + 9;
        let inBracket = false;
        let quote = "";
        let closed = false;
        while (cursor < len) {
          const ch = input[cursor]!;
          if (quote) {
            if (ch === quote) quote = "";
          } else if (ch === '"' || ch === "'") {
            quote = ch;
          } else if (ch === "[") {
            inBracket = true;
          } else if (ch === "]") {
            inBracket = false;
          } else if (ch === ">" && !inBracket) {
            const dtdBody = input.slice(lt, cursor + 1).toUpperCase();
            if (dtdBody.includes("<!ENTITY")) {
              return { ok: false, error: "XML entity declarations are not allowed." };
            }
            pos = cursor + 1;
            closed = true;
            break;
          }
          cursor++;
        }
        if (!closed) return { ok: false, error: "Unclosed XML DOCTYPE declaration." };
        continue;
      }
      if (input.slice(lt, lt + 8).toUpperCase() === "<!ENTITY") {
        return { ok: false, error: "XML entity declarations are not allowed." };
      }
      return { ok: false, error: "Malformed XML declaration." };
    }

    // Closing tag
    if (next === "/") {
      let cursor = lt + 2;
      const nameStart = cursor;
      while (cursor < len && isNameCharCode(input.charCodeAt(cursor))) cursor++;
      const closeName = input.slice(nameStart, cursor);
      while (cursor < len && isWhitespaceCode(input.charCodeAt(cursor))) cursor++;
      if (!closeName || input[cursor] !== ">") {
        return { ok: false, error: "Malformed XML closing tag." };
      }
      const top = stack.pop();
      if (!top) {
        return { ok: false, error: `Unexpected closing tag </${closeName}>.` };
      }
      if (top.name !== closeName) {
        return {
          ok: false,
          error: `Mismatched XML closing tag </${closeName}> (expected </${top.name}>).`,
        };
      }
      pos = cursor + 1;
      continue;
    }

    // Opening or self-closing tag
    let cursor = lt + 1;
    if (!isNameStartCode(input.charCodeAt(cursor))) {
      return { ok: false, error: "Malformed XML tag." };
    }
    const nameStart = cursor;
    cursor++;
    while (cursor < len && isNameCharCode(input.charCodeAt(cursor))) cursor++;
    const tagName = input.slice(nameStart, cursor);

    if (stack.length >= MAX_XML_DEPTH) {
      return { ok: false, error: "XML nesting depth limit exceeded." };
    }

    elementCount++;
    if (elementCount > MAX_XML_ELEMENTS) {
      return { ok: false, error: "XML document has too many elements." };
    }

    if (tagName === "mxCell") {
      mxCellCount++;
      if (mxCellCount > MAX_DRAWIO_CELLS + MAX_STRUCTURAL_CELL_SLACK) {
        return {
          ok: false,
          error: `draw.io diagram exceeds the maximum of ${MAX_DRAWIO_CELLS} cells.`,
        };
      }
    }

    const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
    let selfClosing = false;
    let tagClosed = false;

    while (cursor < len) {
      while (cursor < len && isWhitespaceCode(input.charCodeAt(cursor))) cursor++;
      if (cursor >= len) break;

      const ch = input[cursor]!;
      if (ch === ">") {
        cursor++;
        tagClosed = true;
        break;
      }
      if (ch === "/" && input[cursor + 1] === ">") {
        selfClosing = true;
        cursor += 2;
        tagClosed = true;
        break;
      }

      if (!isNameStartCode(input.charCodeAt(cursor))) {
        return { ok: false, error: `Malformed attribute in <${tagName}>.` };
      }
      const attrStart = cursor;
      cursor++;
      while (cursor < len && isNameCharCode(input.charCodeAt(cursor))) cursor++;
      const attrName = input.slice(attrStart, cursor);

      while (cursor < len && isWhitespaceCode(input.charCodeAt(cursor))) cursor++;
      if (input[cursor] !== "=") {
        return { ok: false, error: `Expected '=' after attribute '${attrName}' in <${tagName}>.` };
      }
      cursor++;
      while (cursor < len && isWhitespaceCode(input.charCodeAt(cursor))) cursor++;

      const quote = input[cursor];
      if (quote !== '"' && quote !== "'") {
        return { ok: false, error: `Unquoted attribute value for '${attrName}' in <${tagName}>.` };
      }
      cursor++;
      const valEnd = input.indexOf(quote, cursor);
      if (valEnd === -1) {
        return { ok: false, error: `Unclosed attribute value for '${attrName}' in <${tagName}>.` };
      }
      attrs[attrName] = decodeEntities(input.slice(cursor, valEnd), false);
      cursor = valEnd + 1;
    }

    if (!tagClosed) {
      return { ok: false, error: `Unclosed XML tag <${tagName}>.` };
    }

    const element: XmlElement = { name: tagName, attrs, children: [], text: "" };
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(element);
    else roots.push(element);

    if (!selfClosing) stack.push(element);
    pos = cursor;
  }

  if (stack.length > 0) {
    return { ok: false, error: `Unclosed XML tag <${stack[stack.length - 1]!.name}>.` };
  }
  if (roots.length === 0) {
    return { ok: false, error: "Input contains no XML elements." };
  }
  return { ok: true, roots };
}

function decodeBase64(input: string): Uint8Array<ArrayBuffer> | null {
  const cleaned = input.replace(/\s+/g, "");
  if (cleaned.length === 0 || cleaned.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) return null;
  const padded = cleaned.padEnd(cleaned.length + ((4 - (cleaned.length % 4)) % 4), "=");
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Inflate raw-deflated draw.io diagram content with a strict output byte cap to
 * guard against deflate bombs.
 */
async function inflateRawBounded(
  bytes: Uint8Array<ArrayBuffer>,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (typeof DecompressionStream !== "function") {
    return { ok: false, error: "DecompressionStream is not available in this runtime." };
  }
  try {
    const stream = new DecompressionStream("deflate-raw");
    const writer = stream.writable.getWriter();
    // Errors on corrupt streams are observed via the reader; catching here prevents unhandled rejections.
    const writeDone = writer
      .write(bytes)
      .then(() => writer.close())
      .catch(() => {});

    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel("Decompressed diagram exceeds size limit").catch(() => {});
          return {
            ok: false,
            error: `Decompressed draw.io diagram exceeds the 5 MB limit (${maxBytes} bytes).`,
          };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
      await writeDone;
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(merged);
    return { ok: true, text };
  } catch {
    return { ok: false, error: "Could not decompress draw.io diagram payload." };
  }
}

function parseFiniteNumber(raw: string | undefined, fallback = 0): number {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function parseNonNegativeNumber(raw: string | undefined, fallback = 0): number {
  const value = parseFiniteNumber(raw, fallback);
  return Math.max(0, value);
}

function parseStyle(style: string): { flags: Set<string>; props: Map<string, string> } {
  const flags = new Set<string>();
  const props = new Map<string, string>();
  for (const part of style.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) {
      flags.add(trimmed.toLowerCase());
    } else {
      const key = trimmed.slice(0, eq).trim().toLowerCase();
      const val = trimmed.slice(eq + 1).trim();
      if (key) props.set(key, val);
    }
  }
  return { flags, props };
}

function extractModelCells(model: XmlElement): ParseDrawioResult {
  const root = model.children.find((child) => child.name === "root");
  if (!root) {
    return { ok: false, error: "draw.io mxGraphModel is missing a <root> element." };
  }

  const rawVertices: DrawioCell[] = [];
  const edges: DrawioEdge[] = [];
  const edgeById = new Map<string, DrawioEdge>();
  let userCellCount = 0;

  for (const child of root.children) {
    let cellEl: XmlElement | undefined;
    let wrapperAttrs: Record<string, string> | undefined;

    if (child.name === "mxCell") {
      cellEl = child;
    } else if (child.name === "object" || child.name === "UserObject") {
      wrapperAttrs = child.attrs;
      cellEl = child.children.find((grandchild) => grandchild.name === "mxCell");
    } else {
      continue;
    }

    if (!cellEl) continue;

    const attrs = cellEl.attrs;
    const id = attrs.id || wrapperAttrs?.id || "";
    const parent = attrs.parent ?? "";
    const isVertex = attrs.vertex === "1";
    const isEdge = attrs.edge === "1";

    // Draw.io always emits structural root/layer cells (`id="0"` and `parent="0"` without vertex/edge).
    if (!isVertex && !isEdge && (id === "0" || parent === "0")) {
      continue;
    }

    userCellCount++;
    if (userCellCount > MAX_DRAWIO_CELLS) {
      return {
        ok: false,
        error: `draw.io diagram exceeds the maximum of ${MAX_DRAWIO_CELLS} cells.`,
      };
    }

    const rawValue = wrapperAttrs?.label ?? attrs.value ?? "";
    const label = cleanLabel(rawValue);
    const style = attrs.style ?? "";

    if (isEdge) {
      const edge: DrawioEdge = {
        id,
        source: attrs.source ?? "",
        target: attrs.target ?? "",
        label,
      };
      edges.push(edge);
      if (id) edgeById.set(id, edge);
      continue;
    }

    if (isVertex) {
      const geom = cellEl.children.find((grandchild) => grandchild.name === "mxGeometry");
      rawVertices.push({
        id,
        label,
        style,
        x: parseFiniteNumber(geom?.attrs.x, 0),
        y: parseFiniteNumber(geom?.attrs.y, 0),
        w: parseNonNegativeNumber(geom?.attrs.width, 0),
        h: parseNonNegativeNumber(geom?.attrs.height, 0),
        parent,
      });
    }
  }

  // Draw.io often stores edge text as a child vertex with `edgeLabel` style parented to the edge.
  const cells: DrawioCell[] = [];
  for (const cell of rawVertices) {
    const parsedStyle = parseStyle(cell.style);
    const parentEdge = cell.parent ? edgeById.get(cell.parent) : undefined;
    if (parsedStyle.flags.has("edgelabel") && parentEdge) {
      if (cell.label) {
        parentEdge.label = parentEdge.label ? `${parentEdge.label}\n${cell.label}` : cell.label;
      }
      continue;
    }
    cells.push(cell);
  }

  return { ok: true, cells, edges };
}

/**
 * Parse a draw.io `.drawio` or `.xml` document (either uncompressed `<mxGraphModel>`
 * or draw.io's default base64 + raw-deflate + URL-encoded `<diagram>` payload).
 * Multi-page `<mxfile>` documents currently parse the first `<diagram>` page.
 */
export async function parseDrawio(xml: string): Promise<ParseDrawioResult> {
  if (typeof xml !== "string") {
    return { ok: false, error: "Expected draw.io XML as a string." };
  }

  // Fast-path length guard before UTF-8 encoding (UTF-8 byte length is always >= UTF-16 length).
  if (xml.length > MAX_DRAWIO_BYTES) {
    return {
      ok: false,
      error: `draw.io file exceeds the 5 MB limit (${MAX_DRAWIO_BYTES} bytes).`,
    };
  }
  const byteLength = new TextEncoder().encode(xml).byteLength;
  if (byteLength > MAX_DRAWIO_BYTES) {
    return {
      ok: false,
      error: `draw.io file exceeds the 5 MB limit (${MAX_DRAWIO_BYTES} bytes).`,
    };
  }
  if (xml.trim().length === 0) {
    return { ok: false, error: "draw.io file is empty." };
  }

  const parsed = parseXml(xml);
  if (!parsed.ok) return parsed;

  const mxGraphModelRoot = parsed.roots.find((el) => el.name === "mxGraphModel");
  if (mxGraphModelRoot) {
    return extractModelCells(mxGraphModelRoot);
  }

  const mxfile = parsed.roots.find((el) => el.name === "mxfile");
  if (!mxfile) {
    return { ok: false, error: "Expected a draw.io <mxfile> or <mxGraphModel> root element." };
  }

  const diagram = mxfile.children.find((child) => child.name === "diagram");
  if (!diagram) {
    return { ok: false, error: "draw.io <mxfile> contains no <diagram> element." };
  }

  const inlineModel = diagram.children.find((child) => child.name === "mxGraphModel");
  if (inlineModel) {
    return extractModelCells(inlineModel);
  }

  const payload = diagram.text.trim();
  if (payload.length === 0) {
    return { ok: true, cells: [], edges: [] };
  }

  const compressed = decodeBase64(payload);
  if (!compressed) {
    return { ok: false, error: "Compressed draw.io <diagram> payload is not valid base64." };
  }

  const inflated = await inflateRawBounded(compressed, MAX_DRAWIO_BYTES);
  if (!inflated.ok) return inflated;

  let innerXml = inflated.text.trim();
  if (!innerXml.startsWith("<")) {
    try {
      innerXml = decodeURIComponent(innerXml);
    } catch {
      return {
        ok: false,
        error: "Compressed draw.io diagram does not contain valid URL-encoded XML.",
      };
    }
  }

  const innerParsed = parseXml(innerXml);
  if (!innerParsed.ok) {
    return { ok: false, error: `Invalid XML inside compressed diagram: ${innerParsed.error}` };
  }

  const innerModel = innerParsed.roots.find((el) => el.name === "mxGraphModel");
  if (!innerModel) {
    return {
      ok: false,
      error: "Compressed draw.io diagram did not decompress to an <mxGraphModel>.",
    };
  }

  return extractModelCells(innerModel);
}

/**
 * Label-based suggestion heuristic used ONLY to enrich `unsupported` notes.
 * Never used to return `status: "mapped"` because labels are untrusted free text.
 */
const LABEL_HINTS: readonly [RegExp, string][] = [
  [/\b(dynamodb|dynamo|table|nosql)\b/i, "aws.Dynamo"],
  [/\b(postgres|postgresql)\b/i, "aws.Postgres"],
  [/\b(mysql|mariadb)\b/i, "aws.Mysql"],
  [/\b(aurora)\b/i, "aws.Aurora"],
  [/\b(redis|elasticache|cache)\b/i, "aws.Redis"],
  [/\b(database|db|rds|sql)\b/i, "aws.Postgres, aws.Mysql, or aws.Dynamo"],
  [/\b(s3|bucket|object storage|blob storage|uploads)\b/i, "aws.Bucket"],
  [/\b(sqs|queue|dlq|dead[- ]?letter)\b/i, "aws.Queue"],
  [/\b(sns|topic|pub\/?sub)\b/i, "aws.SnsTopic"],
  [/\b(eventbridge|event\s*bus)\b/i, "aws.Bus"],
  [/\b(cron|scheduler|schedule)\b/i, "aws.CronV2"],
  [/\b(lambda|function|handler)\b/i, "aws.Function"],
  [/\b(graphql|appsync)\b/i, "aws.AppSync"],
  [/\b(api\s*gateway|api|gateway|rest|endpoint)\b/i, "aws.ApiGatewayV2"],
  [/\b(cloudfront|cdn)\b/i, "aws.Cdn"],
  [/\b(cognito|auth|identity|sso|login)\b/i, "aws.CognitoUserPool or aws.Auth"],
  [/\b(ses|email|mailer)\b/i, "aws.Email"],
  [/\b(opensearch|elasticsearch|search)\b/i, "aws.OpenSearch"],
  [/\b(step\s*functions?|state\s*machine|workflow)\b/i, "aws.StepFunctions"],
  [/\b(kinesis|stream)\b/i, "aws.KinesisStream"],
  [/\b(alb|load\s*balancer)\b/i, "aws.Alb"],
  [/\b(next\.?js|nextjs)\b/i, "aws.Nextjs"],
  [/\b(static\s*site|frontend|web\s*app|spa)\b/i, "aws.StaticSite"],
];

function labelSuggestion(label: string): string | undefined {
  if (!label) return undefined;
  for (const [pattern, suggestion] of LABEL_HINTS) {
    if (pattern.test(label)) return suggestion;
  }
  return undefined;
}

function awsTokenFrom(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const lower = value.toLowerCase();
  if (lower.startsWith("mxgraph.aws4.")) return lower.slice("mxgraph.aws4.".length);
  if (lower.startsWith("mxgraph.aws3.")) return lower.slice("mxgraph.aws3.".length);
  return undefined;
}

/**
 * Classify a parsed draw.io cell into a mapped SST catalog kind, a diagram
 * container, an annotation, or an unsupported shape with an honest explanation.
 */
export function classifyCell(cell: Pick<DrawioCell, "label" | "style">): CellClassification {
  const style = typeof cell?.style === "string" ? cell.style : "";
  const label = typeof cell?.label === "string" ? cell.label : "";
  const { flags, props } = parseStyle(style);

  const shape = (props.get("shape") ?? "").toLowerCase();
  const resIcon = (props.get("resicon") ?? "").toLowerCase();
  const prIcon = (props.get("pricon") ?? "").toLowerCase();
  const grIcon = (props.get("gricon") ?? "").toLowerCase();
  const image = (props.get("image") ?? "").toLowerCase();
  const combined = `${shape} ${resIcon} ${prIcon} ${grIcon} ${image}`;

  // 1. Plain text, edge labels, and notes/callouts are always diagram annotations.
  if (flags.has("text") || flags.has("edgelabel") || ANNOTATION_SHAPES.has(shape)) {
    return {
      status: "annotation",
      note: ANNOTATION_SHAPES.has(shape) ? "Note or callout annotation." : "Plain text annotation.",
    };
  }

  // 2. Unsupported cloud vendors (Azure, GCP, IBM, Alibaba, Oracle, Kubernetes).
  // Unverified against live draw.io: library prefixes from memory and third-party notes.
  if (
    combined.includes("mxgraph.azure") ||
    combined.includes("img/lib/azure") ||
    combined.includes("mxgraph.mscae") ||
    combined.includes("img/lib/mscae")
  ) {
    return {
      status: "unsupported",
      note: "Azure shape is not supported: ezzo-low generates AWS and Cloudflare SST components only.",
    };
  }
  if (combined.includes("mxgraph.gcp") || combined.includes("img/lib/gcp")) {
    return {
      status: "unsupported",
      note: "Google Cloud (GCP) shape is not supported: ezzo-low generates AWS and Cloudflare SST components only.",
    };
  }
  if (
    combined.includes("mxgraph.kubernetes") ||
    combined.includes("mxgraph.k8s") ||
    combined.includes("mxgraph.alibaba") ||
    combined.includes("mxgraph.ibm") ||
    combined.includes("mxgraph.oci") ||
    combined.includes("mxgraph.oracle")
  ) {
    return {
      status: "unsupported",
      note: "Third-party cloud or Kubernetes shape is not supported by ezzo-low's SST catalog.",
    };
  }

  // 3. Datacenter, network hardware, and on-premise shapes.
  if (
    combined.includes("mxgraph.rack") ||
    combined.includes("mxgraph.cisco") ||
    combined.includes("mxgraph.networks") ||
    combined.includes("mxgraph.veeam") ||
    combined.includes("mxgraph.vmware") ||
    combined.includes("mxgraph.citrix") ||
    combined.includes("mxgraph.cabinets") ||
    combined.includes("img/lib/clip_art/networking") ||
    combined.includes("img/lib/clip_art/computers")
  ) {
    return {
      status: "unsupported",
      note: "Datacenter or hardware shape is not supported: ezzo-low targets managed SST cloud components.",
    };
  }

  // 4. AWS4 / AWS3 shapes: distinguish datacenter/client icons, containers, mapped services, and unmapped AWS services.
  const awsGroupToken = awsTokenFrom(grIcon);
  if (awsGroupToken) {
    if (AWS_DATACENTER_OR_CLIENT_TOKENS.has(awsGroupToken)) {
      return {
        status: "unsupported",
        note: `AWS on-premise/client shape (${grIcon}) is not supported: ezzo-low models managed cloud components.`,
      };
    }
    return {
      status: "container",
      note: `AWS container boundary (${grIcon}).`,
    };
  }

  const awsToken = awsTokenFrom(resIcon) ?? awsTokenFrom(prIcon) ?? awsTokenFrom(shape);

  if (awsToken) {
    if (AWS_DATACENTER_OR_CLIENT_TOKENS.has(awsToken)) {
      return {
        status: "unsupported",
        note: `On-premise or client shape (mxgraph.aws4.${awsToken}) is not supported: ezzo-low models managed cloud components.`,
      };
    }
    if (awsToken.startsWith("group") || AWS_CONTAINER_TOKENS.has(awsToken)) {
      return {
        status: "container",
        note: `AWS container or network boundary (mxgraph.aws4.${awsToken}).`,
      };
    }
    const mappedKind = Object.hasOwn(AWS4_SHAPE_TO_KIND, awsToken)
      ? AWS4_SHAPE_TO_KIND[awsToken]
      : undefined;
    // Belt-and-suspenders check so `mapped` can never emit a kind missing from the catalog.
    if (mappedKind && components.has(mappedKind)) {
      return {
        status: "mapped",
        kind: mappedKind,
        note: `Mapped AWS shape (${awsToken}) to ${mappedKind}.`,
      };
    }
    if (awsToken === "rds" || awsToken === "rds_instance") {
      return {
        status: "unsupported",
        note: "Generic AWS RDS shape does not specify an engine; pick aws.Postgres, aws.Mysql, or aws.Aurora manually.",
      };
    }
    const hint = labelSuggestion(label);
    return {
      status: "unsupported",
      note: hint
        ? `AWS shape (${awsToken}) has no direct SST component in ezzo-low's catalog; label suggests ${hint}.`
        : `AWS shape (${awsToken}) has no direct SST component in ezzo-low's catalog.`,
    };
  }

  // 4b. A box written by ezzo-low's own export carries its exact kind on a label line (only a few kinds get an AWS icon).
  // Only an exact catalog kind counts, so a hostile label cannot select anything that does not exist.
  const kindLine = label
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => components.has(line));
  if (kindLine) {
    return {
      status: "mapped",
      kind: kindLine,
      note: `The label names ${kindLine} (a diagram exported by ezzo-low).`,
    };
  }

  // 5. Generic groups, swimlanes, and cloud boxes.
  if (
    props.get("container") === "1" ||
    flags.has("group") ||
    flags.has("swimlane") ||
    props.get("swimlane") === "1" ||
    shape === "cloud" ||
    shape === "swimlane"
  ) {
    return {
      status: "container",
      note: "Container or group box.",
    };
  }

  // 6. Generic database and server shapes.
  if (GENERIC_DATABASE_SHAPES.has(shape) || prIcon === "database") {
    const hint = labelSuggestion(label);
    return {
      status: "unsupported",
      note: hint
        ? `Generic database shape (${shape || prIcon}) cannot be mapped automatically; label suggests ${hint}.`
        : `Generic database shape (${shape || prIcon}) cannot be mapped automatically; pick a specific SST database such as aws.Dynamo, aws.Postgres, or aws.Mysql.`,
    };
  }

  if (GENERIC_SERVER_SHAPES.has(shape) || prIcon === "server") {
    const hint = labelSuggestion(label);
    return {
      status: "unsupported",
      note: hint
        ? `Generic server shape (${shape || prIcon}) is not supported directly; label suggests ${hint}.`
        : `Generic server shape (${shape || prIcon}) is not supported directly; consider aws.Service, aws.Function, or aws.Task.`,
    };
  }

  // 7. Unknown shape: fall back to label heuristics ONLY as `unsupported` with a suggestion.
  const suggestion = labelSuggestion(label);
  if (suggestion) {
    return {
      status: "unsupported",
      note: `Unrecognized shape; based on its label, consider ${suggestion}.`,
    };
  }

  return {
    status: "unsupported",
    note: "Unrecognized shape; cannot map automatically to an SST component.",
  };
}
