/**
 * How a system drawn for generic AWS (servers, load balancers, managed streams) is built with SST's own components.
 * Short and by intent, not by service name: the failure it exists to prevent is matching a box to a look-alike kind.
 * Each line is a rule of thumb for the designer; the catalog and the checker stay the authority on what is legal.
 */
export const playbook = `Translation playbook (SST first, then Pulumi, then an honest note):
- Always-on servers behind a load balancer (EC2, Auto Scaling groups, ECS): aws.Service on an aws.Cluster in an aws.Vpc. A Service can own its load balancer; add a standalone aws.Alb only to share one balancer between services. Several identical groups (one per shard, region or cell range) become ONE Service; say how the sharding is done in application code. Use aws.Function instead when the work is short, stateless and event-shaped.
- A public HTTP entry in front of everything, with a web firewall (WAF, CloudFront, edge): aws.Router with props {"waf": true}: say it in the design AND set the prop. A WAF has no component of its own.
- A REST or HTTP API fronting functions: aws.ApiGatewayV2 with a route per function ("GET /orders"). Live push to clients: aws.Realtime or aws.ApiGatewayWebSocket.
- A message or event stream (Kinesis, Kafka): aws.KinesisStream. Its consumers are aws.Function subscribers (stream -> function). Fan-out of one event to many: aws.SnsTopic or aws.Bus. Work queues: aws.Queue with a function subscriber.
- Delivery of a stream to object storage (Firehose, a data lake): a batching aws.Function that subscribes to the stream and writes to an aws.Bucket. This loses the managed buffering, retries and format conversion of Firehose: say so. A Pulumi aws.kinesis.FirehoseDeliveryStream is the alternative when managed delivery is needed.
- Key-value or document data with a partition key (DynamoDB): aws.Dynamo with fields and primaryIndex. A cache in front of it (DAX): there is no SST component and Redis is not DAX (different semantics). Offer, in order: drop the cache until latency is measured; aws.Redis in the Vpc with cache-aside code; Pulumi aws.dax.Cluster. Ask the person.
- Relational data: aws.Postgres, aws.Mysql or aws.Aurora, in a Vpc. Search: aws.OpenSearch. Caches and geo lookups: aws.Redis.
- Analytics and ML on the lake (Athena, Glue, Kinesis Analytics, SageMaker): not SST components. Search the Pulumi resources (aws.athena.Workgroup, aws.glue.*, aws.kinesisanalyticsv2.Application) and add the one that fits as a Pulumi resource, or leave a note when the work is application code.
- Scheduled work: aws.Cron with a function. Multi-step workflows: aws.StepFunctions. Email: aws.Email. Sign-in: aws.Auth or aws.CognitoUserPool.
- Static sites and web apps: aws.StaticSite, aws.Astro, aws.Nextjs behind aws.Router when a CDN is shown.
- Clients (mobile apps, browsers, users) and third-party APIs (maps, payments) are not components. Keep them out of the design; mention the secret or setting a function needs (sst.Secret).
- Never replace a capability by a service that only sounds alike. When nothing fits, say what is lost.`;
