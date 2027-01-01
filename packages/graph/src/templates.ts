import {
  type Cloud,
  type Diagram,
  type DiagramShape,
  type Edge,
  emptyGraph,
  type Graph,
  makeEdge,
  type Node,
  type SecurityWaiver,
} from "./index";
import { sample, sampleCloudflare, sampleHybrid } from "./sample";
import { renderTemplateMarkdown, TEMPLATE_DOCS, type TemplateDoc } from "./templateDocs";

export { renderTemplateMarkdown, TEMPLATE_DOCS, type TemplateDoc };

export const STARTER_IDS = [
  // Quick Starters
  "orders",
  "links",
  "hybrid",
  "empty",
  // 1. Media & Streaming
  "youtube-aws",
  "youtube-hybrid",
  // 2. Social & Real-Time Messaging
  "twitter-aws",
  "twitter-hybrid",
  "whatsapp-aws",
  "whatsapp-hybrid",
  "tinder-aws",
  "tinder-hybrid",
  // 3. E-Commerce, Marketplaces & Ticketing
  "ecommerce-aws",
  "ecommerce-hybrid",
  "shopify-aws",
  "shopify-hybrid",
  "ticketmaster-aws",
  "ticketmaster-hybrid",
  // 4. High-Throughput Core Systems
  "url-shortener-aws",
  "url-shortener-hybrid",
] as const;

export type StarterId = (typeof STARTER_IDS)[number];

export type TemplateCategory = "starter" | "media" | "social" | "commerce" | "core";
export type TemplateVariant = "aws" | "cloudflare" | "hybrid" | "empty";

export interface ArchitectureTemplate {
  id: StarterId;
  name: string;
  shortLabel: string;
  category: TemplateCategory;
  variant: TemplateVariant;
  /** Pairs AWS-only and Hybrid (Cloudflare + AWS) variants of the same system design. */
  systemKey?: string;
  summary: string;
  highlights: readonly string[];
  /** Structured architecture documentation, flow, trade-offs, and test guide. */
  doc: TemplateDoc;
  /** Reference diagram path under `examples/architectures/`, if backed by a system-design diagram. */
  diagramRef?: string;
  graph: Graph;
}

export const TEMPLATE_CATEGORY_LABELS: Record<TemplateCategory, string> = {
  starter: "Quick Starters",
  media: "Media & Video Streaming",
  social: "Social Feeds & Real-Time Messaging",
  commerce: "E-Commerce, SaaS & Ticketing",
  core: "High-Throughput Core Infrastructure",
};

const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

/** Computes the exact `about` fingerprint matching `@ezzo-low/catalog`'s `fingerprint()`. */
function waiverFingerprint(nodes: readonly Node[], edges: readonly Edge[], target: string): string {
  const node = nodes.find((n) => n.id === target);
  if (node) {
    const p = node.props;
    const exposure = {
      url: p.url,
      domain: p.domain,
      access: p.access,
      public: p.public,
      cors: p.cors,
      secrets: [] as string[],
    };
    return `${node.kind}|${node.name}|${fnv1a(JSON.stringify(exposure))}`;
  }
  const edge = edges.find((e) => e.id === target);
  if (!edge) return "";
  const end = (id: string) => {
    const n = nodes.find((x) => x.id === id);
    return n ? `${n.kind}|${n.name}` : "";
  };
  return `${edge.kind}|${end(edge.from)}|${end(edge.to)}|${String(edge.props.route ?? "")}`;
}

type Builder = {
  node: (
    id: string,
    kind: string,
    name: string,
    col: number,
    row: number,
    props?: Record<string, unknown>,
  ) => string;
  fn: (
    id: string,
    name: string,
    col: number,
    row: number,
    extra?: Record<string, unknown>,
  ) => string;
  worker: (
    id: string,
    name: string,
    col: number,
    row: number,
    extra?: Record<string, unknown>,
  ) => string;
  auth: (id: string, col: number, row: number, name?: string) => string;
  table: (
    id: string,
    name: string,
    pk: string,
    col: number,
    row: number,
    extra?: Record<string, unknown>,
  ) => string;
  site: (id: string, kind: string, name: string, col: number, row: number) => string;
  edge: (kind: Edge["kind"], from: string, to: string, props?: Record<string, unknown>) => Edge;
  route: (from: string, to: string, route: string, auth?: "jwt" | "iam") => Edge;
  link: (from: string, to: string) => Edge;
  sub: (from: string, to: string) => Edge;
  sched: (from: string, to: string) => Edge;
  ref: (from: string, to: string, prop: string) => Edge;
  url: (from: string, to: string) => Edge;
  group: (
    id: string,
    label: string,
    x: number,
    y: number,
    width: number,
    height: number,
    memberIds: readonly string[],
    tone?: DiagramShape["tone"],
  ) => void;
  note: (id: string, label: string, x: number, y: number, width?: number, height?: number) => void;
  waive: (
    target: string,
    code: string,
    category: SecurityWaiver["category"],
    reason: string,
  ) => void;
  build: () => Graph;
};

function buildStack(opts: {
  name: string;
  title: string;
  clouds: Cloud[];
  home?: Cloud;
  region?: string;
}): Builder {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const shapes: DiagramShape[] = [];
  const members: Record<string, string> = {};
  const pendingWaivers: Array<{
    target: string;
    code: string;
    category: SecurityWaiver["category"];
    reason: string;
  }> = [];

  const pos = (col: number, row: number) => ({ x: col * 280, y: row * 130 });

  const node: Builder["node"] = (id, kind, name, col, row, props = {}) => {
    nodes.push({ id, kind, name, props, position: pos(col, row), managed: true });
    return id;
  };

  return {
    node,
    fn: (id, name, col, row, extra = {}) =>
      node(id, "aws.Function", name, col, row, {
        handler: `packages/functions/src/${kebab(name)}.handler`,
        ...extra,
      }),
    worker: (id, name, col, row, extra = {}) =>
      node(id, "cloudflare.Worker", name, col, row, {
        handler: `packages/workers/src/${kebab(name)}.ts`,
        ...extra,
      }),
    auth: (id, col, row, name = "Auth") =>
      node(id, "aws.Auth", name, col, row, {
        issuer: `packages/${kebab(name)}/src/issuer.handler`,
      }),
    table: (id, name, pk, col, row, extra = {}) =>
      node(id, "aws.Dynamo", name, col, row, {
        fields: { [pk]: "string" },
        primaryIndex: { hashKey: pk },
        ...extra,
      }),
    site: (id, kind, name, col, row) =>
      node(id, kind, name, col, row, {
        path: `packages/${kebab(name)}`,
        build: { command: "npm run build", output: "dist" },
      }),
    edge: (kind, from, to, props = {}) => {
      const e = makeEdge({ kind, from, to, props });
      edges.push(e);
      return e;
    },
    route: (from, to, route, auth) => {
      const e = makeEdge({
        kind: "route",
        from,
        to,
        props: { route, ...(auth ? { auth } : {}) },
      });
      edges.push(e);
      return e;
    },
    link: (from, to) => {
      const e = makeEdge({ kind: "link", from, to, props: {} });
      edges.push(e);
      return e;
    },
    sub: (from, to) => {
      const e = makeEdge({ kind: "subscribe", from, to, props: {} });
      edges.push(e);
      return e;
    },
    sched: (from, to) => {
      const e = makeEdge({ kind: "schedule", from, to, props: {} });
      edges.push(e);
      return e;
    },
    ref: (from, to, prop) => {
      const e = makeEdge({ kind: "ref", from, to, props: { prop } });
      edges.push(e);
      return e;
    },
    url: (from, to) => {
      const e = makeEdge({ kind: "url", from, to, props: {} });
      edges.push(e);
      return e;
    },
    group: (id, label, x, y, width, height, memberIds, tone = "neutral") => {
      shapes.push({
        id,
        type: "group",
        label,
        position: { x, y },
        size: { width, height },
        tone,
      });
      for (const m of memberIds) members[m] = id;
    },
    note: (id, label, x, y, width = 360, height = 96) => {
      shapes.push({
        id,
        type: "note",
        label,
        position: { x, y },
        size: { width, height },
      });
    },
    waive: (target, code, category, reason) => {
      pendingWaivers.push({ target, code, category, reason });
    },
    build: () => {
      const hasCfGroup = shapes.some((s) => s.type === "group" && s.id === "g_cf");
      const awsGroup = shapes.find((s) => s.type === "group" && s.id === "g_aws");
      if (hasCfGroup && awsGroup) {
        awsGroup.tone = "private";
        for (const n of nodes) {
          if (n.kind.startsWith("aws.") && !members[n.id]) {
            members[n.id] = "g_aws";
          }
        }
        const nonAuthAws = nodes.filter((n) => n.kind.startsWith("aws.") && n.kind !== "aws.Auth");
        if (nonAuthAws.length > 0) {
          const firstAwsX = Math.min(...nonAuthAws.map((n) => n.position.x));
          for (const n of nodes) {
            if (n.kind === "aws.Auth" && n.position.x < firstAwsX) {
              n.position.x = firstAwsX;
            }
          }
        }
        const cfNodes = nodes.filter((n) => members[n.id] === "g_cf");
        const awsNodes = nodes.filter((n) => members[n.id] === "g_aws");
        if (cfNodes.length > 0 && awsNodes.length > 0) {
          const maxCfX = Math.max(...cfNodes.map((n) => n.position.x));
          const minAwsX = Math.min(...awsNodes.map((n) => n.position.x));
          const minGap = 380;
          if (minAwsX < maxCfX + minGap) {
            const deltaX = maxCfX + minGap - minAwsX;
            for (const n of awsNodes) n.position.x += deltaX;
          }
        }
      }

      const NODE_W = 192;
      const NODE_H = 92;
      for (const s of shapes) {
        if (s.type !== "group") continue;
        const memberNodes = nodes.filter((n) => members[n.id] === s.id);
        if (memberNodes.length === 0) continue;
        const padX = s.id === "g_aws" ? 52 : 36;
        const padTop = s.id === "g_aws" ? 74 : 52;
        const padBottom = s.id === "g_aws" ? 44 : 32;
        const minX = Math.min(...memberNodes.map((n) => n.position.x));
        const maxX = Math.max(...memberNodes.map((n) => n.position.x)) + NODE_W;
        const minY = Math.min(...memberNodes.map((n) => n.position.y));
        const maxY = Math.max(...memberNodes.map((n) => n.position.y)) + NODE_H;
        s.position = { x: minX - padX, y: minY - padTop };
        s.size = {
          width: maxX - minX + padX * 2,
          height: maxY - minY + padTop + padBottom,
        };
      }

      if (nodes.length > 0) {
        const groupShapes = shapes.filter((s) => s.type === "group");
        const maxBottom = Math.max(
          ...nodes.map((n) => n.position.y + NODE_H),
          ...groupShapes.map((g) => g.position.y + g.size.height),
        );
        for (const s of shapes) {
          if (s.type === "note" && s.position.y < maxBottom + 36) {
            s.position = { x: s.position.x, y: maxBottom + 36 };
          }
        }
      }

      const diagram: Diagram = {
        title: opts.title,
        shapes,
        members,
        steps: {},
      };
      const waivers: SecurityWaiver[] = pendingWaivers.map((w) => ({
        target: w.target,
        code: w.code,
        about: waiverFingerprint(nodes, edges, w.target),
        category: w.category,
        reason: w.reason,
      }));
      return {
        version: 1,
        app: {
          name: opts.name,
          region: opts.region ?? "eu-west-1",
          home: opts.home ?? "aws",
          clouds: opts.clouds,
        },
        nodes,
        edges,
        diagram,
        ...(waivers.length > 0 ? { security: { waivers } } : {}),
      };
    },
  };
}

// ============================================================================
// 1. Media & Video Streaming — YouTube / Netflix
// ============================================================================

function youtubeAws(): Graph {
  const b = buildStack({
    name: "youtube-aws",
    title: "YouTube / Netflix VOD Streaming (AWS)",
    clouds: ["aws"],
  });
  const web = b.site("n1", "aws.StaticSite", "VodWeb", 0, 0);
  const cdn = b.node("n2", "aws.Router", "StreamCdn", 0, 1);
  const auth = b.auth("n3", 0, 2);
  const api = b.node("n4", "aws.ApiGatewayV2", "VodApi", 1, 0);
  const uploadFn = b.fn("n5", "UploadInit", 2, 0);
  const searchFn = b.fn("n6", "VideoSearch", 2, 1);
  const rawBucket = b.node("n7", "aws.Bucket", "RawUploads", 3, 0);
  const ingestFn = b.fn("n8", "IngestTrigger", 4, 0);
  const topic = b.node("n9", "aws.SnsTopic", "IngestFanout", 4, 1);
  const transcoder = b.fn("n10", "HlsTranscoder", 5, 0, {
    memory: "2048 MB",
    timeout: "15 minutes",
  });
  const moderator = b.fn("n11", "ContentModerator", 5, 2, { timeout: "2 minutes" });
  const hlsBucket = b.node("n12", "aws.Bucket", "EncodedHls", 3, 2);
  const index = b.node("n13", "aws.OpenSearch", "VideoCatalog", 3, 1);

  b.url(web, api);
  b.url(web, auth);
  b.route(cdn, api, "/api/*");
  const hlsEdge = b.route(cdn, hlsBucket, "/hls/*");
  b.waive(
    hlsEdge.id,
    "router-bucket-exposed",
    "public-read",
    "Encoded HLS video chunks served globally via CloudFront CDN",
  );
  b.route(api, uploadFn, "POST /videos/upload", "jwt");
  b.route(api, searchFn, "GET /videos/search", "jwt");
  b.link(uploadFn, rawBucket);
  b.sub(rawBucket, ingestFn);
  b.link(ingestFn, topic);
  b.sub(topic, transcoder);
  b.sub(topic, moderator);
  b.link(transcoder, rawBucket);
  b.link(transcoder, hlsBucket);
  b.link(transcoder, index);
  b.link(moderator, rawBucket);
  b.link(moderator, index);
  b.link(searchFn, index);

  b.group(
    "g1",
    "Parallel Upload Transcoding (HLS) & Moderation Pipeline",
    800,
    -60,
    620,
    430,
    [rawBucket, ingestFn, topic, transcoder, moderator],
    "private",
  );
  b.note(
    "note1",
    "HlsTranscoder invokes AWS Elemental MediaConvert (720p–4K HLS) & ContentModerator calls Amazon Rekognition via IAM permissions.",
    -20,
    380,
    520,
    84,
  );
  return b.build();
}

function youtubeHybrid(): Graph {
  const b = buildStack({
    name: "youtube-hybrid",
    title: "YouTube / Netflix VOD (Hybrid Cloudflare Edge + AWS Core)",
    clouds: ["aws", "cloudflare"],
  });
  // Cloudflare Edge
  const web = b.site("cf0", "cloudflare.StaticSite", "VodWeb", -1, 0);
  const edge = b.worker("cf1", "StreamingEdge", 0, 0);
  const searchKv = b.node("cf2", "cloudflare.Kv", "HotSearchKv", 1, -1);
  const hlsR2 = b.node("cf3", "cloudflare.Bucket", "HlsVideoR2", 1, 0);

  // AWS Core
  const auth = b.auth("n1", 1, 2);
  const api = b.node("n2", "aws.ApiGatewayV2", "VodApi", 2, 1);
  const uploadFn = b.fn("n3", "UploadInit", 3, 0);
  const searchFn = b.fn("n4", "VideoSearch", 3, 2);
  const rawBucket = b.node("n5", "aws.Bucket", "RawUploads", 4, 0);
  const ingestFn = b.fn("n6", "IngestTrigger", 5, 0);
  const topic = b.node("n7", "aws.SnsTopic", "IngestFanout", 5, 1);
  const transcoder = b.fn("n8", "HlsTranscoder", 6, 0, {
    memory: "2048 MB",
    timeout: "15 minutes",
  });
  const moderator = b.fn("n9", "ContentModerator", 6, 2, { timeout: "2 minutes" });
  const index = b.node("n10", "aws.OpenSearch", "VideoCatalog", 4, 2);

  b.url(web, edge);
  b.url(web, auth);
  b.waive(
    edge,
    "worker-url-public",
    "public-read",
    "StreamingEdge is the public edge entrypoint for VodWeb; protected writes forward JWT to VodApi",
  );
  b.link(edge, searchKv);
  b.link(edge, hlsR2);
  b.link(edge, api);

  b.route(api, uploadFn, "POST /videos/upload", "jwt");
  b.route(api, searchFn, "GET /videos/search", "jwt");
  b.link(uploadFn, rawBucket);
  b.sub(rawBucket, ingestFn);
  b.link(ingestFn, topic);
  b.sub(topic, transcoder);
  b.sub(topic, moderator);
  b.link(transcoder, rawBucket);
  b.link(transcoder, hlsR2);
  b.link(transcoder, index);
  b.link(moderator, rawBucket);
  b.link(moderator, index);
  b.link(searchFn, index);

  b.group(
    "g_cf",
    "Cloudflare Global Edge ($0 Egress R2 HLS + Edge Search Cache)",
    -40,
    -190,
    540,
    310,
    [edge, searchKv, hlsR2],
    "public",
  );
  b.group(
    "g_aws",
    "AWS Core (4K Ingest, Parallel Transcoding & OpenSearch)",
    520,
    -60,
    1440,
    430,
    [api, uploadFn, searchFn, rawBucket, ingestFn, topic, transcoder, moderator, index],
    "cloud",
  );
  b.note(
    "note1",
    "Hybrid FinOps Win: Transcoded HLS chunks are stored in Cloudflare R2 (HlsVideoR2), eliminating petabyte-scale AWS S3 video egress charges.",
    -40,
    390,
    560,
    84,
  );
  return b.build();
}

// ============================================================================
// 2. Social & Real-Time — Twitter / X
// ============================================================================

function twitterAws(): Graph {
  const b = buildStack({
    name: "twitter-aws",
    title: "Twitter / X Hybrid Fan-Out Feed (AWS)",
    clouds: ["aws"],
  });
  const web = b.site("n0", "aws.StaticSite", "TimelineWeb", -1, 0);
  const auth = b.auth("n1", 0, 2);
  const api = b.node("n2", "aws.ApiGatewayV2", "TimelineApi", 0, 0);
  const postFn = b.fn("n3", "PostTweet", 1, 0);
  const readFn = b.fn("n4", "ReadTimeline", 1, 2);
  const tweetQueue = b.node("n5", "aws.Queue", "TweetFanoutQueue", 2, 0);
  const fanoutFn = b.fn("n6", "FanOutWorker", 3, 0);
  const vpc = b.node("n7", "aws.Vpc", "CacheVpc", 4, 3);
  const cache = b.node("n8", "aws.Redis", "TimelineCache", 4, 2);
  const tweets = b.table("n9", "Tweets", "tweetId", 4, 0);
  const followers = b.table("n10", "Followers", "userId", 4, 1);
  const stream = b.node("n11", "aws.KinesisStream", "HashtagStream", 2, -1);
  const trendFn = b.fn("n12", "TrendAggregator", 3, -1);
  const archiveFn = b.fn("n13", "ArchiveWriter", 3, -2);
  const archiveBucket = b.node("n14", "aws.Bucket", "TweetArchive", 4, -2);

  b.url(web, api);
  b.url(web, auth);
  b.ref(cache, vpc, "vpc");
  b.route(api, postFn, "POST /tweets", "jwt");
  b.route(api, readFn, "GET /timeline", "jwt");
  b.link(postFn, tweetQueue);
  b.link(postFn, stream);
  b.sub(tweetQueue, fanoutFn);
  b.link(fanoutFn, tweets);
  b.link(fanoutFn, followers);
  b.link(fanoutFn, cache);
  b.link(readFn, cache);
  b.link(readFn, tweets);
  b.link(readFn, followers);
  b.sub(stream, trendFn);
  b.link(trendFn, cache);
  b.sub(stream, archiveFn);
  b.link(archiveFn, archiveBucket);

  b.note(
    "note1",
    "Hybrid Fan-Out: Regular posters (<1K followers) fan out on write to TimelineCache; celebrity posts merge on read from Tweets.",
    -20,
    400,
    540,
    84,
  );
  return b.build();
}

function twitterHybrid(): Graph {
  const b = buildStack({
    name: "twitter-hybrid",
    title: "Twitter / X Edge Celebrity Merger (Hybrid Cloudflare + AWS)",
    clouds: ["aws", "cloudflare"],
  });
  // Cloudflare Edge
  const web = b.site("cf0", "cloudflare.StaticSite", "TimelineWeb", -1, 0);
  const edge = b.worker("cf1", "EdgeFeedMerger", 0, 0);
  const celebKv = b.node("cf2", "cloudflare.Kv", "CelebrityAndTrendsKv", 1, -1);
  const mediaR2 = b.node("cf3", "cloudflare.Bucket", "TweetMediaR2", 1, -2);

  // AWS Core (eliminates AWS Redis + VPC)
  const auth = b.auth("n1", 1, 2);
  const api = b.node("n2", "aws.ApiGatewayV2", "TimelineApi", 1, 1);
  const postFn = b.fn("n3", "PostTweet", 2, 0);
  const readFn = b.fn("n4", "ReadTimeline", 2, 2);
  const tweetQueue = b.node("n5", "aws.Queue", "TweetFanoutQueue", 3, 0);
  const fanoutFn = b.fn("n6", "FanOutWorker", 4, 0);
  const tweets = b.table("n7", "Tweets", "tweetId", 5, 0);
  const followers = b.table("n8", "Followers", "userId", 5, 1);
  const stream = b.node("n9", "aws.KinesisStream", "HashtagStream", 3, -1);
  const trendSync = b.fn("n10", "TrendEdgeSync", 4, -1);

  b.url(web, edge);
  b.url(web, auth);
  b.waive(
    edge,
    "worker-url-public",
    "public-read",
    "EdgeFeedMerger is the public edge entrypoint for TimelineWeb; protected mutations forward JWT to TimelineApi",
  );
  b.link(edge, celebKv);
  b.link(edge, mediaR2);
  b.link(edge, api);

  b.route(api, postFn, "POST /tweets", "jwt");
  b.route(api, readFn, "GET /timeline", "jwt");
  b.link(postFn, tweetQueue);
  b.link(postFn, stream);
  b.sub(tweetQueue, fanoutFn);
  b.link(fanoutFn, tweets);
  b.link(fanoutFn, followers);
  b.link(fanoutFn, celebKv);
  b.link(readFn, tweets);
  b.link(readFn, followers);
  b.sub(stream, trendSync);
  b.link(trendSync, celebKv);
  b.link(trendSync, mediaR2);

  b.group(
    "g_cf",
    "Cloudflare Global Edge (Celebrity KV Merge & $0 Egress Media)",
    -40,
    -320,
    540,
    430,
    [edge, celebKv, mediaR2],
    "public",
  );
  b.group(
    "g_aws",
    "AWS Core (Async SQS Fan-Out, DynamoDB Feeds & Kinesis Trends)",
    520,
    -190,
    1140,
    560,
    [postFn, readFn, tweetQueue, fanoutFn, tweets, followers, stream, trendSync],
    "cloud",
  );
  b.note(
    "note1",
    "EdgeFeedMerger merges <24h celebrity posts & #Trending from Cloudflare KV at the edge, eliminating always-on AWS ElastiCache Redis clusters.",
    -40,
    390,
    560,
    84,
  );
  return b.build();
}

// ============================================================================
// 3. Social & Real-Time — WhatsApp / Telegram
// ============================================================================

function whatsappAws(): Graph {
  const b = buildStack({
    name: "whatsapp-aws",
    title: "WhatsApp / Telegram Bi-Directional Messaging (AWS)",
    clouds: ["aws"],
  });
  const web = b.site("n0", "aws.StaticSite", "ChatWeb", -1, 1);
  const ws = b.node("n1", "aws.ApiGatewayWebSocket", "ChatSocket", 0, 1);
  const connectFn = b.fn("n2", "AuthorizeConnect", 1, 0);
  const routerFn = b.fn("n3", "SocketIngress", 1, 1);
  const msgQueue = b.node("n4", "aws.Queue", "MessageQueue", 2, 0);
  const dlq = b.node("n5", "aws.Queue", "UndeliveredDlq", 2, -1);
  const ackQueue = b.node("n6", "aws.Queue", "ReadReceiptQueue", 2, 1);
  const pingQueue = b.node("n7", "aws.Queue", "PresenceHeartbeatQueue", 2, 2);
  const deliverFn = b.fn("n8", "DeliveryWorker", 3, 0);
  const dlqFn = b.fn("n9", "OfflineRetryWorker", 3, -1);
  const ackFn = b.fn("n10", "ReceiptWorker", 3, 1);
  const presenceFn = b.fn("n11", "PresenceWorker", 3, 2);
  const messages = b.table("n12", "Messages", "messageId", 4, 0);
  const presence = b.table("n13", "UserPresence", "userId", 4, 2);

  b.route(ws, connectFn, "$connect", "iam");
  b.route(ws, routerFn, "sendMessage");
  b.route(ws, routerFn, "ackRead");
  b.route(ws, routerFn, "heartbeat");
  b.link(routerFn, msgQueue);
  b.link(routerFn, ackQueue);
  b.link(routerFn, pingQueue);
  b.sub(msgQueue, deliverFn);
  b.link(deliverFn, messages);
  b.link(deliverFn, presence);
  b.link(deliverFn, ws);
  b.link(deliverFn, dlq);
  b.sub(dlq, dlqFn);
  b.link(dlqFn, messages);
  b.sub(ackQueue, ackFn);
  b.link(ackFn, messages);
  b.link(ackFn, ws);
  b.sub(pingQueue, presenceFn);
  b.link(presenceFn, presence);

  b.note(
    "note1",
    "Decoupled SQS queues buffer spiky chat storms, ✓✓ read receipts, and 10s presence pings before writing to DynamoDB.",
    -20,
    390,
    540,
    84,
  );
  return b.build();
}

function whatsappHybrid(): Graph {
  const b = buildStack({
    name: "whatsapp-hybrid",
    title: "WhatsApp / Telegram Hibernating Edge Chat (Hybrid CF + AWS)",
    clouds: ["aws", "cloudflare"],
  });
  // Cloudflare Edge
  const web = b.site("cf0", "cloudflare.StaticSite", "ChatWeb", -1, 0);
  const edge = b.worker("cf1", "WssEdgeGateway", 0, 0);
  const chatDo = b.node("cf2", "cloudflare.DurableObject", "ChatRoomCoordinator", 1, -1, {
    className: "ChatRoomCoordinator",
  });
  const mediaR2 = b.node("cf3", "cloudflare.Bucket", "EncryptedMediaR2", 1, 1);
  const cfOutbox = b.node("cf4", "cloudflare.Queue", "EdgeOutboxQueue", 1, 0);
  const bridge = b.worker("cf5", "OutboxBridgeWorker", 2, 0);

  // AWS Core
  const awsQueue = b.node("n1", "aws.Queue", "DurableHistoryQueue", 3, 0);
  const awsDlq = b.node("n2", "aws.Queue", "UndeliveredDlq", 3, 1);
  const persistFn = b.fn("n3", "HistoryPersister", 4, 0);
  const dlqFn = b.fn("n4", "OfflinePushWorker", 4, 1);
  const messages = b.table("n5", "Messages", "messageId", 5, 0);
  const presence = b.table("n6", "UserPresence", "userId", 5, 1);

  b.url(web, edge);
  b.waive(
    edge,
    "worker-url-public",
    "public-read",
    "WssEdgeGateway is the public WebSocket edge entrypoint for ChatWeb; authenticates socket upgrades in the Worker",
  );
  b.link(edge, chatDo);
  b.link(edge, mediaR2);
  b.link(edge, cfOutbox);
  b.sub(cfOutbox, bridge);
  b.link(bridge, awsQueue);

  b.sub(awsQueue, persistFn);
  b.link(persistFn, messages);
  b.link(persistFn, presence);
  b.link(persistFn, awsDlq);
  b.sub(awsDlq, dlqFn);
  b.link(dlqFn, messages);

  b.group(
    "g_cf",
    "Cloudflare Global Edge (Durable Object WebSocket Hibernation & R2 Media)",
    -40,
    -190,
    820,
    430,
    [edge, chatDo, mediaR2, cfOutbox, bridge],
    "public",
  );
  b.group(
    "g_aws",
    "AWS Core (Durable Message History & Offline Push Retry)",
    800,
    -60,
    840,
    310,
    [awsQueue, awsDlq, persistFn, dlqFn, messages, presence],
    "cloud",
  );
  b.note(
    "note1",
    "Durable Objects WebSocket Hibernation holds millions of idle sockets at the edge without per-minute API Gateway connection charges.",
    -40,
    300,
    560,
    84,
  );
  return b.build();
}

// ============================================================================
// 4. Social & Real-Time — Tinder
// ============================================================================

function tinderAws(): Graph {
  const b = buildStack({
    name: "tinder-aws",
    title: "Tinder Geo-Radius Match & Chat (AWS)",
    clouds: ["aws"],
  });
  const web = b.site("n0", "aws.StaticSite", "SwipeWeb", -1, 0);
  const auth = b.auth("n1", 0, 2);
  const api = b.node("n2", "aws.ApiGatewayV2", "SwipeApi", 0, 0);
  const ws = b.node("n3", "aws.ApiGatewayWebSocket", "MatchChatSocket", 0, 3);
  const swipeFn = b.fn("n4", "SwipeAndDeckService", 1, 0);
  const photos = b.node("n5", "aws.Bucket", "ProfilePhotos", 2, -1);
  const photoIdx = b.fn("n6", "PhotoPathIndexer", 3, -1);
  const geoSearch = b.node("n7", "aws.OpenSearch", "GeoProfilesIndex", 3, 0);
  const vpc = b.node("n8", "aws.Vpc", "CacheVpc", 3, 2);
  const deckCache = b.node("n9", "aws.Redis", "MatchDecksCache", 2, 1);
  const matches = b.table("n10", "MatchesAndChats", "matchId", 2, 3);
  const mlCron = b.node("n11", "aws.CronV2", "TinVecSchedule", 4, 1, {
    schedule: "rate(1 hour)",
  });
  const mlBatch = b.fn("n12", "RecommendationBatch", 4, 0, {
    memory: "2048 MB",
    timeout: "10 minutes",
  });
  const wsAuth = b.fn("n13", "ChatConnectAuth", 1, 3);
  const chatFn = b.fn("n14", "ChatMessageHandler", 1, 4);

  b.url(web, api);
  b.url(web, auth);
  b.ref(deckCache, vpc, "vpc");
  b.route(api, swipeFn, "GET /deck", "jwt");
  b.route(api, swipeFn, "POST /swipes", "jwt");
  b.link(swipeFn, photos);
  b.link(swipeFn, deckCache);
  b.link(swipeFn, geoSearch);
  b.link(swipeFn, matches);
  b.sub(photos, photoIdx);
  b.link(photoIdx, geoSearch);
  b.sched(mlCron, mlBatch);
  b.link(mlBatch, geoSearch);
  b.link(mlBatch, matches);
  b.link(mlBatch, deckCache);
  b.route(ws, wsAuth, "$connect", "iam");
  b.route(ws, chatFn, "sendMessage");
  b.link(chatFn, matches);
  b.link(chatFn, ws);

  b.note(
    "note1",
    "GeoProfilesIndex (OpenSearch) handles lat/lon radius queries while RecommendationBatch pre-computes ranked swipe decks into Redis.",
    520,
    380,
    560,
    84,
  );
  return b.build();
}

function tinderHybrid(): Graph {
  const b = buildStack({
    name: "tinder-hybrid",
    title: "Tinder Zero-Egress Photos & Per-Match DO Chat (Hybrid CF + AWS)",
    clouds: ["aws", "cloudflare"],
  });
  // Cloudflare Edge
  const web = b.site("cf0", "cloudflare.StaticSite", "SwipeWeb", -1, 0);
  const edge = b.worker("cf1", "SwipeEdgeGateway", 0, 0);
  const photosR2 = b.node("cf2", "cloudflare.Bucket", "ProfilePhotosR2", 1, -1);
  const matchDo = b.node("cf3", "cloudflare.DurableObject", "MatchChatRoom", 1, 1, {
    className: "MatchChatRoom",
  });

  // AWS Core
  const auth = b.auth("n1", 1, 2);
  const api = b.node("n2", "aws.ApiGatewayV2", "DiscoveryApi", 2, 0);
  const swipeFn = b.fn("n3", "SwipeAndDeckService", 3, 0);
  const geoSearch = b.node("n4", "aws.OpenSearch", "GeoProfilesIndex", 4, 0);
  const vpc = b.node("n5", "aws.Vpc", "CacheVpc", 4, 2);
  const deckCache = b.node("n6", "aws.Redis", "MatchDecksCache", 3, 1);
  const matches = b.table("n7", "MatchesArchive", "matchId", 3, 2);
  const mlCron = b.node("n8", "aws.CronV2", "TinVecSchedule", 5, 1, {
    schedule: "rate(1 hour)",
  });
  const mlBatch = b.fn("n9", "RecommendationBatch", 5, 0, {
    memory: "2048 MB",
    timeout: "10 minutes",
  });

  b.url(web, edge);
  b.url(web, auth);
  b.waive(
    edge,
    "worker-url-public",
    "public-read",
    "SwipeEdgeGateway is the public edge entrypoint for SwipeWeb; verifies OpenAuth JWT before forwarding to DiscoveryApi",
  );
  b.ref(deckCache, vpc, "vpc");
  b.link(edge, photosR2);
  b.link(edge, matchDo);
  b.link(edge, api);
  b.link(edge, matches);

  b.route(api, swipeFn, "GET /deck", "jwt");
  b.route(api, swipeFn, "POST /swipes", "jwt");
  b.link(swipeFn, deckCache);
  b.link(swipeFn, geoSearch);
  b.link(swipeFn, matches);
  b.sched(mlCron, mlBatch);
  b.link(mlBatch, geoSearch);
  b.link(mlBatch, matches);
  b.link(mlBatch, deckCache);

  b.group(
    "g_cf",
    "Cloudflare Edge ($0 Egress Swipe Photos & Per-Match Durable Object Chat)",
    -40,
    -190,
    540,
    430,
    [edge, photosR2, matchDo],
    "public",
  );
  b.group(
    "g_aws",
    "AWS Core (OpenSearch Geo-Radius, TinVec ML Batch & DynamoDB)",
    520,
    -60,
    1140,
    430,
    [api, swipeFn, geoSearch, vpc, deckCache, matches, mlCron, mlBatch],
    "cloud",
  );
  return b.build();
}

// ============================================================================
// 5. E-Commerce — Amazon.com / Flipkart
// ============================================================================

function ecommerceAws(): Graph {
  const b = buildStack({
    name: "ecommerce-aws",
    title: "Amazon / Flipkart E-Commerce Marketplace (AWS)",
    clouds: ["aws"],
  });
  const web = b.site("n1", "aws.StaticSite", "StorefrontWeb", 0, 0);
  const router = b.node("n2", "aws.Router", "MarketplaceCdn", 0, 1, { waf: true });
  const auth = b.auth("n3", 0, 2);
  const media = b.node("n4", "aws.Bucket", "ProductMedia", 1, 2);
  const api = b.node("n5", "aws.ApiGatewayV2", "MarketplaceApi", 1, 0);
  const catalogFn = b.fn("n6", "CatalogReader", 2, -1);
  const cartEnqueueFn = b.fn("n7", "AddToCartApi", 2, 0);
  const checkoutFn = b.fn("n8", "OrderCheckout", 2, 1);
  const cartQueue = b.node("n9", "aws.Queue", "CartWriteQueue", 3, 0);
  const cartWriter = b.fn("n10", "CartProcessor", 4, 0);
  const vpc = b.node("n11", "aws.Vpc", "CommerceVpc", 4, 2);
  const redis = b.node("n12", "aws.Redis", "HotProductCache", 3, -1);
  const catalog = b.table("n13", "ProductCatalog", "productId", 4, -1);
  const aurora = b.node("n14", "aws.Aurora", "OrdersAurora", 5, 1, {
    engine: "postgres",
    scaling: { min: "0 ACU", max: "4 ACU" },
  });
  const holdCron = b.node("n15", "aws.CronV2", "StaleCartSweep", 4, 3, {
    schedule: "rate(1 hour)",
  });
  const releaseFn = b.fn("n16", "ReleaseStaleStock", 5, 3);

  b.ref(redis, vpc, "vpc");
  b.ref(aurora, vpc, "vpc");
  b.url(web, api);
  b.url(web, auth);
  b.route(router, api, "/api/*");
  const mediaEdge = b.route(router, media, "/images/*");
  b.waive(
    mediaEdge.id,
    "router-bucket-exposed",
    "public-read",
    "Public product thumbnails served globally through CloudFront + WAF",
  );
  b.route(api, catalogFn, "GET /products", "jwt");
  b.route(api, cartEnqueueFn, "POST /cart", "jwt");
  b.route(api, checkoutFn, "POST /orders", "jwt");
  b.link(catalogFn, redis);
  b.link(catalogFn, catalog);
  b.link(cartEnqueueFn, cartQueue);
  b.sub(cartQueue, cartWriter);
  b.link(cartWriter, aurora);
  b.link(checkoutFn, aurora);
  b.link(checkoutFn, catalog);
  b.sched(holdCron, releaseFn);
  b.link(releaseFn, aurora);

  b.note(
    "note1",
    "Sync Reads vs. Async Writes: Cart mutations buffer in SQS (CartWriteQueue) so flash-sale spikes never saturate Aurora ACID inventory.",
    -20,
    400,
    560,
    84,
  );
  return b.build();
}

function ecommerceHybrid(): Graph {
  const b = buildStack({
    name: "ecommerce-hybrid",
    title: "Amazon / Flipkart Flash-Sale Edge + ACID Core (Hybrid CF + AWS)",
    clouds: ["aws", "cloudflare"],
  });
  // Cloudflare Edge
  const web = b.site("cf0", "cloudflare.StaticSite", "StorefrontWeb", -1, 0);
  const edge = b.worker("cf1", "StorefrontEdge", 0, 0);
  const catalogKv = b.node("cf2", "cloudflare.Kv", "HotCatalogKv", 1, -1);
  const mediaR2 = b.node("cf3", "cloudflare.Bucket", "ProductImagesR2", 1, -2);
  const cfCartQueue = b.node("cf4", "cloudflare.Queue", "EdgeCartBuffer", 1, 0);
  const cartBridge = b.worker("cf5", "CartForwarder", 2, 0);

  // AWS Core (eliminates AWS Redis + CloudFront/S3 media egress)
  const auth = b.auth("n1", 1, 2);
  const api = b.node("n2", "aws.ApiGatewayV2", "CommerceApi", 2, 1);
  const catalogFn = b.fn("n3", "CatalogOrigin", 3, -1);
  const checkoutFn = b.fn("n4", "OrderCheckout", 3, 1);
  const awsCartQueue = b.node("n5", "aws.Queue", "CartWriteQueue", 3, 0);
  const cartWriter = b.fn("n6", "CartProcessor", 4, 0);
  const catalog = b.table("n7", "ProductCatalog", "productId", 4, -1);
  const vpc = b.node("n8", "aws.Vpc", "CommerceVpc", 4, 2);
  const aurora = b.node("n9", "aws.Aurora", "OrdersAurora", 5, 1, {
    engine: "postgres",
    scaling: { min: "0 ACU", max: "4 ACU" },
  });
  const holdCron = b.node("n10", "aws.CronV2", "StaleCartSweep", 4, 3, {
    schedule: "rate(1 hour)",
  });
  const releaseFn = b.fn("n11", "ReleaseStaleStock", 5, 3);

  b.url(web, edge);
  b.url(web, auth);
  b.waive(
    edge,
    "worker-url-public",
    "public-read",
    "StorefrontEdge is the public edge entrypoint for StorefrontWeb; forwards authenticated checkout calls to CommerceApi",
  );
  b.ref(aurora, vpc, "vpc");
  b.link(edge, catalogKv);
  b.link(edge, mediaR2);
  b.link(edge, cfCartQueue);
  b.link(edge, api);
  b.sub(cfCartQueue, cartBridge);
  b.link(cartBridge, awsCartQueue);

  b.route(api, catalogFn, "GET /products", "jwt");
  b.route(api, checkoutFn, "POST /orders", "jwt");
  b.link(catalogFn, catalog);
  b.sub(awsCartQueue, cartWriter);
  b.link(cartWriter, aurora);
  b.link(checkoutFn, aurora);
  b.link(checkoutFn, catalog);
  b.sched(holdCron, releaseFn);
  b.link(releaseFn, aurora);

  b.group(
    "g_cf",
    "Cloudflare Edge (Bot Shield, KV Catalog Cache, $0 Egress Images & Cart Buffer)",
    -40,
    -320,
    820,
    430,
    [edge, catalogKv, mediaR2, cfCartQueue, cartBridge],
    "public",
  );
  b.group(
    "g_aws",
    "AWS Core (Two-Stage SQS Cart Drain & ACID Aurora Inventory)",
    800,
    -190,
    860,
    680,
    [catalogFn, checkoutFn, awsCartQueue, cartWriter, catalog, vpc, aurora, holdCron, releaseFn],
    "cloud",
  );
  return b.build();
}

// ============================================================================
// 6. Multi-Tenant SaaS — Shopify
// ============================================================================

function shopifyAws(): Graph {
  const b = buildStack({
    name: "shopify-aws",
    title: "Shopify Multi-Tenant Storefront SaaS (AWS)",
    clouds: ["aws"],
  });
  const web = b.site("n0", "aws.StaticSite", "MerchantWeb", -1, 1);
  const router = b.node("n1", "aws.Router", "MerchantEdgeCdn", 0, 1, { waf: true });
  const vpc = b.node("n2", "aws.Vpc", "TenantVpc", 1, 3);
  const cluster = b.node("n3", "aws.Cluster", "MultiStoreCluster", 1, 2);
  const service = b.node("n4", "aws.Service", "StorefrontService", 1, 1, {
    cpu: "0.5 vCPU",
    memory: "1 GB",
    scaling: { min: 2, max: 10 },
  });
  const cache = b.node("n5", "aws.Redis", "ProductCache", 2, 0);
  const catalog = b.table("n6", "PerStoreCatalog", "storeProductId", 2, 1);
  const ordersDb = b.node("n7", "aws.Aurora", "SharedOrdersDb", 2, 2, {
    engine: "mysql",
    scaling: { min: "0 ACU", max: "4 ACU" },
  });
  const stream = b.node("n8", "aws.KinesisStream", "StoreClickstream", 2, -1);
  const lakeFn = b.fn("n9", "ClickstreamIngest", 3, -1);
  const lake = b.node("n10", "aws.Bucket", "AnalyticsDataLake", 4, -1);

  b.ref(cluster, vpc, "vpc");
  b.ref(service, cluster, "cluster");
  b.ref(cache, vpc, "vpc");
  b.ref(ordersDb, vpc, "vpc");

  const storeRoute = b.route(router, service, "/*");
  b.waive(
    storeRoute.id,
    "router-service-exposed",
    "public-read",
    "Public merchant storefronts & per-tenant checkout session validation inside StorefrontService",
  );
  b.link(service, cache);
  b.link(service, catalog);
  b.link(service, ordersDb);
  b.link(service, stream);
  b.sub(stream, lakeFn);
  b.link(lakeFn, lake);

  b.note(
    "note1",
    "Shared container compute (MultiStoreCluster) + SharedOrdersDb keep $29/mo merchant plans profitable; encrypt tenant rows with per-store KMS keys.",
    -20,
    460,
    580,
    84,
  );
  return b.build();
}

function shopifyHybrid(): Graph {
  const b = buildStack({
    name: "shopify-hybrid",
    title: "Shopify Custom Domains & Edge Storefronts (Hybrid CF + AWS)",
    clouds: ["aws", "cloudflare"],
  });
  // Cloudflare Edge
  const web = b.site("cf0", "cloudflare.StaticSite", "MerchantWeb", -1, 0);
  const edge = b.worker("cf1", "SaasDomainRouter", 0, 0);
  const themeKv = b.node("cf2", "cloudflare.Kv", "MerchantThemeKv", 1, -1);
  const mediaR2 = b.node("cf3", "cloudflare.Bucket", "StorefrontMediaR2", 1, -2);
  const clickQueue = b.node("cf4", "cloudflare.Queue", "EdgeClickstream", 1, 0);
  const lakeSync = b.worker("cf5", "LakeIcebergWriter", 2, 0);

  // AWS Core
  const auth = b.auth("n1", 1, 2);
  const api = b.node("n2", "aws.ApiGatewayV2", "MerchantCheckoutApi", 2, 1);
  const checkoutProxy = b.fn("n3", "CheckoutGateway", 3, 1);
  const vpc = b.node("n4", "aws.Vpc", "TenantVpc", 3, 3);
  const cluster = b.node("n5", "aws.Cluster", "MultiStoreCluster", 3, 2);
  const service = b.node("n6", "aws.Service", "StoreCoreService", 4, 1, {
    cpu: "0.5 vCPU",
    memory: "1 GB",
    scaling: { min: 2, max: 10 },
  });
  const catalog = b.table("n7", "PerStoreCatalog", "storeProductId", 5, 1);
  const ordersDb = b.node("n8", "aws.Aurora", "SharedOrdersDb", 5, 2, {
    engine: "mysql",
    scaling: { min: "0 ACU", max: "4 ACU" },
  });
  const lake = b.node("n9", "aws.Bucket", "AnalyticsDataLake", 3, 0);

  b.ref(cluster, vpc, "vpc");
  b.ref(service, cluster, "cluster");
  b.ref(ordersDb, vpc, "vpc");

  b.url(web, edge);
  b.url(web, auth);
  b.waive(
    edge,
    "worker-url-public",
    "public-read",
    "SaasDomainRouter is the public custom-domain edge entrypoint for MerchantWeb; forwards authenticated checkout to MerchantCheckoutApi",
  );
  b.link(edge, themeKv);
  b.link(edge, mediaR2);
  b.link(edge, clickQueue);
  b.link(edge, api);
  b.sub(clickQueue, lakeSync);
  b.link(lakeSync, lake);

  b.route(api, checkoutProxy, "POST /checkout", "jwt");
  b.link(checkoutProxy, service);
  b.link(service, catalog);
  b.link(service, ordersDb);

  b.group(
    "g_cf",
    "Cloudflare for SaaS Edge (100K+ Custom TLS Domains, Theme KV & R2 Media)",
    -40,
    -320,
    820,
    430,
    [edge, themeKv, mediaR2, clickQueue, lakeSync],
    "public",
  );
  b.group(
    "g_aws",
    "AWS Core (Multi-Tenant ECS/Fargate Checkout & Shared ACID Aurora)",
    800,
    -60,
    860,
    560,
    [checkoutProxy, vpc, cluster, service, catalog, ordersDb, lake],
    "cloud",
  );
  return b.build();
}

// ============================================================================
// 7. High-Concurrency Ticketing — Ticketmaster / Fandango
// ============================================================================

function ticketmasterAws(): Graph {
  const b = buildStack({
    name: "ticketmaster-aws",
    title: "Ticketmaster / Fandango Two-Segment Seat Booking (AWS)",
    clouds: ["aws"],
  });
  const web = b.site("n0", "aws.StaticSite", "TicketmasterWeb", -1, 0);
  const auth = b.auth("n1", 0, 1);
  // Segment 1: Unpredictable High-Read Catalog
  const catalogApi = b.node("n2", "aws.ApiGatewayV2", "EventDetailsApi", 1, -1);
  const detailsFn = b.fn("n3", "ShowDetailsService", 2, -1);
  const vpc = b.node("n4", "aws.Vpc", "BookingVpc", 3, 2);
  const showCache = b.node("n5", "aws.Redis", "HotShowCache", 3, -1);
  const events = b.table("n6", "EventCatalog", "eventId", 4, -1);

  // Segment 2: Finite-Inventory 5-Min ACID Row Locking
  const bookingApi = b.node("n7", "aws.ApiGatewayV2", "SeatBookingApi", 1, 1);
  const lockFn = b.fn("n8", "LockSeat5Min", 2, 1);
  const confirmFn = b.fn("n9", "ConfirmTicketOrder", 2, 2);
  const seatsDb = b.node("n10", "aws.Aurora", "SeatInventoryDb", 4, 1, {
    engine: "postgres",
    scaling: { min: "0 ACU", max: "4 ACU" },
  });
  const holdCron = b.node("n11", "aws.CronV2", "ExpiredHoldSweep", 3, 3, {
    schedule: "rate(1 minute)",
  });
  const releaseFn = b.fn("n12", "ReleaseExpiredLocks", 4, 3);

  b.url(web, catalogApi);
  b.url(web, auth);
  b.ref(showCache, vpc, "vpc");
  b.ref(seatsDb, vpc, "vpc");

  b.route(catalogApi, detailsFn, "GET /events/{id}", "jwt");
  b.link(detailsFn, showCache);
  b.link(detailsFn, events);

  b.route(bookingApi, lockFn, "POST /seats/lock", "jwt");
  b.route(bookingApi, confirmFn, "POST /bookings/confirm", "jwt");
  b.link(lockFn, seatsDb);
  b.link(confirmFn, seatsDb);
  b.sched(holdCron, releaseFn);
  b.link(releaseFn, seatsDb);

  b.group(
    "g_seg1",
    "Segment 1: High-Read Event Catalog (Redis + DynamoDB)",
    240,
    -190,
    1140,
    190,
    [catalogApi, detailsFn, showCache, events],
    "public",
  );
  b.group(
    "g_seg2",
    "Segment 2: Finite Seat Reservation (5-Min ACID Row Locks on Aurora)",
    240,
    70,
    1140,
    430,
    [bookingApi, lockFn, confirmFn, vpc, seatsDb, holdCron, releaseFn],
    "private",
  );
  return b.build();
}

function ticketmasterHybrid(): Graph {
  const b = buildStack({
    name: "ticketmaster-hybrid",
    title: "Ticketmaster Waiting Room Edge + ACID Seat Locks (Hybrid CF + AWS)",
    clouds: ["aws", "cloudflare"],
  });
  // Cloudflare Edge
  const web = b.site("cf0", "cloudflare.StaticSite", "TicketmasterWeb", -1, 0);
  const edge = b.worker("cf1", "OnSaleEdgeGate", 0, 0);
  const showKv = b.node("cf2", "cloudflare.Kv", "ShowDetailsKv", 1, -1);
  const waitingDo = b.node("cf3", "cloudflare.DurableObject", "VirtualWaitingRoom", 1, 1, {
    className: "VirtualWaitingRoom",
  });

  // AWS Core (eliminates AWS Redis)
  const auth = b.auth("n1", 1, 2);
  const catalogApi = b.node("n2", "aws.ApiGatewayV2", "CatalogOriginApi", 2, -1);
  const detailsFn = b.fn("n3", "ShowDetailsOrigin", 3, -1);
  const events = b.table("n4", "EventCatalog", "eventId", 4, -1);

  const bookingApi = b.node("n5", "aws.ApiGatewayV2", "SeatBookingApi", 2, 1);
  const lockFn = b.fn("n6", "LockSeat5Min", 3, 1);
  const confirmFn = b.fn("n7", "ConfirmTicketOrder", 3, 2);
  const vpc = b.node("n8", "aws.Vpc", "BookingVpc", 4, 2);
  const seatsDb = b.node("n9", "aws.Aurora", "SeatInventoryDb", 5, 1, {
    engine: "postgres",
    scaling: { min: "0 ACU", max: "4 ACU" },
  });
  const holdCron = b.node("n10", "aws.CronV2", "ExpiredHoldSweep", 4, 3, {
    schedule: "rate(1 minute)",
  });
  const releaseFn = b.fn("n11", "ReleaseExpiredLocks", 5, 3);

  b.ref(seatsDb, vpc, "vpc");

  b.url(web, edge);
  b.url(web, auth);
  b.waive(
    edge,
    "worker-url-public",
    "public-read",
    "OnSaleEdgeGate is the public waiting-room edge entrypoint for TicketmasterWeb; verifies Turnstile & JWT before forwarding to AWS Core APIs",
  );
  b.link(edge, showKv);
  b.link(edge, waitingDo);
  b.link(edge, catalogApi);
  b.link(edge, bookingApi);

  b.route(catalogApi, detailsFn, "GET /events/{id}", "jwt");
  b.link(detailsFn, events);

  b.route(bookingApi, lockFn, "POST /seats/lock", "jwt");
  b.route(bookingApi, confirmFn, "POST /bookings/confirm", "jwt");
  b.link(lockFn, seatsDb);
  b.link(confirmFn, seatsDb);
  b.sched(holdCron, releaseFn);
  b.link(releaseFn, seatsDb);

  b.group(
    "g_cf",
    "Cloudflare Edge (Turnstile Bot Shield, FIFO Waiting Room DO & Show KV)",
    -40,
    -190,
    540,
    430,
    [edge, showKv, waitingDo],
    "public",
  );
  b.group(
    "g_aws",
    "AWS Core (Catalog Origin & 5-Min ACID Row-Locked Aurora Inventory)",
    520,
    -190,
    1140,
    680,
    [
      catalogApi,
      detailsFn,
      events,
      bookingApi,
      lockFn,
      confirmFn,
      vpc,
      seatsDb,
      holdCron,
      releaseFn,
    ],
    "cloud",
  );
  b.note(
    "note1",
    "Attach cloudflare.Hyperdrive + sst.Secret to OnSaleEdgeGate when pooling direct edge TCP connections into SeatInventoryDb.",
    -40,
    380,
    540,
    84,
  );
  return b.build();
}

// ============================================================================
// 8. High-Throughput Core — URL Shortener (TinyURL / Bit.ly)
// ============================================================================

function urlShortenerAws(): Graph {
  const b = buildStack({
    name: "url-shortener-aws",
    title: "URL Shortener — Base62 Counter Ranges (AWS)",
    clouds: ["aws"],
  });
  const web = b.site("n0", "aws.StaticSite", "ShortenerWeb", -1, 0);
  const router = b.node("n1", "aws.Router", "ShortLinkCdn", 0, 0);
  const auth = b.auth("n2", 0, 2);
  const api = b.node("n3", "aws.ApiGatewayV2", "ShortenerApi", 1, 0);
  const shortenFn = b.fn("n4", "CreateShortUrl", 2, -1);
  const redirectFn = b.fn("n5", "ResolveRedirect", 2, 1);
  const vpc = b.node("n6", "aws.Vpc", "CacheVpc", 3, 2);
  const cache = b.node("n7", "aws.Redis", "HotUrlCache", 3, 1);
  const ranges = b.table("n8", "CounterRanges", "rangeId", 3, -1);
  const urls = b.table("n9", "ShortUrls", "shortCode", 4, 0);
  const clickQueue = b.node("n10", "aws.Queue", "ClickEventsQueue", 3, 3);
  const clickFn = b.fn("n11", "ClickAnalyticsWorker", 4, 3);

  b.url(web, api);
  b.url(web, auth);
  b.ref(cache, vpc, "vpc");
  b.route(router, api, "/*");
  b.route(api, shortenFn, "POST /shorten", "jwt");
  const redirectRoute = b.route(api, redirectFn, "GET /{code}");
  b.waive(
    redirectRoute.id,
    "route-unauthenticated",
    "public-read",
    "Public short-URL 301/302 redirect endpoint",
  );
  b.link(shortenFn, ranges);
  b.link(shortenFn, urls);
  b.link(shortenFn, cache);
  b.link(redirectFn, cache);
  b.link(redirectFn, urls);
  b.link(redirectFn, clickQueue);
  b.sub(clickQueue, clickFn);
  b.link(clickFn, urls);

  b.note(
    "note1",
    "Lock-free Base62 IDs (62^7 ≈ 3.5T URLs): CreateShortUrl claims 1M counter ranges atomically from CounterRanges — zero collision retries.",
    -20,
    400,
    560,
    84,
  );
  return b.build();
}

function urlShortenerHybrid(): Graph {
  const b = buildStack({
    name: "url-shortener-hybrid",
    title: "URL Shortener — <10ms Global KV Redirects (Hybrid CF + AWS)",
    clouds: ["aws", "cloudflare"],
  });
  // Cloudflare Edge (99% read traffic served at edge in <10ms, zero AWS Redis)
  const web = b.site("cf0", "cloudflare.StaticSite", "ShortenerWeb", -1, 0);
  const edge = b.worker("cf1", "RedirectEdgeWorker", 0, 0);
  const linksKv = b.node("cf2", "cloudflare.Kv", "GlobalShortLinksKv", 1, -1);
  const clickQueue = b.node("cf3", "cloudflare.Queue", "EdgeClickTelemetry", 1, 0);
  const clickWorker = b.worker("cf4", "ClickRollupWorker", 2, 0);

  // AWS Core (1% write path + DynamoDB Stream sync to CF KV)
  const auth = b.auth("n1", 1, 2);
  const api = b.node("n2", "aws.ApiGatewayV2", "ShortenWriteApi", 2, 1);
  const shortenFn = b.fn("n3", "CreateShortUrl", 3, 1);
  const ranges = b.table("n4", "CounterRanges", "rangeId", 4, 2);
  const urls = b.table("n5", "ShortUrls", "shortCode", 4, 1, { stream: "new-image" });
  const kvSyncFn = b.fn("n6", "DynamoToKvSync", 5, 0);

  b.url(web, edge);
  b.url(web, auth);
  b.waive(
    edge,
    "worker-url-public",
    "public-read",
    "RedirectEdgeWorker is the public redirect edge entrypoint for ShortenerWeb; authenticated link creation forwards JWT to ShortenWriteApi",
  );
  b.link(edge, linksKv);
  b.link(edge, clickQueue);
  b.link(edge, api);
  b.sub(clickQueue, clickWorker);
  b.link(clickWorker, urls);

  b.route(api, shortenFn, "POST /shorten", "jwt");
  b.link(shortenFn, ranges);
  b.link(shortenFn, urls);
  b.sub(urls, kvSyncFn);
  b.link(kvSyncFn, linksKv);

  b.group(
    "g_cf",
    "Cloudflare Global Edge (99% Redirects in <10ms from KV + Async Click Queue)",
    -40,
    -190,
    820,
    310,
    [edge, linksKv, clickQueue, clickWorker],
    "public",
  );
  b.group(
    "g_aws",
    "AWS Core (Base62 Range Allocation & DynamoDB Stream -> KV Sync)",
    520,
    70,
    1140,
    310,
    [api, shortenFn, ranges, urls, kvSyncFn],
    "cloud",
  );
  return b.build();
}

// ============================================================================
// Master Registry (4 Quick Starters + 16 Reference System Designs)
// ============================================================================

const RAW_ARCHITECTURE_TEMPLATES: readonly Omit<ArchitectureTemplate, "doc">[] = [
  // --- Quick Starters ---
  {
    id: "orders",
    name: "Orders API",
    shortLabel: "Orders (AWS)",
    category: "starter",
    variant: "aws",
    summary:
      "ApiGatewayV2, Lambda, DynamoDB, S3, SQS & Cron — includes an unauthenticated route to try the 1-click security fix.",
    highlights: ["ApiGatewayV2", "Lambda", "DynamoDB", "SQS", "S3"],
    graph: sample,
  },
  {
    id: "links",
    name: "Links App",
    shortLabel: "Links (Cloudflare)",
    category: "starter",
    variant: "cloudflare",
    summary: "Cloudflare Worker API, KV namespace, and StaticSite — zero AWS account required.",
    highlights: ["Worker", "KV", "StaticSite"],
    graph: sampleCloudflare,
  },
  {
    id: "hybrid",
    name: "Hybrid Edge + AWS",
    shortLabel: "Hybrid (AWS + Cloudflare)",
    category: "starter",
    variant: "hybrid",
    summary:
      "Cloudflare StaticSite + edge Worker + KV cache fronting an OpenAuth-protected serverless AWS Orders backend.",
    highlights: ["CF StaticSite", "CF Worker + KV", "OpenAuth", "ApiGatewayV2", "DynamoDB"],
    graph: sampleHybrid,
  },
  {
    id: "empty",
    name: "Blank Stack",
    shortLabel: "Empty",
    category: "starter",
    variant: "empty",
    summary: "Start from a clean SST v4 canvas with AWS and Cloudflare enabled.",
    highlights: ["Blank canvas"],
    graph: emptyGraph("empty"),
  },

  // --- 1. Media & Video Streaming ---
  {
    id: "youtube-aws",
    name: "YouTube / Netflix VOD (AWS)",
    shortLabel: "YouTube / Netflix (AWS)",
    category: "media",
    variant: "aws",
    systemKey: "youtube",
    summary:
      "4K S3 upload ingest fanning out via SNS to parallel HLS transcoding & content moderation, served via CloudFront + OpenSearch.",
    highlights: ["Router CDN", "S3", "SNS Fan-Out", "OpenSearch", "StaticSite"],
    diagramRef: "examples/architectures/aws/youtube-netflix.drawio",
    graph: youtubeAws(),
  },
  {
    id: "youtube-hybrid",
    name: "YouTube / Netflix VOD (Hybrid)",
    shortLabel: "YouTube / Netflix (Hybrid)",
    category: "media",
    variant: "hybrid",
    systemKey: "youtube",
    summary:
      "Eliminates petabyte-scale S3 video egress by storing transcoded HLS chunks in Cloudflare R2 ($0 egress) with KV search cache.",
    highlights: ["CF R2 ($0 Egress)", "CF Worker", "CF KV", "SNS Fan-Out", "OpenSearch"],
    diagramRef: "examples/architectures/hybrid-cloudflare-aws/youtube-netflix.drawio",
    graph: youtubeHybrid(),
  },

  // --- 2. Social & Real-Time Messaging ---
  {
    id: "twitter-aws",
    name: "Twitter / X Social Feed (AWS)",
    shortLabel: "Twitter / X (AWS)",
    category: "social",
    variant: "aws",
    systemKey: "twitter",
    summary:
      "Hybrid fan-out-on-write (SQS -> Redis + DynamoDB) with celebrity merge-on-read and Kinesis #hashtag trending + S3 archival.",
    highlights: ["ApiGatewayV2", "SQS", "Redis", "DynamoDB", "Kinesis"],
    diagramRef: "examples/architectures/aws/twitter.drawio",
    graph: twitterAws(),
  },
  {
    id: "twitter-hybrid",
    name: "Twitter / X Social Feed (Hybrid)",
    shortLabel: "Twitter / X (Hybrid)",
    category: "social",
    variant: "hybrid",
    systemKey: "twitter",
    summary:
      "Merges <24h celebrity posts & #Trending from Cloudflare KV at the edge, eliminating always-on AWS Redis clusters.",
    highlights: ["CF Worker", "CF KV", "CF R2", "SQS Fan-Out", "Kinesis"],
    diagramRef: "examples/architectures/hybrid-cloudflare-aws/twitter.drawio",
    graph: twitterHybrid(),
  },
  {
    id: "whatsapp-aws",
    name: "WhatsApp / Telegram Chat (AWS)",
    shortLabel: "WhatsApp / Telegram (AWS)",
    category: "social",
    variant: "aws",
    systemKey: "whatsapp",
    summary:
      "Bi-directional WebSocket API decoupled via SQS queues (+ DLQ) for message delivery, ✓✓ read receipts, and 10s presence.",
    highlights: ["WebSocket API", "4x SQS + DLQ", "Lambda", "DynamoDB"],
    diagramRef: "examples/architectures/aws/whatsapp-telegram.drawio",
    graph: whatsappAws(),
  },
  {
    id: "whatsapp-hybrid",
    name: "WhatsApp / Telegram Chat (Hybrid)",
    shortLabel: "WhatsApp / Telegram (Hybrid)",
    category: "social",
    variant: "hybrid",
    systemKey: "whatsapp",
    summary:
      "Cloudflare Durable Objects WebSocket Hibernation holds idle sockets at near-zero cost, buffering history via Queues -> AWS SQS -> DynamoDB.",
    highlights: ["Durable Objects", "CF Queues", "CF R2", "AWS SQS + DLQ", "DynamoDB"],
    diagramRef: "examples/architectures/hybrid-cloudflare-aws/whatsapp-telegram.drawio",
    graph: whatsappHybrid(),
  },
  {
    id: "tinder-aws",
    name: "Tinder Geo-Match & Chat (AWS)",
    shortLabel: "Tinder (AWS)",
    category: "social",
    variant: "aws",
    systemKey: "tinder",
    summary:
      "S3 photo upload indexing into OpenSearch lat/lon geo-radius search, hourly ML match-deck cache in Redis, and WebSocket chat.",
    highlights: ["OpenSearch Geo", "Redis Decks", "S3", "WebSocket API", "CronV2 ML"],
    diagramRef: "examples/architectures/aws/tinder.drawio",
    graph: tinderAws(),
  },
  {
    id: "tinder-hybrid",
    name: "Tinder Geo-Match & Chat (Hybrid)",
    shortLabel: "Tinder (Hybrid)",
    category: "social",
    variant: "hybrid",
    systemKey: "tinder",
    summary:
      "Zero-egress swipe photos on Cloudflare R2 and per-match Durable Object WebSocket chat backed by AWS OpenSearch geo-matching.",
    highlights: ["CF R2 Photos", "Durable Objects", "OpenSearch Geo", "Redis Decks", "DynamoDB"],
    diagramRef: "examples/architectures/hybrid-cloudflare-aws/tinder.drawio",
    graph: tinderHybrid(),
  },

  // --- 3. E-Commerce, Marketplaces & Ticketing ---
  {
    id: "ecommerce-aws",
    name: "Amazon / Flipkart Store (AWS)",
    shortLabel: "Amazon / Flipkart (AWS)",
    category: "commerce",
    variant: "aws",
    systemKey: "ecommerce",
    summary:
      "WAF-protected CloudFront storefront, Redis + DynamoDB catalog reads, async SQS cart write buffering, and ACID Aurora orders.",
    highlights: ["Router + WAF", "StaticSite", "Redis", "SQS Cart", "Aurora PG"],
    diagramRef: "examples/architectures/aws/amazon-flipkart.drawio",
    graph: ecommerceAws(),
  },
  {
    id: "ecommerce-hybrid",
    name: "Amazon / Flipkart Store (Hybrid)",
    shortLabel: "Amazon / Flipkart (Hybrid)",
    category: "commerce",
    variant: "hybrid",
    systemKey: "ecommerce",
    summary:
      "Edge KV catalog cache, $0 egress R2 product images, and two-stage Cloudflare Queues -> AWS SQS cart buffering before ACID Aurora.",
    highlights: ["CF Worker", "CF KV + R2", "CF Queues -> SQS", "DynamoDB", "Aurora PG"],
    diagramRef: "examples/architectures/hybrid-cloudflare-aws/amazon-flipkart.drawio",
    graph: ecommerceHybrid(),
  },
  {
    id: "shopify-aws",
    name: "Shopify Multi-Tenant SaaS (AWS)",
    shortLabel: "Shopify SaaS (AWS)",
    category: "commerce",
    variant: "aws",
    systemKey: "shopify",
    summary:
      "Shared multi-store ECS Fargate cluster behind CloudFront WAF, Redis + DynamoDB catalog, shared ACID Aurora MySQL, and Kinesis data lake.",
    highlights: ["Router + WAF", "ECS Service", "Redis", "Aurora MySQL", "Kinesis -> S3"],
    diagramRef: "examples/architectures/aws/shopify.drawio",
    graph: shopifyAws(),
  },
  {
    id: "shopify-hybrid",
    name: "Shopify Multi-Tenant SaaS (Hybrid)",
    shortLabel: "Shopify SaaS (Hybrid)",
    category: "commerce",
    variant: "hybrid",
    systemKey: "shopify",
    summary:
      "Custom merchant domains & theme caching at Cloudflare edge with R2 media and Queues clickstream, fronting AWS Fargate & ACID Aurora.",
    highlights: ["CF Worker", "CF KV + R2", "CF Queues", "ECS Service", "Aurora MySQL"],
    diagramRef: "examples/architectures/hybrid-cloudflare-aws/shopify.drawio",
    graph: shopifyHybrid(),
  },
  {
    id: "ticketmaster-aws",
    name: "Ticketmaster Seat Booking (AWS)",
    shortLabel: "Ticketmaster (AWS)",
    category: "commerce",
    variant: "aws",
    systemKey: "ticketmaster",
    summary:
      "Two-segment isolation: high-read show catalog (Redis + DynamoDB) separated from 5-minute ACID row-locked seat inventory on Aurora.",
    highlights: ["2x ApiGatewayV2", "Redis", "DynamoDB", "Aurora PG Locks", "1m Hold Sweep"],
    diagramRef: "examples/architectures/aws/ticketmaster-fandango.drawio",
    graph: ticketmasterAws(),
  },
  {
    id: "ticketmaster-hybrid",
    name: "Ticketmaster Seat Booking (Hybrid)",
    shortLabel: "Ticketmaster (Hybrid)",
    category: "commerce",
    variant: "hybrid",
    systemKey: "ticketmaster",
    summary:
      "Virtual Waiting Room Durable Object & KV show cache absorb 100K-user on-sale bursts at edge before hitting AWS Aurora ACID seat locks.",
    highlights: ["Waiting Room DO", "CF KV", "CF Worker", "DynamoDB", "Aurora PG Locks"],
    diagramRef: "examples/architectures/hybrid-cloudflare-aws/ticketmaster-fandango.drawio",
    graph: ticketmasterHybrid(),
  },

  // --- 4. High-Throughput Core Systems ---
  {
    id: "url-shortener-aws",
    name: "URL Shortener — TinyURL (AWS)",
    shortLabel: "URL Shortener (AWS)",
    category: "core",
    variant: "aws",
    systemKey: "url-shortener",
    summary:
      "Lock-free 1M Base62 counter ranges (62^7 ≈ 3.5T IDs), Redis hot redirect cache, DynamoDB store, and async SQS click analytics.",
    highlights: ["Router CDN", "ApiGatewayV2", "Redis", "2x DynamoDB", "SQS Clicks"],
    diagramRef: "examples/architectures/aws/url-shortener.drawio",
    graph: urlShortenerAws(),
  },
  {
    id: "url-shortener-hybrid",
    name: "URL Shortener — TinyURL (Hybrid)",
    shortLabel: "URL Shortener (Hybrid)",
    category: "core",
    variant: "hybrid",
    systemKey: "url-shortener",
    summary:
      "Serves 99% of global redirects in <10ms from Cloudflare KV (no AWS Redis), with DynamoDB Streams syncing new Base62 links to KV.",
    highlights: ["CF Worker", "CF KV (<10ms)", "CF Queues", "DynamoDB Streams", "Lambda Sync"],
    diagramRef: "examples/architectures/hybrid-cloudflare-aws/url-shortener.drawio",
    graph: urlShortenerHybrid(),
  },
] as const;

export const ARCHITECTURE_TEMPLATES: readonly ArchitectureTemplate[] =
  RAW_ARCHITECTURE_TEMPLATES.map((tpl) => ({
    ...tpl,
    doc: TEMPLATE_DOCS[tpl.id],
  }));

/** Renders a full Markdown architecture specification / README for a template. */
export function templateToMarkdown(tpl: ArchitectureTemplate, stackName?: string): string {
  const variantLabel =
    tpl.variant === "hybrid"
      ? "Hybrid Cloudflare Edge + AWS Core"
      : tpl.variant === "cloudflare"
        ? "Cloudflare Edge"
        : tpl.variant === "aws"
          ? "AWS Serverless"
          : "Multi-Cloud SST v4";
  return renderTemplateMarkdown({
    title: tpl.name,
    variantLabel,
    summary: tpl.summary,
    doc: tpl.doc,
    nodes: tpl.graph.nodes,
    stackName,
  });
}

export const STARTER_TEMPLATES: readonly ArchitectureTemplate[] = ARCHITECTURE_TEMPLATES.filter(
  (t) => t.category === "starter",
);

export const REFERENCE_TEMPLATES: readonly ArchitectureTemplate[] = ARCHITECTURE_TEMPLATES.filter(
  (t) => t.category !== "starter",
);

export const TEMPLATE_BY_ID: ReadonlyMap<StarterId, ArchitectureTemplate> = new Map(
  ARCHITECTURE_TEMPLATES.map((t) => [t.id, t]),
);

export function isStarterId(value: unknown): value is StarterId {
  return (
    value === "sample" || (typeof value === "string" && TEMPLATE_BY_ID.has(value as StarterId))
  );
}

/**
 * Instantiates a fresh, deep-cloned `Graph` for `starter` with `app.name = appName`
 * and normalized `home` / `clouds` settings.
 */
export function createStarterGraph(
  starter: StarterId | "sample" | undefined,
  appName: string,
): Graph {
  const id: StarterId = !starter || starter === "sample" ? "orders" : starter;
  if (id === "empty") {
    const g = emptyGraph(appName);
    g.app.home = "aws";
    g.app.clouds = ["aws", "cloudflare"];
    g.app.templateId = "empty";
    return g;
  }
  const tpl = TEMPLATE_BY_ID.get(id) ?? TEMPLATE_BY_ID.get("orders")!;
  const graph = structuredClone(tpl.graph);
  graph.app.name = appName;
  graph.app.templateId = tpl.id;
  graph.app.home = tpl.variant === "cloudflare" ? "cloudflare" : "aws";
  graph.app.clouds =
    tpl.variant === "aws"
      ? ["aws"]
      : tpl.variant === "cloudflare"
        ? ["cloudflare"]
        : ["aws", "cloudflare"];
  return graph;
}
