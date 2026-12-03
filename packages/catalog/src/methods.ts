/**
 * What the canvas does with each public method SST gives a component. Every method in the catalog must be listed here,
 * so a new SST version (or a new component) cannot add a method nobody has decided about: the conformance test fails
 * until it has a line.
 *
 * - wired: the canvas draws it as a connection and writes and reads the call.
 * - not-modelled: SST supports it; the canvas does not draw it yet. The person can add it in code (their code is kept).
 * - code-only: not a connection at all (it returns an object or changes settings), so it never belongs on the canvas.
 * - deprecated: SST deprecated it or it fails; it is not offered. `use` says what to do instead.
 */
export type MethodStatus =
  | { status: "wired"; note?: string }
  | { status: "not-modelled"; reason: string }
  | { status: "code-only"; reason: string }
  | { status: "deprecated"; reason: string; use?: string };

const notModelled = (reason: string): MethodStatus => ({ status: "not-modelled", reason });
const codeOnly = (reason: string): MethodStatus => ({ status: "code-only", reason });

export const METHOD_STATUS: Readonly<Record<string, MethodStatus>> = {
  "aws.Alb.getListener": codeOnly("returns a listener object that code attaches rules to"),
  "aws.ApiGatewayV1.route": notModelled("REST API routes to a function are not drawn yet"),
  "aws.ApiGatewayV1.routeIntegration": notModelled("REST API integrations are not drawn yet"),
  "aws.ApiGatewayV1.addAuthorizer": notModelled("REST API authorizers are not drawn yet"),
  "aws.ApiGatewayV1.addUsagePlan": notModelled("usage plans and API keys are not drawn yet"),
  "aws.ApiGatewayV1.deploy": notModelled(
    "a REST API needs deploy() after its routes; not written yet",
  ),
  "aws.ApiGatewayV2.route": { status: "wired" },
  "aws.ApiGatewayV2.routeUrl": notModelled("a route to an HTTP URL is not drawn yet"),
  "aws.ApiGatewayV2.routePrivate": notModelled("a route to a private service is not drawn yet"),
  "aws.ApiGatewayV2.addAuthorizer": notModelled("authorizers are not drawn yet"),
  "aws.ApiGatewayWebSocket.route": { status: "wired" },
  "aws.ApiGatewayWebSocket.addAuthorizer": notModelled("authorizers are not drawn yet"),
  "aws.AppSync.addDataSource": notModelled("AppSync is not modelled on the canvas yet"),
  "aws.AppSync.addFunction": notModelled("AppSync is not modelled on the canvas yet"),
  "aws.AppSync.addResolver": notModelled("AppSync is not modelled on the canvas yet"),
  "aws.Bucket.notify": notModelled(
    "the current way to react to bucket events (several subscribers); not drawn yet",
  ),
  "aws.Bucket.subscribe": {
    status: "wired",
    note: "deprecated in SST and one subscriber only; replaced by notify",
  },
  "aws.Bucket.subscribeQueue": {
    status: "deprecated",
    reason: "SST deprecated it in favour of notify",
    use: "aws.Bucket.notify",
  },
  "aws.Bucket.subscribeTopic": {
    status: "deprecated",
    reason: "SST deprecated it in favour of notify",
    use: "aws.Bucket.notify",
  },
  "aws.Bus.subscribe": { status: "wired" },
  "aws.Bus.subscribeQueue": notModelled("a queue as a bus target is not drawn yet"),
  "aws.Cluster.addService": {
    status: "deprecated",
    reason: "SST deprecated it",
    use: "the service's cluster prop (drawn on the canvas)",
  },
  "aws.Cluster.addTask": {
    status: "deprecated",
    reason: "SST deprecated it",
    use: "the task's cluster prop (drawn on the canvas)",
  },
  "aws.CognitoUserPool.addClient": notModelled("user pool clients are not drawn yet"),
  "aws.CognitoUserPool.addIdentityProvider": notModelled("identity providers are not drawn yet"),
  "aws.Dynamo.subscribe": { status: "wired" },
  "aws.Function.addEnvironment": codeOnly("sets an environment variable in code"),
  "aws.KinesisStream.subscribe": { status: "wired" },
  "aws.Queue.subscribe": { status: "wired" },
  "aws.Realtime.subscribe": notModelled("a function as a realtime subscriber is not drawn yet"),
  "aws.Router.route": { status: "wired" },
  "aws.Router.routeBucket": { status: "wired" },
  "aws.Router.routeSite": {
    status: "deprecated",
    reason: "throws in SST 4.17.2",
    use: "the site's own router prop",
  },
  "aws.SnsTopic.subscribe": { status: "wired" },
  "aws.SnsTopic.subscribeQueue": notModelled("a queue as a topic subscriber is not drawn yet"),
  "aws.Workflow.getFunction": codeOnly("returns the workflow's function for code to use"),
  "cloudflare.Queue.subscribe": { status: "wired" },
};
