import { describe, expect, test } from "bun:test";
import type { DesignResult } from "@ezzo-low/ai";
import { emptyGraph } from "@ezzo-low/graph";
import { renderToStaticMarkup } from "react-dom/server";
import {
  DesignReport,
  formatQuestionAnswers,
  type LinkState,
  questionKey,
  toggleQuestionAnswer,
} from "../src/DesignReport";
import { ImportPanel } from "../src/ImportPanel";
import { type ImportReport, proposalFromDesign } from "../src/importDiagram";

const noop = () => {};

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
      {...props}
    />,
  );

const renderReport = (
  design: NonNullable<ImportReport["design"]>,
  props: Partial<Parameters<typeof DesignReport>[0]> = {},
) => renderToStaticMarkup(<DesignReport design={design} linkState={() => "ready"} {...props} />);

describe("ImportPanel", () => {
  test("renders nothing without a pending image", () => {
    expect(renderPanel()).toBe("");
  });

  test("renders the design proposal in order instead of the plain buckets", () => {
    const html = renderReport(fullDesign, { onApproveLink: noop });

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
    const html = renderReport(minimal);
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
    const html = renderReport(fullDesign, { onApproveLink: noop, onChallenge: noop });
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
    const html = renderReport(report.design!);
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

  test("shows the cost and the key decisions; options become chips only when the discussion can take an answer", () => {
    const html = renderReport(fullDesign, { onChallenge: noop });
    expect(html).toContain("Cost");
    expect(html).toContain("LocationStream");
    expect(html).toContain("bills while idle");
    expect(html).toContain("Key decisions (1)");
    expect(html).toContain("import-chip");
    expect(renderReport(fullDesign)).not.toContain("import-chip");
  });

  test("a Pulumi link follows the canvas: waiting until the proposal is accepted, then ready, then linked", () => {
    const at = (state: LinkState) =>
      renderReport(fullDesign, { linkState: () => state, onApproveLink: noop });
    expect(at("waiting")).toMatch(/<button[^>]*disabled[^>]*>Link them<\/button>/);
    expect(at("ready")).not.toMatch(/<button[^>]*disabled[^>]*>Link them<\/button>/);
    expect(at("done")).toContain(">Linked</button>");
  });

  test("something left out on purpose is shown as replaced, apart from what is simply not built", () => {
    const html = renderReport({
      ...fullDesign,
      dropped: [
        { what: "Redis cache", why: "Always on and needs a Vpc.", instead: "DynamoDB reads" },
        { what: "DAX", why: "No equivalent." },
      ],
    });
    expect(html).toContain("Replaced on purpose (1)");
    expect(html).toContain("<b>Redis cache</b> → DynamoDB reads");
    expect(html).toContain("Not built (1)");
    const replaced = html.slice(html.indexOf("Replaced on purpose"), html.indexOf("Not built"));
    expect(replaced).not.toContain("DAX");
    expect(html.slice(html.indexOf("Not built"))).not.toContain("Redis cache");
  });

  test("with nothing replaced, there is no Replaced section", () => {
    expect(renderReport(fullDesign)).not.toContain("Replaced on purpose");
  });

  test("open-question chips stage answers across multiple questions before submitting in one revision", () => {
    const questions = [
      {
        question: "Expected peak ingestion rate?",
        default: "Under 5k/s",
        options: ["Under 5k/s", "50k+/s"],
      },
      {
        question: "Authentication provider?",
        default: "OpenAuth",
        options: ["OpenAuth", "Cognito"],
      },
      { question: "Need multi-region?", default: "No", options: ["Single region", "Multi-region"] },
    ];
    const k1 = questionKey(questions[0]!);
    const k2 = questionKey(questions[1]!);
    const k3 = questionKey(questions[2]!);

    // Selecting Q1, Q2, Q3 stages all three without clearing or locking the others.
    let selected: Record<string, string> = {};
    selected = toggleQuestionAnswer(selected, k1, "50k+/s");
    selected = toggleQuestionAnswer(selected, k2, "Cognito");
    selected = toggleQuestionAnswer(selected, k3, "Multi-region");
    expect(selected).toEqual({ [k1]: "50k+/s", [k2]: "Cognito", [k3]: "Multi-region" });

    // Clicking a different option on Q2 replaces Q2's choice; clicking the same option deselects it.
    selected = toggleQuestionAnswer(selected, k2, "OpenAuth");
    expect(selected[k2]).toBe("OpenAuth");
    selected = toggleQuestionAnswer(selected, k2, "OpenAuth");
    expect(selected[k2]).toBeUndefined();
    expect(selected[k1]).toBe("50k+/s");
    expect(selected[k3]).toBe("Multi-region");

    // Formatting combines all selected answers into one revision prompt in question order.
    expect(formatQuestionAnswers(questions, selected)).toBe(
      "- Expected peak ingestion rate? Answer: 50k+/s.\n- Need multi-region? Answer: Multi-region.",
    );
    expect(formatQuestionAnswers(questions, { [k1]: "50k+/s" })).toBe(
      "Expected peak ingestion rate? Answer: 50k+/s.",
    );

    // Rendered report marks chosen chips with aria-pressed="true" and shows the single-click submit bar.
    const html = renderReport(
      { ...fullDesign, questions },
      { onChallenge: noop, initialSelected: { [k1]: "50k+/s", [k3]: "Multi-region" } },
    );
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("import-chip selected");
    expect(html).toContain("Update design (2 answers)");
    expect(html).toContain(">Clear<");
  });
});
