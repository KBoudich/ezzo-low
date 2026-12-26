# Reference Cloud Architecture Examples

A curated library of **16 production-scale system design architectures** — **8 AWS-only** and **8 Hybrid Cloudflare Global Edge + AWS Core** — supplied as both rendered `.png` diagrams and editable `.drawio` source files.

Every architecture in this directory is **built directly into `ezzo-low` as a 1-click starter template** on the **Stacks** screen — pre-wired with compilable **SST v4** TypeScript (`sst.config.ts` + `infra/app.ts`), Zero-Trust route auth, and live **FinOps** cost estimates — and can also be imported from its `.drawio` or `.png` diagram.

## Try any example in `ezzo-low`

### Option A — Launch in 1 click from the built-in Template Gallery (no AI key needed)

1. Run `bun run dev` (or open [Ezzo Cloud](https://low.ezzo.app)).
2. On the **Stacks** screen, filter or search the **16 Reference Architecture Templates** gallery (`AWS Only (8)` vs. `Hybrid CF + AWS (8)`) and click any template card — or pick one from the **Starter** dropdown for a custom stack name.
3. Inspect the grouped architecture canvas, two-way `infra/app.ts` TypeScript, FinOps monthly cost breakdown across AWS vs. Hybrid, and pre-deploy security posture.

### Option B — Import or customize from `.drawio` / `.png`

1. Inside any stack, click **Import…** in the canvas toolbar (or attach a `.png` in the **AI Assistant** tab) and pick any `.drawio` or `.png` file from [`aws/`](./aws/) or [`hybrid-cloudflare-aws/`](./hybrid-cloudflare-aws/).
2. Review the proposed SST v4 graph, inspect monthly FinOps cost & security findings, and edit either the canvas or `infra/app.ts`.

---

## Classified Index

### 1. Media & Streaming

| System | Core Architectural Pattern | AWS-Only | Hybrid (Cloudflare Edge + AWS Core) |
| :--- | :--- | :---: | :---: |
| **YouTube / Netflix / Prime Video** | Parallel upload transcoding (HLS) + global CDN playback; hybrid eliminates petabyte S3 egress via **Cloudflare R2 + Cache Reserve** | [PNG](./aws/youtube-netflix.png) · [.drawio](./aws/youtube-netflix.drawio) | [PNG](./hybrid-cloudflare-aws/youtube-netflix.png) · [.drawio](./hybrid-cloudflare-aws/youtube-netflix.drawio) |

### 2. Social & Real-Time Messaging

| System | Core Architectural Pattern | AWS-Only | Hybrid (Cloudflare Edge + AWS Core) |
| :--- | :--- | :---: | :---: |
| **Twitter (X)** | Hybrid fan-out-on-write + celebrity merge-on-read + Kinesis trends; hybrid merges `<24h` celebrity posts from **Cloudflare KV** at edge | [PNG](./aws/twitter.png) · [.drawio](./aws/twitter.drawio) | [PNG](./hybrid-cloudflare-aws/twitter.png) · [.drawio](./hybrid-cloudflare-aws/twitter.drawio) |
| **WhatsApp / Telegram / Snapchat** | Bi-directional WebSockets + async SQS decoupling + 10s heartbeats; hybrid holds millions of idle WSS sockets via **Durable Objects Hibernation** | [PNG](./aws/whatsapp-telegram.png) · [.drawio](./aws/whatsapp-telegram.drawio) | [PNG](./hybrid-cloudflare-aws/whatsapp-telegram.png) · [.drawio](./hybrid-cloudflare-aws/whatsapp-telegram.drawio) |
| **Tinder** | Direct S3 uploads + geo-radius search + TinVec ML cache + WSS chat; hybrid uses **Cloudflare Images + R2** ($0 egress) and per-match **Durable Object** chat | [PNG](./aws/tinder.png) · [.drawio](./aws/tinder.drawio) | [PNG](./hybrid-cloudflare-aws/tinder.png) · [.drawio](./hybrid-cloudflare-aws/tinder.drawio) |

### 3. E-Commerce, Marketplaces & Ticketing

| System | Core Architectural Pattern | AWS-Only | Hybrid (Cloudflare Edge + AWS Core) |
| :--- | :--- | :---: | :---: |
| **Amazon.com / Flipkart** | Serverless 3-tier e-commerce + async SQS cart writes + Aurora ACID orders; hybrid adds **Turnstile / Bot Mgmt**, **R2** product images, and **Queues** | [PNG](./aws/amazon-flipkart.png) · [.drawio](./aws/amazon-flipkart.drawio) | [PNG](./hybrid-cloudflare-aws/amazon-flipkart.png) · [.drawio](./hybrid-cloudflare-aws/amazon-flipkart.drawio) |
| **Shopify** | Multi-tenant EKS isolation + shared RDS with per-store KMS + clickstream; hybrid adds **Cloudflare for SaaS** (100K+ custom TLS domains) & **Workers for Platforms** | [PNG](./aws/shopify.png) · [.drawio](./aws/shopify.drawio) | [PNG](./hybrid-cloudflare-aws/shopify.png) · [.drawio](./hybrid-cloudflare-aws/shopify.drawio) |
| **Fandango / Ticketmaster / Live Nation** | Two-segment split: high-read catalog vs. 5-min ACID row-locked seat booking; hybrid adds **Cloudflare Waiting Room** + **Hyperdrive** SQL pooling | [PNG](./aws/ticketmaster-fandango.png) · [.drawio](./aws/ticketmaster-fandango.drawio) | [PNG](./hybrid-cloudflare-aws/ticketmaster-fandango.png) · [.drawio](./hybrid-cloudflare-aws/ticketmaster-fandango.drawio) |

### 4. High-Throughput Core Systems

| System | Core Architectural Pattern | AWS-Only | Hybrid (Cloudflare Edge + AWS Core) |
| :--- | :--- | :---: | :---: |
| **URL Shortener (TinyURL / Bit.ly)** | Distributed 1M ZooKeeper counter ranges + collision-free Base62 (`62⁷ ≈ 3.5T`); hybrid serves 99% of redirects in `<10ms` from **Workers KV** + **Analytics Engine** | [PNG](./aws/url-shortener.png) · [.drawio](./aws/url-shortener.drawio) | [PNG](./hybrid-cloudflare-aws/url-shortener.png) · [.drawio](./hybrid-cloudflare-aws/url-shortener.drawio) |

---

## Architecture Recaps (AWS vs. Hybrid)

### YouTube / Netflix / Prime Video
![YouTube / Netflix / Prime Video AWS Architecture](./aws/youtube-netflix.png)
- **AWS Core:** Creators upload 4K `.mp4` files to **S3**, triggering **Lambda → Step Functions** to run **Elemental MediaConvert** (HLS `720p`–`4K`), **Rekognition**, and **OpenSearch/Elasticsearch** indexing in parallel. Viewers stream via **CloudFront** with **S3 Lifecycle** tiering (`Standard → IA → Glacier`) and **KMS** encryption.
- **Hybrid Win ([diagram](./hybrid-cloudflare-aws/youtube-netflix.png)):** Moves HLS delivery to **Cloudflare R2 + Cache Reserve + WAF**, eliminating petabyte-scale S3 video egress fees.

### Twitter (X)
![Twitter AWS Architecture](./aws/twitter.png)
- **AWS Core:** Tweets enqueue via **API Gateway → SQS → EC2 ASG**. Regular users (`<1K` followers) fan-out-on-write to **3× Redis** (or **DynamoDB + DAX**); celebrity posts merge on read. `#hashtag` streams flow through **Kinesis Data Streams → Analytics → Firehose → S3**.
- **Hybrid Win ([diagram](./hybrid-cloudflare-aws/twitter.png)):** **Cloudflare API Shield (JWT/mTLS)** + **Workers** merge `<24h` celebrity posts and trending topics from **Workers KV** at the edge.

### WhatsApp / Telegram / Snapchat
![WhatsApp / Telegram / Snapchat AWS Architecture](./aws/whatsapp-telegram.png)
- **AWS Core:** Persistent **API Gateway WebSockets (WSS/TLS)** integrate directly into **SQS + DLQ**, consumed by **EC2 ASG / Lambda** workers backed by **DynamoDB** and **KMS**, with 10-second edge presence heartbeats.
- **Hybrid Win ([diagram](./hybrid-cloudflare-aws/whatsapp-telegram.png)):** **Cloudflare Durable Objects (WebSocket Hibernation)** hold millions of idle connections at the edge with near-zero compute cost, paired with **R2** media storage.

### Tinder
![Tinder AWS Architecture](./aws/tinder.png)
- **AWS Core:** Direct **API Gateway → S3** photo uploads trigger **Lambda → OpenSearch/Elasticsearch** geo-radius indexing; **EC2** batch jobs compute **TinVec** recommendations into **ElastiCache (Redis)**; matched chat runs over **WSS → Lambda → DynamoDB**.
- **Hybrid Win ([diagram](./hybrid-cloudflare-aws/tinder.png)):** **Cloudflare Images + R2** deliver zero-egress auto-resized profile photos while per-match **Durable Objects** handle low-latency chat.

### Fandango / Ticketmaster / Live Nation
![Fandango / Ticketmaster / Live Nation AWS Architecture](./aws/ticketmaster-fandango.png)
- **AWS Core:** Two-segment microservices split isolates high-read catalog browsing (**Redis → DynamoDB**) from finite-inventory seat booking (**RDS / Aurora** 5-minute row-level locks).
- **Hybrid Win ([diagram](./hybrid-cloudflare-aws/ticketmaster-fandango.png)):** **Cloudflare Waiting Room + Turnstile + Bot Management** absorb 100K-user on-sale bursts and scalper bots before traffic reaches RDS, with **Hyperdrive** connection pooling.

### Shopify
![Shopify AWS Architecture](./aws/shopify.png)
- **AWS Core:** Multi-tenant **Amazon EKS** cluster (**Route 53 → ALB Ingress**, per-store Namespaces/Quotas/Network Policies provisioned via **CloudFormation**), **Redis + DynamoDB** catalog, shared **RDS** with per-store **KMS** keys, and **Kinesis → S3 → EMR/Athena/SageMaker/QuickSight** analytics.
- **Hybrid Win ([diagram](./hybrid-cloudflare-aws/shopify.png)):** **Cloudflare for SaaS** automates TLS for 100K+ custom merchant domains alongside **Workers for Platforms** isolated edge storefronts.

### URL Shortener (TinyURL / Bit.ly)
![URL Shortener AWS Architecture](./aws/url-shortener.png)
- **AWS Core:** **Apache ZooKeeper on EMR** assigns lock-free 1M Base62 counter ranges (`62⁷ ≈ 3.5T` unique IDs) to **EC2 ASG** nodes; **Redis → DynamoDB / RDS** serve fast redirects.
- **Hybrid Win ([diagram](./hybrid-cloudflare-aws/url-shortener.png)):** **Workers KV** serves 99% of global redirects in `<10ms` without Redis and offloads click telemetry to **Workers Analytics Engine**.

### Amazon.com / Flipkart
![Amazon.com / Flipkart AWS Architecture](./aws/amazon-flipkart.png)
- **AWS Core:** **CloudFront + S3** static storefront, **API Gateway + Lambda** APIs, synchronous **Redis → DynamoDB** catalog reads, async **SQS → Lambda → Aurora** cart/checkout writes, and **SageMaker** recommendations.
- **Hybrid Win ([diagram](./hybrid-cloudflare-aws/amazon-flipkart.png)):** Edge flash-sale bot defense (**WAF + Turnstile**), **$0 egress** product images on **R2**, and two-stage **Cloudflare Queues** cart buffering.
