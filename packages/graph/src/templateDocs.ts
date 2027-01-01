import type { StarterId } from "./templates";

/**
 * Rich, structured engineering documentation attached to every built-in Ezzo Low template.
 * Used in the Workspace Blueprint Inspector, Markdown export, and generated stack README.md files.
 */
export interface TemplateDoc {
  /** Concise 1-line positioning statement shown on cards & headers. */
  tagline: string;
  /** Architectural context: what engineering problem and scale challenge this system solves. */
  overview: string;
  /** Ordered end-to-end data & request flow through the deployed components. */
  howItWorks: readonly string[];
  /** Concrete real-world products & workloads this architecture fits best. */
  bestFor: readonly string[];
  /** Why choose this cloud topology over its paired AWS/Hybrid sibling (or single-cloud trade-offs). */
  architectureTradeoffs: string;
  /** FinOps, scaling-to-zero, and Zero-Trust security notes engineers should know before deploying. */
  scaleAndCostNotes: readonly string[];
  /** Quick verification steps right after deploying in Dev or Cloud Preview. */
  quickTestSteps: readonly string[];
}

export const TEMPLATE_DOCS: Readonly<Record<StarterId, TemplateDoc>> = {
  orders: {
    tagline: "Serverless AWS order pipeline with async fulfillment & 1-click security demo",
    overview:
      "A clean, production-shaped AWS serverless starter demonstrating synchronous HTTP ingestion, durable NoSQL persistence, S3 receipt storage, SQS-decoupled fulfillment, and scheduled reporting. Intentionally includes one unauthenticated route so you can try Ezzo Low's Security Coach 1-click JWT fix.",
    howItWorks: [
      "API Gateway V2 receives POST /orders and routes to the CreateOrder Lambda function.",
      "CreateOrder persists the order in DynamoDB, writes a receipt object to S3, and publishes a job to the Fulfillment SQS queue.",
      "A dedicated Fulfill Lambda consumes messages from SQS asynchronously, isolating checkout latency from downstream work.",
      "A scheduled Cron job runs periodic reconciliation and reporting against the Orders table.",
    ],
    bestFor: [
      "Learning Ezzo Low's canvas ↔ TypeScript two-way sync",
      "Serverless REST APIs with background job queues",
      "Evaluating FinOps & Security Coach fixes before deploying",
    ],
    architectureTradeoffs:
      "100% AWS serverless with pay-per-request DynamoDB, Lambda, and SQS — zero idle compute servers and single-account IAM simplicity. Pair with Cloudflare edge caching if you need global sub-20ms reads.",
    scaleAndCostNotes: [
      "Scales to $0/mo when idle — every component is pay-per-request.",
      "Open the Security tab to test the 1-click Zero-Trust auth remediation on the public route.",
    ],
    quickTestSteps: [
      "Deploy to Dev or Cloud Preview and copy the ApiGatewayV2 URL from the outputs.",
      "Send a POST /orders request and inspect live Lambda invocations in the Logs tab.",
      "Watch the Fulfillment SQS subscriber process the queued message asynchronously.",
    ],
  },

  links: {
    tagline: "Pure Cloudflare edge API, KV store & StaticSite — zero AWS account needed",
    overview:
      "A lightweight, globally distributed Cloudflare-only stack combining a StaticSite frontend, a Workers API, and Workers KV storage. Runs in 300+ edge PoPs with sub-10ms cold starts and zero AWS credentials required.",
    howItWorks: [
      "The StaticSite frontend is served directly from Cloudflare's global edge network.",
      "Client requests call the Cloudflare Worker API over the bound Worker URL.",
      "The Worker reads and writes link records in Cloudflare KV with global edge replication.",
    ],
    bestFor: [
      "Zero-AWS-account quick prototypes and edge microservices",
      "Read-heavy global apps needing <20ms TTFB everywhere",
      "Bookmark, bio-link, or lightweight SaaS tools",
    ],
    architectureTradeoffs:
      "Eliminates AWS IAM setup and VPC cold starts completely. Trade-off: Workers KV is eventually consistent (~60s global propagation), so strongly consistent ACID transactions belong on D1, Durable Objects, or AWS Aurora.",
    scaleAndCostNotes: [
      "Cloudflare Workers & StaticSite include generous free tiers and zero egress fees.",
      "Ideal first deploy if you only want to connect a Cloudflare API token.",
    ],
    quickTestSteps: [
      "Deploy and open the StaticSite URL from the Preview outputs.",
      "Create a link via the UI or Worker endpoint and verify instant reads from KV.",
      "Inspect edge execution logs in the Logs tab using Cloudflare Workers Observability.",
    ],
  },

  hybrid: {
    tagline:
      "Cloudflare StaticSite + edge Worker & KV cache fronting an OpenAuth-protected AWS Orders core",
    overview:
      "Shows Ezzo Low's signature multi-cloud pattern in a compact, ready-to-test stack: a Cloudflare StaticSite frontend, OpenAuth sign-in, and Cloudflare Workers + KV absorbing global reads at the edge while forwarding authenticated writes and async fulfillment to AWS API Gateway, Lambda, DynamoDB, and SQS.",
    howItWorks: [
      "Users open the EdgeWeb StaticSite on Cloudflare and sign in via the AWS OpenAuth issuer.",
      "Incoming read requests hit the Cloudflare EdgeApi Worker and serve cached data from EdgeCache KV in milliseconds.",
      "Authenticated POST /orders writes go to AWS API Gateway V2 (JWT-verified via OpenAuth) -> CreateOrder Lambda.",
      "CreateOrder persists orders in DynamoDB, writes receipts to S3, and fans out async fulfillment via SQS -> Fulfil Lambda.",
    ],
    bestFor: [
      "Teams exploring multi-cloud SST v4 (Cloudflare + AWS) in one repo",
      "Testing both Cloudflare Workers Observability and AWS CloudWatch Logs together",
      "Cutting AWS API Gateway & data-transfer costs on read-heavy workloads",
    ],
    architectureTradeoffs:
      "Combines Cloudflare's global edge latency and $0 egress with AWS's deep serverless ecosystem and OpenAuth JWT security. Requires both an AWS OIDC deploy role and a Cloudflare API token.",
    scaleAndCostNotes: [
      "Both the Cloudflare edge tier and AWS serverless core scale to zero when idle.",
      "All AWS API routes are protected with OpenAuth JWT verification by default.",
    ],
    quickTestSteps: [
      "Deploy with both AWS and Cloudflare credentials configured in Preview.",
      "Open the EdgeWeb StaticSite URL, sign in via the OpenAuth email-code test page, and invoke POST /orders.",
      "Switch between AWS and Cloudflare sources in the Logs tab to trace requests end-to-end.",
    ],
  },

  empty: {
    tagline: "Clean SST v4 canvas with both AWS and Cloudflare providers ready",
    overview:
      "A blank multi-cloud SST v4 workspace pre-configured with AWS and Cloudflare providers enabled. Drag components from the palette, write infra/app.ts directly, or describe your system to the AI Architect to generate a custom topology.",
    howItWorks: [
      "Add AWS or Cloudflare components from the left palette or via the AI Assistant.",
      "Connect resources with route, link, subscribe, schedule, or url edges — SST permissions and environment bindings sync automatically.",
      "Inspect FinOps cost estimates and Zero-Trust security checks in real time as you build.",
    ],
    bestFor: [
      "Greenfield custom architectures",
      "Importing an existing .drawio or PNG architecture diagram",
      "Prompting the AI Assistant to design a bespoke stack from scratch",
    ],
    architectureTradeoffs:
      "Total flexibility with zero boilerplate components. You choose whether to stay single-cloud (AWS or Cloudflare) or mix both providers in one sst.config.ts.",
    scaleAndCostNotes: ["Starts at $0/mo — FinOps updates live as each component is added."],
    quickTestSteps: [
      "Drop a StaticSite, ApiGatewayV2, or Cloudflare Worker onto the canvas.",
      "Click Preview to generate your GitHub/GitLab workflow and deploy your first stage.",
    ],
  },

  "youtube-aws": {
    tagline: "4K video upload & parallel HLS transcoding pipeline with CloudFront + OpenSearch",
    overview:
      "Models a production VOD streaming platform on AWS. Creators upload raw 4K footage directly to S3, triggering an SNS fan-out that runs HLS transcoding and content moderation in parallel while indexing searchable metadata in OpenSearch and serving streams globally through CloudFront.",
    howItWorks: [
      "Viewers and creators load the VodWeb StaticSite fronted by the StreamCdn CloudFront Router and OpenAuth.",
      "UploadInit issues presigned S3 upload URLs so large 4K files bypass API Gateway limits and land directly in RawUploads S3.",
      "IngestTrigger reacts to new uploads and fans out via IngestFanout SNS to HlsTranscoder and ContentModerator Lambdas in parallel.",
      "HlsTranscoder writes adaptive bitrate HLS segments to EncodedHls S3, served globally via StreamCdn.",
      "VideoSearch queries the OpenSearch VideoCatalog cluster for instant title, tag, and caption discovery.",
    ],
    bestFor: [
      "Video courses, creator platforms, and media-heavy SaaS",
      "Event-driven media transcoding & moderation pipelines",
      "AWS-only compliance environments requiring unified IAM & KMS",
    ],
    architectureTradeoffs:
      "Single-cloud AWS simplicity with CloudFront CDN and OpenSearch. At high video playback volumes, AWS S3 → CloudFront data transfer becomes the dominant cost driver — compare with the Hybrid variant to eliminate video egress using Cloudflare R2.",
    scaleAndCostNotes: [
      "OpenSearch has a baseline idle floor (~$25–$30/mo) even at zero traffic; switch to DynamoDB or Serverless search for hobby budgets.",
      "All API routes are protected with OpenAuth JWT verification by default.",
    ],
    quickTestSteps: [
      "Open the VodWeb StaticSite URL and sign in via the built-in OpenAuth email-code test page.",
      "Call the UploadInit endpoint to verify presigned upload handling and trace the SNS fan-out in Logs.",
    ],
  },

  "youtube-hybrid": {
    tagline: "Zero-egress 4K HLS video delivery on Cloudflare R2 + KV search cache",
    overview:
      "Solves the #1 economic bottleneck of video platforms — bandwidth egress. Keeps AWS's event-driven SNS transcoding and OpenSearch indexing core, while storing transcoded HLS chunks in Cloudflare R2 ($0 egress) and caching hot catalog searches in Cloudflare KV at the edge.",
    howItWorks: [
      "Viewers load VodWeb and stream HLS playlists through the Cloudflare EdgeWorker backed by R2 ($0 egress fees).",
      "Hot search queries are served directly from Cloudflare KV at the edge before falling back to AWS OpenSearch.",
      "Creator uploads go to AWS RawUploads S3, triggering IngestFanout SNS to run HlsTranscoder and ContentModerator in parallel.",
      "HlsTranscoder writes finished HLS chunks directly to Cloudflare R2 for global zero-egress playback.",
    ],
    bestFor: [
      "Bandwidth-intensive VOD, e-learning, and UGC video platforms",
      "Teams replacing expensive S3/CloudFront egress bills with Cloudflare R2",
      "Global audiences needing sub-30ms catalog & manifest loads",
    ],
    architectureTradeoffs:
      "Saves 70–90% on streaming bandwidth at scale by moving HLS storage and delivery to Cloudflare R2 + Workers, while keeping AWS SNS/Lambda/OpenSearch for heavy backend processing.",
    scaleAndCostNotes: [
      "Cloudflare R2 charges $0/GB for egress — growth-tier streaming costs stay dramatically flatter than AWS-only.",
      "OpenSearch remains the primary fixed idle cost on the AWS core; review FinOps nudges to tune instance sizing.",
    ],
    quickTestSteps: [
      "Open the Cloudflare StaticSite URL and authenticate through the OpenAuth test sign-in flow.",
      "Verify edge search caching via the EdgeWorker and inspect both Cloudflare and AWS logs side-by-side.",
    ],
  },

  "twitter-aws": {
    tagline:
      "Hybrid fan-out-on-write social timeline with celebrity merge-on-read & Kinesis trends",
    overview:
      "Implements the classic high-scale social feed architecture on AWS. Normal accounts fan-out tweets asynchronously via SQS into pre-computed Redis timelines for instant reads, while celebrity accounts merge on read to avoid fan-out storms. Real-time #hashtag trending runs over Kinesis Data Streams with S3 archival.",
    howItWorks: [
      "Users authenticate via OpenAuth and post tweets through the FeedApi (API Gateway V2) to PostTweet Lambda.",
      "PostTweet stores the canonical post in DynamoDB and enqueues fan-out work to SQS.",
      "FanOutWorker writes timeline entries into Redis for followers of regular users; HomeTimeline merges celebrity posts on read.",
      "Trending events stream through Kinesis into the TrendAggregator Lambda and archive raw firehose data to S3.",
    ],
    bestFor: [
      "Social networks, activity feeds, and community timelines",
      "High-write event fan-out pipelines with real-time trend analytics",
      "Learning hybrid fan-out-on-write vs. fan-out-on-read patterns",
    ],
    architectureTradeoffs:
      "Keeps the entire timeline cache (Redis), fan-out queue (SQS), and streaming analytics (Kinesis) inside AWS VPC. Always-on Redis adds fixed idle spend — compare with the Hybrid variant to serve celebrity posts & trends from Cloudflare KV without Redis.",
    scaleAndCostNotes: [
      "ElastiCache Redis carries an always-on idle cost (~$15–$25/mo); FinOps flags this transparently with serverless alternatives.",
      "SQS decouples tweet writes from follower fan-out spikes so POST latency stays flat.",
    ],
    quickTestSteps: [
      "Open the FeedWeb StaticSite URL and sign in via OpenAuth.",
      "Post a message, then check the FanOutWorker and TrendAggregator logs in the Logs tab.",
    ],
  },

  "twitter-hybrid": {
    tagline: "Edge-merged celebrity timelines & #Trending on Cloudflare KV — no AWS Redis cluster",
    overview:
      "Replaces always-on AWS Redis clusters with Cloudflare Workers + KV at the edge. The EdgeFeedWorker merges <24h celebrity posts and live #Trending topics directly at the user's nearest PoP, while AWS SQS, DynamoDB, and Kinesis handle durable write fan-out and analytics.",
    howItWorks: [
      "EdgeFeedWorker serves timeline reads at the edge, merging cached celebrity posts and #Trending snapshots from Cloudflare KV.",
      "Media attachments are stored in Cloudflare R2 with zero egress fees for viral image/video posts.",
      "New posts write to AWS FeedApi -> DynamoDB and fan out asynchronously through SQS.",
      "Kinesis streams hashtag activity to TrendAggregator, which pushes fresh trend snapshots to Cloudflare KV.",
    ],
    bestFor: [
      "Read-heavy social feeds with viral celebrity spikes",
      "Teams eliminating fixed ElastiCache Redis idle bills",
      "Media-rich timelines that would otherwise incur steep S3 egress",
    ],
    architectureTradeoffs:
      "Eliminates the always-on AWS Redis cluster and S3 media egress by pushing read-path caching and media to Cloudflare KV + R2, cutting idle & startup monthly spend significantly.",
    scaleAndCostNotes: [
      "Significantly lower idle cost than the AWS-only variant because ElastiCache Redis is removed.",
      "R2 absorbs viral media bandwidth at $0 egress.",
    ],
    quickTestSteps: [
      "Open the Cloudflare StaticSite URL and sign in via OpenAuth.",
      "Read the timeline through EdgeFeedWorker and verify sub-50ms responses from KV.",
    ],
  },

  "whatsapp-aws": {
    tagline: "Bi-directional WebSocket messaging decoupled with 4x SQS queues, DLQ & presence",
    overview:
      "A resilient real-time chat backend built on AWS API Gateway WebSockets. Decouples message ingestion, delivery, read receipts (✓✓), and 10-second presence heartbeats across dedicated SQS queues with a Dead-Letter Queue (DLQ) so traffic bursts never drop messages.",
    howItWorks: [
      "Clients maintain persistent WSS connections to AWS ApiGatewayWebSocket.",
      "Incoming chat messages and receipt events are pushed immediately to dedicated SQS queues (+ DLQ for poison pills).",
      "Delivery and receipt Lambda workers persist chat history to DynamoDB and push real-time frames back to active socket connections.",
      "A Presence handler tracks online/last-seen status with lightweight TTL records in DynamoDB.",
    ],
    bestFor: [
      "1:1 and group chat apps, live support widgets, and team messaging",
      "Guaranteed-delivery messaging systems needing DLQ replayability",
      "AWS-native real-time architectures with zero managed servers",
    ],
    architectureTradeoffs:
      "Fully serverless AWS WebSockets with strict SQS durability. At millions of idle connections, API Gateway WebSocket connection-minute fees accumulate — compare with the Hybrid variant using Cloudflare Durable Objects WebSocket Hibernation.",
    scaleAndCostNotes: [
      "Scales down cleanly at low traffic — no EC2 or Redis clusters required.",
      "Dedicated DLQ ensures failed deliveries can be inspected and replayed safely.",
    ],
    quickTestSteps: [
      "Open the ChatWeb StaticSite URL and authenticate via OpenAuth.",
      "Connect a WebSocket session, send a test message, and trace SQS delivery in the Logs tab.",
    ],
  },

  "whatsapp-hybrid": {
    tagline: "Durable Objects WebSocket Hibernation for millions of near-$0 idle chat sockets",
    overview:
      "Uses Cloudflare Durable Objects with WebSocket Hibernation to hold idle client sockets at the edge for near-zero compute cost, while buffering chat history and receipts through Cloudflare Queues -> AWS SQS -> DynamoDB and storing voice/image attachments in R2 ($0 egress).",
    howItWorks: [
      "Clients connect to a Cloudflare EdgeChatWorker that routes each conversation room to a dedicated Durable Object.",
      "Durable Objects hibernate while sockets are idle (zero billing between messages) and wake instantaneously on incoming frames.",
      "Attachments upload to Cloudflare R2 ($0 egress) while message logs buffer through Cloudflare Queues into AWS SQS + DLQ.",
      "AWS Lambda persists durable, searchable chat history into DynamoDB.",
    ],
    bestFor: [
      "Consumer messaging apps with high concurrent idle connections",
      "Global low-latency chat with photo/voice attachments",
      "Cutting AWS API Gateway WebSocket connection-minute bills by 80%+",
    ],
    architectureTradeoffs:
      "Cloudflare Durable Objects WebSocket Hibernation dramatically outperforms AWS API Gateway WebSockets on idle connection cost and edge latency, while keeping DynamoDB + SQS DLQ as the durable AWS system of record.",
    scaleAndCostNotes: [
      "Hibernating WebSockets only bill for active message processing, not idle open sockets.",
      "R2 removes media egress costs for shared photos and voice notes.",
    ],
    quickTestSteps: [
      "Open the Cloudflare StaticSite URL, sign in via OpenAuth, and establish a chat session.",
      "Watch EdgeChatWorker + AWS persistence logs in real time via the Logs tab.",
    ],
  },

  "tinder-aws": {
    tagline: "Geo-radius OpenSearch discovery, Redis ML match decks & WebSocket chat on AWS",
    overview:
      "Combines geospatial discovery, scheduled ML match-deck pre-computation, and real-time matched chat on AWS. Profile photo uploads to S3 trigger OpenSearch lat/lon indexing, a Cron job refreshes pre-ranked match decks in Redis, and mutual swipes unlock WebSocket chat.",
    howItWorks: [
      "Users upload profile photos directly to S3, triggering indexing of geo-coordinates and preferences into OpenSearch.",
      "An hourly CronV2 ML job computes candidate decks and caches them in Redis for instant swipe responses.",
      "Swipe API records likes/passes in DynamoDB; mutual matches open a conversation over API Gateway WebSockets.",
      "Matched chat messages persist to DynamoDB for cross-device history.",
    ],
    bestFor: [
      "Geo-location dating, networking, and local discovery apps",
      "Swipe/feed experiences backed by pre-computed recommendation decks",
      "Apps combining OpenSearch geo-queries with real-time messaging",
    ],
    architectureTradeoffs:
      "Everything sits inside AWS with OpenSearch geo-distance queries and Redis deck caching. OpenSearch + Redis create a noticeable idle baseline (~$45+/mo) and S3 photo egress grows fast — compare with the Hybrid variant for $0-egress R2 photos and Durable Object chat.",
    scaleAndCostNotes: [
      "Both OpenSearch and ElastiCache Redis have always-on idle floors; review the FinOps panel before leaving a dev stage running.",
      "CronV2 batching keeps swipe-time latency independent of ML ranking time.",
    ],
    quickTestSteps: [
      "Open the MatchWeb StaticSite URL and complete the OpenAuth test sign-in.",
      "Trigger a deck fetch or swipe action and inspect Lambda execution in Logs.",
    ],
  },

  "tinder-hybrid": {
    tagline: "Zero-egress R2 swipe photos + per-match Durable Object chat over AWS OpenSearch geo",
    overview:
      "Moves bandwidth-heavy profile photo delivery to Cloudflare R2 ($0 egress) and per-match real-time chat to hibernating Cloudflare Durable Objects, while keeping AWS OpenSearch for complex geospatial radius matching and Redis/DynamoDB for ML match decks.",
    howItWorks: [
      "Profile photos are served globally from Cloudflare R2 through the EdgeMediaWorker with zero egress fees.",
      "Geo-radius discovery and hourly CronV2 ML match-deck generation run on AWS OpenSearch, Redis, and DynamoDB.",
      "When two users match, a dedicated per-match Cloudflare Durable Object handles low-latency WebSocket chat.",
      "Chat history syncs asynchronously to AWS DynamoDB for durable archival.",
    ],
    bestFor: [
      "Photo-heavy discovery and dating apps with high swipe-per-session bandwidth",
      "Global mobile apps needing low-latency edge media & chat",
      "Reducing S3 photo egress and WebSocket connection costs",
    ],
    architectureTradeoffs:
      "Eliminates S3 photo egress and AWS WebSocket idle costs via Cloudflare R2 + Durable Objects while preserving AWS OpenSearch's mature geospatial query engine.",
    scaleAndCostNotes: [
      "Profile photo bandwidth scales at $0 egress on Cloudflare R2.",
      "AWS OpenSearch and Redis remain the main fixed idle components; destroy preview stages when idle.",
    ],
    quickTestSteps: [
      "Open the Cloudflare StaticSite URL and authenticate with OpenAuth.",
      "Verify edge photo serving and AWS discovery endpoints from the Logs tab.",
    ],
  },

  "ecommerce-aws": {
    tagline:
      "WAF-protected storefront, Redis/DynamoDB catalog, SQS cart buffer & ACID Aurora orders",
    overview:
      "A high-resilience serverless e-commerce architecture separating ultra-fast catalog browsing (Redis + DynamoDB behind CloudFront WAF) from ACID-guaranteed checkout and inventory deduction in Aurora PostgreSQL, buffered by SQS to survive flash-sale spikes.",
    howItWorks: [
      "Shoppers hit the CloudFront Router (+ WAF) serving the StaticSite storefront and routing API traffic.",
      "Catalog reads hit Redis first and fall back to DynamoDB for single-digit millisecond product pages.",
      "Cart updates and checkout intents enqueue to SQS so traffic spikes never overwhelm the relational database.",
      "OrderProcessor Lambda consumes SQS batches and commits ACID order & payment records into Aurora PostgreSQL.",
    ],
    bestFor: [
      "High-traffic retail storefronts and flash-sale marketplaces",
      "Systems needing NoSQL catalog speed + relational ACID checkout",
      "Teams requiring AWS WAF + OpenAuth zero-trust checkout flows",
    ],
    architectureTradeoffs:
      "Proven AWS 3-tier serverless commerce pattern. Aurora Serverless v2 is configured with min 0 ACU auto-pause to avoid idle DB bills, while Redis stays warm for catalog speed — compare with Hybrid to replace Redis with Cloudflare KV + R2 product images.",
    scaleAndCostNotes: [
      "Aurora PostgreSQL defaults to scaling.min = 0 ACU (auto-pauses when idle) to prevent surprise AWS bills.",
      "ElastiCache Redis carries a small always-on floor; FinOps surfaces this clearly with 1-click guidance.",
    ],
    quickTestSteps: [
      "Open the Storefront StaticSite URL and sign in via OpenAuth.",
      "Browse the catalog, submit a cart checkout, and trace SQS -> Aurora order processing in Logs.",
    ],
  },

  "ecommerce-hybrid": {
    tagline:
      "Edge KV catalog, $0-egress R2 product images & 2-stage Queues -> SQS -> Aurora checkout",
    overview:
      "Pushes catalog caching, product image delivery, and flash-sale bot absorption to the Cloudflare edge (Workers + KV + R2 + Queues), feeding a clean AWS SQS -> Aurora PostgreSQL ACID checkout core without needing an AWS Redis cluster.",
    howItWorks: [
      "Cloudflare EdgeStoreWorker serves cached product pages from KV and high-res product images from R2 ($0 egress).",
      "Add-to-cart and checkout events buffer first in Cloudflare Queues at the edge, then bridge to AWS SQS.",
      "AWS OrderProcessor commits ACID transactions into Aurora PostgreSQL (auto-pausing at 0 ACU when idle).",
      "Catalog updates in DynamoDB refresh the Cloudflare KV cache asynchronously.",
    ],
    bestFor: [
      "Image-heavy retail & marketplace apps facing steep CDN/S3 egress",
      "Flash-sale storefronts needing edge shock absorption before AWS",
      "Teams wanting ACID Aurora checkout without paying for idle Redis",
    ],
    architectureTradeoffs:
      "Replaces AWS CloudFront + Redis + S3 image egress with Cloudflare Workers, KV, and R2, lowering both idle and growth-tier bills while keeping Aurora PostgreSQL for rock-solid ACID orders.",
    scaleAndCostNotes: [
      "Aurora PostgreSQL is pre-configured with 0 ACU auto-pause so staging/preview environments don't burn idle DB hours.",
      "R2 serves product galleries at $0 egress even during peak seasonal sales.",
    ],
    quickTestSteps: [
      "Open the Cloudflare StaticSite storefront and sign in via OpenAuth.",
      "Test catalog reads through the EdgeStoreWorker and trace checkout logs across Cloudflare & AWS.",
    ],
  },

  "shopify-aws": {
    tagline:
      "Multi-tenant ECS Fargate SaaS cluster with Redis/DynamoDB catalog, Aurora MySQL & Kinesis lake",
    overview:
      "Models a multi-tenant commerce SaaS platform on AWS. A shared ECS Fargate cluster behind CloudFront WAF serves merchant storefronts, backed by Redis + DynamoDB for tenant catalog reads, shared ACID Aurora MySQL for merchant orders, and a Kinesis -> S3 analytics data lake.",
    howItWorks: [
      "Storefront requests pass through CloudFront Router (+ WAF) to the multi-tenant ECS Fargate service.",
      "Tenant themes and product catalogs read from Redis + DynamoDB keyed by merchant ID.",
      "Checkout and billing writes commit to shared ACID Aurora MySQL (with 0 ACU auto-pause).",
      "Clickstream and storefront events stream via Kinesis into an S3 analytics lake for merchant dashboards.",
    ],
    bestFor: [
      "Multi-tenant SaaS builders and white-label storefront platforms",
      "Containerized workloads (ECS Fargate) paired with serverless data pipelines",
      "Platforms needing real-time merchant analytics via Kinesis -> S3",
    ],
    architectureTradeoffs:
      "ECS Fargate provides predictable container runtime isolation and long-lived connections inside AWS. Compare with the Hybrid variant to offload custom merchant domains, edge theme caching, and media egress to Cloudflare.",
    scaleAndCostNotes: [
      "Aurora MySQL defaults to 0 ACU auto-pause; ECS Fargate and Redis carry baseline running costs while active.",
      "Check the FinOps tab to compare Idle vs. Startup vs. Growth monthly estimates before deploying.",
    ],
    quickTestSteps: [
      "Open the MerchantAdmin StaticSite URL and authenticate via OpenAuth.",
      "Verify storefront routing and inspect ECS / Lambda logs in the Logs tab.",
    ],
  },

  "shopify-hybrid": {
    tagline:
      "Cloudflare edge custom domains, KV themes & R2 media fronting AWS Fargate + Aurora MySQL",
    overview:
      "Combines Cloudflare's edge platform for multi-tenant custom domains, KV theme caching, R2 merchant media ($0 egress), and Queues clickstream ingestion with an AWS ECS Fargate + ACID Aurora MySQL backend.",
    howItWorks: [
      "Cloudflare EdgeTenantWorker resolves custom merchant hostnames and serves cached themes from KV in <15ms.",
      "Merchant product assets and storefront media stream from Cloudflare R2 at $0 egress.",
      "Clickstream events buffer through Cloudflare Queues into AWS analytics without slowing storefront rendering.",
      "Dynamic cart/checkout and admin operations proxy to AWS ECS Fargate and commit to ACID Aurora MySQL.",
    ],
    bestFor: [
      "Multi-tenant SaaS apps supporting thousands of custom customer domains",
      "Storefront builders wanting instant edge theme rendering",
      "Cutting AWS Fargate & bandwidth load by absorbing 90%+ of reads at edge",
    ],
    architectureTradeoffs:
      "Offloads custom-domain TLS, static theme reads, and merchant media bandwidth to Cloudflare while keeping complex multi-tenant business logic and ACID orders on AWS ECS Fargate + Aurora.",
    scaleAndCostNotes: [
      "Aurora MySQL defaults to 0 ACU auto-pause when idle.",
      "Edge KV caching sharply reduces Fargate container replica count needed during merchant sales.",
    ],
    quickTestSteps: [
      "Open the Cloudflare StaticSite URL and sign in via OpenAuth.",
      "Test edge tenant resolution and check both Cloudflare and AWS logs in the Logs tab.",
    ],
  },

  "ticketmaster-aws": {
    tagline: "Two-segment isolation: Redis/DynamoDB show catalog + 5-min Aurora ACID seat locks",
    overview:
      "Prevents double-booked seats under brutal on-sale concurrency by isolating high-read event browsing (ApiGatewayV2 + Redis + DynamoDB) from finite-inventory seat reservation (dedicated BookingApi + Aurora PostgreSQL row-level locks + 1-minute expired-hold sweeper Cron).",
    howItWorks: [
      "Segment 1 (Catalog): BrowseApi serves high-volume event schedules and venue maps from Redis + DynamoDB.",
      "Segment 2 (Booking): BookingApi acquires 5-minute ACID row-level locks on selected seats in Aurora PostgreSQL.",
      "Checkout confirms payment and converts held seats into issued tickets atomically.",
      "A 1-minute HoldSweeper Cron releases abandoned 5-minute holds back to available inventory automatically.",
    ],
    bestFor: [
      "Event ticketing, airline/hotel reservations, and finite-inventory drops",
      "Systems requiring strict ACID no-oversell guarantees under concurrency",
      "Architectures isolating read-heavy discovery from transactional booking",
    ],
    architectureTradeoffs:
      "Clean two-segment blast-radius isolation on AWS. During 100K-user concert on-sales, raw traffic still reaches API Gateway — compare with the Hybrid variant to add a Cloudflare Durable Object Virtual Waiting Room at the edge.",
    scaleAndCostNotes: [
      "Aurora PostgreSQL defaults to 0 ACU auto-pause when idle so dev/preview stages don't rack up DB charges.",
      "Redis keeps catalog browsing fast while keeping Aurora dedicated exclusively to seat-lock transactions.",
    ],
    quickTestSteps: [
      "Open the TicketsWeb StaticSite URL and sign in via the OpenAuth email-code test page.",
      "Browse shows via CatalogApi, place a 5-minute seat hold, and verify HoldSweeper logs.",
    ],
  },

  "ticketmaster-hybrid": {
    tagline:
      "Cloudflare Waiting Room Durable Object absorbing 100K-user bursts before Aurora seat locks",
    overview:
      "Protects finite-inventory ACID seat booking from 100K-user on-sale stampedes. A Cloudflare Durable Object Virtual Waiting Room queues and throttles buyers at the edge, KV caches show catalogs globally, and only admitted buyers reach AWS Aurora PostgreSQL's 5-minute row-locked seat inventory.",
    howItWorks: [
      "Buyers land on TicketsWeb and hit the Cloudflare EdgeGateWorker.",
      "Show catalogs and venue maps serve directly from Cloudflare KV at the edge (no AWS Redis required).",
      "During high-demand drops, the WaitingRoom Durable Object issues fair FIFO queue tokens and meters admission.",
      "Admitted buyers invoke AWS BookingApi to acquire 5-minute ACID row locks in Aurora PostgreSQL; a 1-minute HoldSweeper Cron frees expired holds.",
    ],
    bestFor: [
      "Concert ticketing, sneaker drops, and flash-sale queue rooms",
      "Protecting relational databases from sudden 100x burst traffic",
      "Fair FIFO admission control with zero AWS Redis overhead",
    ],
    architectureTradeoffs:
      "Adds edge-native FIFO surge protection via Durable Objects and replaces AWS Redis with Cloudflare KV, protecting Aurora from connection storms while lowering idle costs.",
    scaleAndCostNotes: [
      "Aurora PostgreSQL defaults to 0 ACU auto-pause when idle.",
      "Eliminates the always-on Redis cluster from the AWS-only variant by caching shows in Cloudflare KV.",
    ],
    quickTestSteps: [
      "Open the TicketsWeb StaticSite URL and sign in via the built-in OpenAuth test page.",
      "Request a queue token from the WaitingRoom edge worker and test a seat reservation.",
    ],
  },

  "url-shortener-aws": {
    tagline:
      "Lock-free 1M Base62 counter ranges (3.5T IDs), Redis redirect cache & SQS click analytics",
    overview:
      "A classic high-throughput core infrastructure design on AWS. Allocates lock-free 1M-ID ranges for collision-free Base62 encoding (62^7 ≈ 3.5 trillion short codes), serves hot redirects from Redis + DynamoDB behind CloudFront, and records click analytics asynchronously via SQS.",
    howItWorks: [
      "ShortenFn allocates lock-free Base62 ID ranges from the CounterRanges DynamoDB table (no global lock contention).",
      "Short code -> target URL mappings persist in DynamoDB and warm the Redis redirect cache.",
      "Incoming GET /:code redirects hit CloudFront -> ApiGatewayV2 -> Redis for low-latency 301/302 responses.",
      "Redirect hits emit click telemetry asynchronously to an SQS queue so analytics never delay the redirect.",
    ],
    bestFor: [
      "Branded link shorteners, QR code platforms, and campaign redirectors",
      "Distributed unique-ID generation & read-heavy caching systems",
      "High-throughput APIs decoupling hot-path latency from analytics writes",
    ],
    architectureTradeoffs:
      "Proves lock-free Base62 ID allocation + Redis caching inside AWS. Always-on Redis adds idle cost and regional redirect latency — compare with the Hybrid variant to serve 99% of redirects in <10ms globally from Cloudflare KV.",
    scaleAndCostNotes: [
      "ElastiCache Redis has an always-on idle floor; SQS and DynamoDB scale cleanly to zero.",
      "Async SQS click ingestion keeps redirect p99 latency flat under viral link spikes.",
    ],
    quickTestSteps: [
      "Open the ShortenerWeb StaticSite URL and sign in via OpenAuth.",
      "Create a short URL, follow the redirect, and verify async click processing in the Logs tab.",
    ],
  },

  "url-shortener-hybrid": {
    tagline:
      "<10ms global redirects from Cloudflare KV with DynamoDB Streams sync & zero AWS Redis",
    overview:
      "Serves 99% of global redirects in <10ms straight from Cloudflare Workers KV across 300+ edge locations — completely removing AWS Redis. AWS DynamoDB handles collision-free Base62 range allocation and Streams automatically replicate new links to KV while Cloudflare Queues buffer click analytics.",
    howItWorks: [
      "Global GET /:code requests hit the Cloudflare EdgeRedirectWorker and resolve in <10ms from Workers KV.",
      "Click telemetry enqueues asynchronously into Cloudflare Queues without adding a single millisecond to the redirect.",
      "New short links are minted on AWS via lock-free Base62 ranges in DynamoDB.",
      "A DynamoDB Stream triggers KvSyncFn Lambda to replicate newly created short codes into Cloudflare KV automatically.",
    ],
    bestFor: [
      "Global URL shorteners, marketing attribution links, and QR platforms",
      "Ultra-low-latency read-heavy edge routing with $0 idle Redis cost",
      "Event-driven AWS DynamoDB Streams -> Cloudflare KV cache replication",
    ],
    architectureTradeoffs:
      "Eliminates the always-on AWS Redis cluster and cuts global redirect latency from ~80ms to <10ms by serving redirects at the Cloudflare edge, while keeping AWS DynamoDB for strongly consistent Base62 range allocation.",
    scaleAndCostNotes: [
      "Scales near $0/mo when idle — no ElastiCache Redis cluster to keep warm.",
      "Cloudflare KV global reads handle viral redirect storms without waking AWS Lambdas.",
    ],
    quickTestSteps: [
      "Open the ShortenerWeb StaticSite URL and sign in via OpenAuth.",
      "Shorten a URL, watch KvSyncFn sync it to Cloudflare KV in Logs, and test the <10ms edge redirect.",
    ],
  },
};

/** Generates a complete, clean Markdown architecture document for any template. */
export function renderTemplateMarkdown(opts: {
  title: string;
  variantLabel: string;
  summary: string;
  doc: TemplateDoc;
  nodes: ReadonlyArray<{ name: string; kind: string }>;
  stackName?: string;
}): string {
  const { title, variantLabel, summary, doc, nodes, stackName } = opts;
  const heading = stackName && stackName !== title ? `${stackName} (${title})` : title;
  const awsNodes = nodes.filter((n) => n.kind.startsWith("aws."));
  const cfNodes = nodes.filter((n) => n.kind.startsWith("cloudflare."));
  const otherNodes = nodes.filter(
    (n) => !n.kind.startsWith("aws.") && !n.kind.startsWith("cloudflare."),
  );

  const lines: string[] = [
    `# ${heading}`,
    "",
    `> **${doc.tagline}**  `,
    `> Architecture: \`${variantLabel}\` · Components: \`${nodes.length}\``,
    "",
    summary,
    "",
    "## Overview",
    "",
    doc.overview,
    "",
    "## How It Works",
    "",
    ...doc.howItWorks.map((step, i) => `${i + 1}. ${step}`),
    "",
    "## Best For",
    "",
    ...doc.bestFor.map((item) => `- ${item}`),
    "",
    "## Architecture Trade-offs",
    "",
    doc.architectureTradeoffs,
    "",
    "## Scale, FinOps & Security Notes",
    "",
    ...doc.scaleAndCostNotes.map((note) => `- ${note}`),
    "",
  ];

  if (nodes.length > 0) {
    lines.push("## Deployed Components", "");
    if (cfNodes.length > 0) {
      lines.push("### Cloudflare Edge", "");
      for (const n of cfNodes) lines.push(`- **${n.name}** (\`${n.kind}\`)`);
      lines.push("");
    }
    if (awsNodes.length > 0) {
      lines.push("### AWS Core", "");
      for (const n of awsNodes) lines.push(`- **${n.name}** (\`${n.kind}\`)`);
      lines.push("");
    }
    if (otherNodes.length > 0) {
      lines.push("### Other", "");
      for (const n of otherNodes) lines.push(`- **${n.name}** (\`${n.kind}\`)`);
      lines.push("");
    }
  }

  lines.push(
    "## Quick Test After Deploy",
    "",
    ...doc.quickTestSteps.map((step, i) => `${i + 1}. ${step}`),
    "",
    "---",
    "*Generated by [Ezzo Low](https://low.ezzo.app) — visual SST v4 architecture studio.*",
    "",
  );

  return lines.join("\n");
}
