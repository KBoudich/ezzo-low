import { describe, expect, test } from "bun:test";
import { emptyGraph } from "@ezzo-low/graph";
import { pastMessages } from "../src/agentTurn";
import { message, view } from "../src/conversation";
import {
  canvasShape,
  type DesignSession,
  designDigest,
  discussionOpen,
  plainReportLines,
  readSession,
  sessionRecord,
} from "../src/designSession";

const session = (over: Partial<DesignSession> = {}): DesignSession => ({
  reading: "boxes",
  intent: { purpose: "ride sharing" } as DesignSession["intent"],
  design: { summary: "s" } as DesignSession["design"],
  base: emptyGraph(),
  name: "uber.png",
  history: [],
  ...over,
});

const design = {
  summary: "Queue and worker",
  components: [{ name: "Jobs", kind: "aws.Queue", why: "", pulumi: false }],
  dropped: [{ what: "DAX", why: "none", loss: "" }],
  questions: [],
  tradeoffs: [],
  pulumiLinks: [],
  remaining: [],
  decisions: ["Auth: OpenAuth"],
  cost: "Only the Queue bills.",
  idleCost: [],
};

describe("the discussion about an imported design", () => {
  test("is open while the proposal waits, whatever the canvas looks like", () => {
    expect(discussionOpen(session(), true, "anything")).toBe(true);
  });

  test("after Accept it stays open only while the canvas is what the import made", () => {
    const accepted = session({ acceptedShape: "A" });
    expect(discussionOpen(accepted, false, "A")).toBe(true);
    expect(discussionOpen(accepted, false, "B")).toBe(false);
  });

  test("is closed with no session, or when the proposal was discarded before Accept", () => {
    expect(discussionOpen(undefined, true, "A")).toBe(false);
    expect(discussionOpen(session(), false, "A")).toBe(false);
  });
});

describe("a design session in the conversation", () => {
  test("survives being stored and read back", () => {
    const s = session({ acceptedShape: "A", history: [{ role: "user", text: "cheaper" }] });
    expect(readSession(JSON.parse(JSON.stringify(sessionRecord(s))))).toEqual(s);
  });

  test("anything that is not a session is refused rather than trusted", () => {
    expect(readSession(undefined)).toBeUndefined();
    expect(readSession({ reading: 1 })).toBeUndefined();
    expect(readSession({ ...sessionRecord(session()), base: "no" })).toBeUndefined();
  });

  test("a report rides in the message and shows again from it", () => {
    const m = message("assistant", "Here it is", { design });
    expect(view(m).design).toEqual(design);
    expect(m.parts.map((p) => p.type)).toEqual(["text", "data-import"]);
  });

  test("a picture rides in the person's message like a prompt, and the model's history still reads as text", () => {
    const m = message("user", "Import uber.png", {
      image: { name: "uber.png", dataUrl: "data:image/jpeg;base64,AA==" },
    });
    expect(view(m).image).toEqual({ name: "uber.png", dataUrl: "data:image/jpeg;base64,AA==" });
    expect(m.parts.map((p) => p.type)).toEqual(["data-image", "text"]);
    expect(pastMessages([m])[0]!.text).toBe("Import uber.png");
  });

  test("the assistant that answers later questions is told what was decided", () => {
    const m = message("assistant", "Here it is", { design });
    const [past] = pastMessages([m]);
    expect(past!.text).toContain("Here it is");
    expect(past!.text).toContain("Cost: Only the Queue bills.");
    expect(past!.text).toContain("Decisions: Auth: OpenAuth");
    expect(past!.text).toContain("Jobs (aws.Queue)");
    expect(past!.text).toContain("Not built: DAX");
    expect(designDigest({ nothing: true })).toBe("");
  });

  test("an import with no designer is listed as plain lines", () => {
    const lines = plainReportLines({
      mapped: [{ label: "API", kind: "aws.ApiGatewayV2", note: "HTTP API", caveat: true }],
      unsupported: [{ label: "DAX", note: "No component." }],
      unreadable: ["Blurry"],
      advice: ["Keep it small."],
      refused: ["Duplicate name"],
    });
    expect(lines).toEqual([
      "API becomes aws.ApiGatewayV2 (HTTP API)",
      "Kept as a note: DAX. No component.",
      "Could not be read: Blurry",
      "Refused by the canvas rules: Duplicate name",
      "Keep it small.",
    ]);
  });
});

describe("telling whether the canvas is still what an import made", () => {
  const graph = (kind: string) => ({
    ...emptyGraph(),
    nodes: [{ id: "n1", kind, name: "A", props: {}, position: { x: 1, y: 2 }, managed: true }],
    edges: [{ id: "e", kind: "link", from: "n1", to: "n1", props: {} }],
  });

  test("ignores where things are and the order of keys, as after a reload from the code", () => {
    const a = graph("aws.Queue");
    const b = {
      ...a,
      nodes: [
        {
          managed: true,
          name: "A",
          props: {},
          kind: "aws.Queue",
          id: "n1",
          position: { x: 9, y: 9 },
        },
      ],
      edges: [{ props: {}, to: "n1", from: "n1", kind: "link", id: "e" }],
    };
    expect(canvasShape(b as typeof a)).toBe(canvasShape(a));
  });

  test("notices a real change", () => {
    expect(canvasShape(graph("aws.Bucket"))).not.toBe(canvasShape(graph("aws.Queue")));
  });
});
