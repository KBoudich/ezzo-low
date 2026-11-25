import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { announcement, ConnectSection } from "../src/ConnectSection";
import type { ConnectionView, ConnectOption } from "../src/connecting";

const option = (over: Partial<ConnectOption> = {}): ConnectOption => ({
  id: "files",
  name: "Files",
  kind: "Bucket",
  mark: { state: "can", kind: "link" },
  text: "link",
  connected: false,
  ...over,
});
const view = (over: Partial<ConnectionView> = {}): ConnectionView => ({
  locked: false,
  outgoing: [option()],
  incoming: [],
  needs: [],
  ...over,
});
const render = (v: ConnectionView) =>
  renderToStaticMarkup(<ConnectSection view={v} name="Fn" connectTo={() => "made"} />);

describe("the inspector's connections section", () => {
  test("lists what it can connect to in the edges' words, with a live region and a closed list", () => {
    const html = render(view());
    expect(html).toContain("Can connect to");
    expect(html).toContain("Files (Bucket, link)");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="listbox"');
  });

  test("says what it could also connect to if added, and that a connection already exists", () => {
    const html = render(
      view({
        outgoing: [option({ connected: true })],
        needs: [{ kind: "route", accepts: ["Function"] }],
      }),
    );
    expect(html).toContain("already connected");
    expect(html).toContain("Could also connect, if added");
    expect(html).toContain("route</b>: Function. None on the canvas yet.");
  });

  test("with nothing to connect to the button is disabled and says so", () => {
    const html = render(view({ outgoing: [] }));
    expect(html).toContain("Nothing on the canvas it can connect to yet.");
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  test("custom code is locked and shows nothing", () => {
    expect(render(view({ locked: true }))).toBe("");
  });
});

describe("what is announced after a choice", () => {
  test("each outcome has its own words", () => {
    expect(announcement("Fn", option(), "made")).toBe("Connected Fn to Files: link.");
    expect(
      announcement("Fn", option({ mark: { state: "can", replaces: true } }), "made"),
    ).toContain("replaced");
    expect(announcement("Fn", option(), "exists")).toBe("Fn is already connected to Files.");
    expect(announcement("Fn", option(), "detour")).toContain("through a Function");
    expect(announcement("Fn", option(), "refused")).toContain("could not be connected");
  });
});
