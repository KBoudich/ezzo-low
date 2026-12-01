import { describe, expect, test } from "bun:test";
import type { DesignResult } from "@ezzo-low/ai";
import { emptyGraph } from "@ezzo-low/graph";
import { renderToStaticMarkup } from "react-dom/server";
import { ImportPanel } from "../src/ImportPanel";
import { type ImportReport, proposalFromDesign } from "../src/importDiagram";

const noop = () => {};

const baseReport = (over: Partial<ImportReport> = {}): ImportReport => ({
  mapped: [{ label: "API", kind: "aws.ApiGatewayV2", note: "HTTP API", caveat: false }],
  unsupported: [{ label: "DAX", note: "No direct SST component." }],
  unreadable: ["Blurry box"],
  advice: ["Keep stateless services small."],
  refused: ["Duplicate name"],
  ...over,
});

const fullDesign: NonNullable<ImportReport["design"]> = {
  summary: "Stream GPS events through Kinesis to a DynamoDB table; keep Firehose as Pulumi.",
  variant: "serverless",
  components: [
    {
      name: "LocationStream",
      kind: "aws.KinesisStream",
      why: "Ingests driver location updates at high volume.",
      pulumi: false,
    },
    {
      name: "ProcessLocation",
      kind: "aws.Function",
      why: "Consumes the stream and updates ride state.",
      caveat: "Batching adds roughly 1s of latency.",
      pulumi: false,
    },
    {
      name: "LakeDelivery",
      kind: "pulumi:aws.kinesis.FirehoseDeliveryStream",
      why: "Managed delivery into S3 with no native SST component.",
      pulumi: true,
    },
  ],
  dropped: [
    {
      what: "DAX",
      why: "No native SST DynamoDB accelerator.",
      loss: "Microsecond read caching.",
    },
    {
      what: "Athena",
      why: "Ad-hoc analytics stay outside the app stack.",
    },
  ],
  questions: [
    {
      question: "Expected peak ingestion rate?",
      default: "Under 5k events/sec",
      options: ["Under 5k events/sec", "50k+ events/sec"],
    },
    {
      question: "Need multi-region failover?",
      default: "No",
      options: [],
    },
  ],
  tradeoffs: ["Idle cost stays near zero.", "Cold starts apply to sporadic handlers."],
  pulumiLinks: [
    {
      from: "LocationStream",
      to: "LakeDelivery",
      why: "Feeds location records into Firehose.",
    },
  ],
  remaining: ["incomplete: LakeDelivery requires a destination bucket ARN"],
  decisions: ["Auth: aws.Auth (OpenAuth), serverless"],
  cost: "Only the Kinesis stream bills while idle.",
  idleCost: [
    {
      name: "LocationStream",
      kind: "aws.KinesisStream",
      reason: "A stream can bill for its capacity.",
    },
  ],
};

const renderPanel = (props: Partial<Parameters<typeof ImportPanel>[0]> = {}) =>
  renderToStaticMarkup(
    <ImportPanel
      busy={false}
      readModel="vision/reader"
      designModel="text/designer"
      models={[
        { id: "vision/reader", vision: true },
        { id: "text/designer", vision: false },
        { id: "text/only", vision: false },
      ]}
      onReadModel={noop}
      onDesignModel={noop}
      endpoint="https://example.test/v1"
      onSend={noop}
      onCancel={noop}
      onClose={noop}
      {...props}
    />,
  );

describe("ImportPanel", () => {
  test("renders nothing without a pending image or report", () => {
    expect(renderPanel()).toBe("");
  });

  test("keeps the three plain buckets when report.design is undefined", () => {
    const html = renderPanel({ report: baseReport() });
    expect(html).toContain("What was understood");
    expect(html).toContain("Becomes a component (1)");
    expect(html).toContain("Not supported, kept as notes (1)");
    expect(html).toContain("Could not be read (1)");
    expect(html).toContain("Refused by the canvas rules (1)");
    expect(html).toContain("Advice");
    expect(html).not.toContain("What it became");
    expect(html).not.toContain("Needs your approval");
    expect(html).not.toContain("Still incomplete");
  });

  test("renders the design proposal in order instead of the plain buckets", () => {
    const html = renderPanel({
      report: baseReport({ design: fullDesign }),
      onApproveLink: noop,
    });

    expect(html).not.toContain("Becomes a component");
    expect(html).not.toContain("Not supported, kept as notes");

    // 1. Summary + variant badge
    expect(html).toContain(fullDesign.summary);
    expect(html).toContain(">serverless<");

    // 2. What it became: name, kind, SST / Pulumi badge, why, caveat
    expect(html).toContain("What it became (3)");
    expect(html).toContain("LocationStream");
    expect(html).toContain("aws.KinesisStream");
    expect(html).toContain(">SST<");
    expect(html).toContain("LakeDelivery");
    expect(html).toContain("pulumi:aws.kinesis.FirehoseDeliveryStream");
    expect(html).toContain(">Pulumi<");
    expect(html).toContain("Batching adds roughly 1s of latency.");

    // 3. Needs your approval (open by default)
    expect(html).toMatch(/<details open=""[^>]*class="import-section import-approvals"/);
    expect(html).toContain("Needs your approval (1)");
    expect(html).toContain("Linking a Pulumi resource lets the connected function use it.");
    expect(html).toContain("<b>LocationStream</b> → <b>LakeDelivery</b>");
    expect(html).toContain("Feeds location records into Firehose.");
    expect(html).toContain('aria-label="Link LocationStream to LakeDelivery"');
    expect(html).toContain(">Link them</button>");

    // 4. Not built (closed by default)
    expect(html).toContain('<details class="import-section"><summary>Not built (2)</summary>');
    expect(html).toContain("<b>DAX</b>: No native SST DynamoDB accelerator.");
    expect(html).toContain("Lost: Microsecond read caching.");
    expect(html).toContain("<b>Athena</b>: Ad-hoc analytics stay outside the app stack.");

    // 5. Questions (closed by default, no interactive controls)
    expect(html).toContain('<details class="import-section"><summary>Questions (2)</summary>');
    expect(html).toContain("Expected peak ingestion rate?");
    expect(html).toContain("assumed: Under 5k events/sec");
    expect(html).toContain("Options: Under 5k events/sec · 50k+ events/sec");
    expect(html).toContain("assumed: No");

    // 6. Trade-offs (closed by default)
    expect(html).toContain('<details class="import-section"><summary>Trade-offs (2)</summary>');
    expect(html).toContain("Idle cost stays near zero.");

    // 7. Still incomplete (open by default, warning section)
    expect(html).toMatch(/<details open=""[^>]*class="import-section import-warning"/);
    expect(html).toContain("Still incomplete (1)");
    expect(html).toContain("incomplete: LakeDelivery requires a destination bucket ARN");

    // Strict section order 1 -> 7
    const positions = [
      html.indexOf(fullDesign.summary),
      html.indexOf("What it became"),
      html.indexOf("Needs your approval"),
      html.indexOf("Not built"),
      html.indexOf("Questions"),
      html.indexOf("Trade-offs"),
      html.indexOf("Still incomplete"),
    ];
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i]!).toBeGreaterThan(positions[i - 1]!);
    }
  });

  test("omits optional variant, caveat, approvals, empty sections and warning when absent", () => {
    const minimal: NonNullable<ImportReport["design"]> = {
      summary: "Single API backed by a function.",
      components: [
        { name: "Api", kind: "aws.ApiGatewayV2", why: "Routes HTTP traffic.", pulumi: false },
      ],
      dropped: [],
      questions: [],
      tradeoffs: [],
      pulumiLinks: [],
      remaining: [],
      decisions: [],
      cost: "",
      idleCost: [],
    };
    const html = renderPanel({ report: baseReport({ design: minimal }) });
    expect(html).toContain("Single API backed by a function.");
    expect(html).not.toContain("import-variant");
    expect(html).not.toContain("import-caveat-note");
    expect(html).not.toContain("Needs your approval");
    expect(html).not.toContain("Not built");
    expect(html).not.toContain("Questions");
    expect(html).not.toContain("Trade-offs");
    expect(html).not.toContain("Still incomplete");
  });

  test("uses accessible headings, button types, and keeps headings out of summary elements", () => {
    const html = renderPanel({ report: baseReport({ design: fullDesign }) });
    expect(html).toContain('<h3 class="import-title">What was understood</h3>');
    expect(html).toContain("<summary>What it became (3)</summary>");
    // Every button explicitly sets type="button".
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    for (const button of buttons) {
      expect(button).toContain('type="button"');
    }
    // No heading elements nested inside <summary>.
    expect(html).not.toMatch(/<summary>[^<]*<h[1-6]/);
  });

  test("renders the consent step for a pending image with accessible buttons", () => {
    const html = renderPanel({
      pending: { name: "uber.png", dataUrl: "data:image/png;base64,AA==", mime: "image/png" },
    });
    expect(html).toContain('<h3 class="import-title">Read “uber.png”?</h3>');
    expect(html).toContain('alt="Preview of uber.png"');
    expect(html).toContain('type="button" class="primary"');
    expect(html).toContain(">Read it</button>");
    expect(html).toContain(">Cancel</button>");
  });

  test("renders a report produced by proposalFromDesign end to end", () => {
    const result: Extract<DesignResult, { ok: true }> = {
      ok: true,
      design: {
        summary: "Container service behind a router with a Pulumi delivery stream.",
        variant: "hybrid",
        components: [
          {
            name: "Fleet",
            kind: "aws.Service",
            why: "Runs long-lived dispatch workers.",
            covers: [],
            props: {},
            pulumi: false,
          },
          {
            name: "LakeDelivery",
            kind: "pulumi:aws.kinesis.FirehoseDeliveryStream",
            why: "Managed S3 delivery.",
            covers: [],
            props: {},
            pulumi: true,
          },
        ],
        connections: [{ from: "Fleet", to: "LakeDelivery", why: "streams telemetry" }],
        dropped: [{ what: "Athena", why: "Analytics stay outside SST.", loss: "Ad-hoc SQL." }],
        questions: [
          { question: "Region?", default: "us-east-1", options: ["us-east-1", "eu-west-1"] },
        ],
        tradeoffs: ["Containers avoid Lambda timeouts."],
        decisions: ["Compute: Service, steady load"],
        cost: "A Service bills while idle.",
        answer: "",
      },
      operations: [],
      pulumiLinks: [],
      remaining: ["dry-run: Fleet needs an image"],
      steps: 1,
      ms: 1,
    };
    const { report } = proposalFromDesign(emptyGraph(), result, "Import uber.png");
    const html = renderPanel({ report });
    expect(html).toContain(">hybrid<");
    expect(html).toContain("What it became (2)");
    expect(html).toContain("Needs your approval (1)");
    expect(html).toContain("<b>Fleet</b> → <b>LakeDelivery</b>");
    expect(html).toContain("Still incomplete (3)");
    expect(html).toContain("dry-run: Fleet needs an image");
  });

  test("the consent step offers two models, marks vision, and says what is sent where", () => {
    const html = renderPanel({
      pending: { name: "x.png", dataUrl: "data:image/png;base64,AA", mime: "image/png" },
    });
    expect(html).toContain("Reads the image");
    expect(html).toContain("Designs the system");
    expect(html).toContain("vision/reader · sees images");
    expect(html).toContain("text/only · text only");
    expect(html).toContain("sent as text to");
    expect(html).not.toContain("only takes text");
  });

  test("a model the endpoint says is text only cannot be used to read: warned, and the button is disabled", () => {
    const html = renderPanel({
      readModel: "text/only",
      pending: { name: "x.png", dataUrl: "data:image/png;base64,AA", mime: "image/png" },
    });
    expect(html).toContain("This model only takes text");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Read it<\/button>/);
  });

  test("an unknown model is allowed with a note, and a failure is shown in the panel", () => {
    const html = renderPanel({
      readModel: "mystery/model",
      error: "mystery/model cannot read images. Choose a model marked sees images.",
      pending: { name: "x.png", dataUrl: "data:image/png;base64,AA", mime: "image/png" },
    });
    expect(html).toContain("does not say whether this model reads images");
    expect(html).toContain("cannot read images");
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Read it<\/button>/);
  });

  test("shows the cost, the key decisions and the conversation box; options become chips when challenge is possible", () => {
    const html = renderPanel({
      report: baseReport({ design: fullDesign }),
      onChallenge: noop,
      conversation: [
        { role: "user", text: "Make it cheaper" },
        { role: "architect", text: "Moved ingest to a function." },
      ],
    });
    expect(html).toContain("Cost");
    expect(html).toContain("LocationStream");
    expect(html).toContain("bills while idle");
    expect(html).toContain("Key decisions (1)");
    expect(html).toContain("Challenge the design");
    expect(html).toContain("Make it cheaper");
    expect(html).toContain("Moved ingest to a function.");
    expect(html).toContain("import-chip");
  });

  test("a pending proposal gets its decision in a footer with a count, and the list of components starts closed", () => {
    const html = renderPanel({
      report: baseReport({ design: fullDesign }),
      onChallenge: noop,
      onAccept: noop,
      onDiscard: noop,
    });
    expect(html).toContain("import-foot");
    expect(html).toContain("3 to add, 2 not built. Not applied yet.");
    expect(html).toContain(">Accept</button>");
    expect(html).toContain(">Discard</button>");
    expect(html).not.toMatch(/<details open[^>]*><summary>What it became/);
    // Accept and Discard are absent once the proposal is applied.
    const accepted = renderPanel({ report: baseReport({ design: fullDesign }) });
    expect(accepted).not.toContain("import-decide");
  });

  test("after the proposal is accepted the conversation says how to continue instead of offering an input", () => {
    const html = renderPanel({ report: baseReport({ design: fullDesign }) });
    expect(html).toContain("Accepted. To keep challenging");
    expect(html).not.toContain("Ask, push back");
  });
});
