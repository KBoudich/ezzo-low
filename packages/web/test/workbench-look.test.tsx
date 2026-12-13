import { describe, expect, test } from "bun:test";
import { emptyGraph, type Files, type Graph } from "@ezzo-low/graph";
import { applyLook, astro, kitUpgrade, lookOf } from "@ezzo-low/templates";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConversationHandle } from "../src/conversation";
import { type FileProposal, mergeToolbarProposal, Workbench } from "../src/Workbench";

const conversation: ConversationHandle = {
  current: { id: "c1", title: "Chat", updatedAt: "2026-12-13T00:00:00Z" },
  list: [],
  messages: [],
  writer: () => ({ append: () => {}, setTitle: () => {} }),
  select: async () => {},
  create: async () => {},
  remove: async () => {},
};

const graph: Graph = {
  ...emptyGraph("url-shortening"),
  nodes: [
    {
      id: "web",
      kind: "aws.Astro",
      name: "Web",
      props: { path: "packages/web" },
      position: { x: 0, y: 0 },
      managed: true,
    },
  ],
};

describe("Workbench Look proposals (mergeToolbarProposal)", () => {
  test("switching Studio -> Fresh -> Editorial -> Studio updates the proposal and clears it when back to saved", () => {
    const saved = astro.files;
    expect(lookOf(saved[astro.kit.theme])).toBe("studio");

    // 1. Studio -> Fresh
    const toFresh = applyLook(astro.kit, saved, "fresh");
    const freshProp = mergeToolbarProposal(saved, undefined, toFresh, "Switch the look to Fresh");
    expect(freshProp).toBeDefined();
    expect(freshProp!.request).toBe("Switch the look to Fresh");
    const shownFresh = { ...saved, ...freshProp!.files };
    expect(lookOf(shownFresh[astro.kit.theme])).toBe("fresh");
    expect(shownFresh["package.json"]).toContain("@fontsource-variable/figtree");

    // 2. Fresh -> Editorial (while Fresh is still an unaccepted proposal!)
    const toEditorial = applyLook(astro.kit, shownFresh, "editorial");
    const editorialProp = mergeToolbarProposal(
      saved,
      freshProp,
      toEditorial,
      "Switch the look to Editorial",
    );
    expect(editorialProp).toBeDefined();
    expect(editorialProp!.request).toBe("Switch the look to Editorial");
    const shownEditorial = { ...saved, ...editorialProp!.files };
    expect(lookOf(shownEditorial[astro.kit.theme])).toBe("editorial");
    expect(shownEditorial["package.json"]).not.toContain("@fontsource-variable/figtree");
    expect(shownEditorial["src/layouts/Layout.astro"]).not.toContain(
      "@fontsource-variable/figtree",
    );

    // 3. Editorial -> Studio (back to what is already saved: clears proposal completely)
    const backToStudio = applyLook(astro.kit, shownEditorial, "studio");
    const cleared = mergeToolbarProposal(
      saved,
      editorialProp,
      backToStudio,
      "Switch the look to Studio",
    );
    expect(cleared).toBeUndefined();
  });

  test("switching look on a pre-D1 Studio site (Inter Tight) still allows switching to Fresh and to current Studio", () => {
    const legacyStudio: Files = {
      ...astro.files,
      "src/styles/theme.css": astro.files["src/styles/theme.css"]!.replace(
        "Instrument Sans Variable",
        "Inter Tight Variable",
      ),
      "src/layouts/Layout.astro": astro.files["src/layouts/Layout.astro"]!.replace(
        "@fontsource-variable/instrument-sans",
        "@fontsource-variable/inter-tight",
      ),
      "package.json": astro.files["package.json"]!.replace(
        "@fontsource-variable/instrument-sans",
        "@fontsource-variable/inter-tight",
      ),
    };

    const freshProp = mergeToolbarProposal(
      legacyStudio,
      undefined,
      applyLook(astro.kit, legacyStudio, "fresh"),
      "Switch the look to Fresh",
    );
    expect(freshProp).toBeDefined();
    const shownFresh = { ...legacyStudio, ...freshProp!.files };
    expect(lookOf(shownFresh[astro.kit.theme])).toBe("fresh");

    const studioProp = mergeToolbarProposal(
      legacyStudio,
      freshProp,
      applyLook(astro.kit, shownFresh, "studio"),
      "Switch the look to Studio",
    );
    expect(studioProp).toBeDefined();
    expect(studioProp!.request).toBe("Switch the look to Studio");
    expect(lookOf(studioProp!.files[astro.kit.theme])).toBe("studio");
  });

  test("changing look while an assistant proposal is open preserves the assistant's page, edits and messageId", () => {
    const saved = astro.files;
    const customLayout = saved["src/layouts/Layout.astro"]!.replace(
      "<slot />",
      "<nav>Home</nav><slot />",
    );
    const assistantProp: FileProposal = {
      files: {
        "src/pages/index.astro": "<p>Shortener</p>",
        "src/layouts/Layout.astro": customLayout,
      },
      rejected: [],
      request: "Build the home page",
      messageId: "msg-1",
      base: {
        "src/pages/index.astro": saved["src/pages/index.astro"]!,
        "src/layouts/Layout.astro": saved["src/layouts/Layout.astro"]!,
      },
    };

    // Switch to Fresh on top of the assistant's open proposal.
    const shownBefore = { ...saved, ...assistantProp.files };
    const withFresh = mergeToolbarProposal(
      saved,
      assistantProp,
      applyLook(astro.kit, shownBefore, "fresh"),
      "Switch the look to Fresh",
    );
    expect(withFresh).toBeDefined();
    expect(withFresh!.messageId).toBe("msg-1");
    expect(withFresh!.request).toBe("Build the home page");
    expect(withFresh!.files["src/pages/index.astro"]).toBe("<p>Shortener</p>");
    expect(withFresh!.files["src/layouts/Layout.astro"]).toContain("<nav>Home</nav>");
    expect(withFresh!.files["src/layouts/Layout.astro"]).toContain("@fontsource-variable/figtree");

    // Switch back to Studio: theme.css and package.json drop out, assistant's page and nav stay.
    const shownWithFresh = { ...saved, ...withFresh!.files };
    const backToStudio = mergeToolbarProposal(
      saved,
      withFresh,
      applyLook(astro.kit, shownWithFresh, "studio"),
      "Switch the look to Studio",
    );
    expect(backToStudio).toBeDefined();
    expect(Object.keys(backToStudio!.files).sort()).toEqual([
      "src/layouts/Layout.astro",
      "src/pages/index.astro",
    ]);
    expect(backToStudio!.files["src/layouts/Layout.astro"]).toBe(customLayout);
  });

  test("changing look right after proposing 'Add the design kit' keeps the kit request and swaps the look", () => {
    const bareSite: Files = {
      "package.json": astro.files["package.json"]!,
      "src/layouts/Layout.astro": "---\n---\n<html><body><slot /></body></html>\n",
      "src/pages/index.astro": "<p>Hello</p>\n",
    };
    const kitProp = mergeToolbarProposal(
      bareSite,
      undefined,
      kitUpgrade(astro.kit, bareSite),
      "Add the design kit",
    );
    expect(kitProp).toBeDefined();

    const shownWithKit = { ...bareSite, ...kitProp!.files };
    const kitInFresh = mergeToolbarProposal(
      bareSite,
      kitProp,
      applyLook(astro.kit, shownWithKit, "fresh"),
      "Switch the look to Fresh",
    );
    expect(kitInFresh).toBeDefined();
    expect(kitInFresh!.request).toBe("Add the design kit");
    expect(kitInFresh!.files["src/styles/kit.css"]).toBeDefined();
    expect(lookOf(kitInFresh!.files["src/styles/theme.css"])).toBe("fresh");
  });
});

describe("Workbench Look select rendering", () => {
  test("renders an enabled Look select showing the site's active look", () => {
    const freshFiles = { ...astro.files, ...applyLook(astro.kit, astro.files, "fresh") };
    const html = renderToStaticMarkup(
      <Workbench
        node={graph.nodes[0]!}
        graph={graph}
        template={astro}
        files={freshFiles}
        conversation={conversation}
        siteName={() => "Web"}
        onWrite={() => {}}
        onAccept={async () => true}
        goBack={() => undefined}
        onClose={() => {}}
      />,
    );
    expect(html).toContain('class="wb-look"');
    expect(html).toMatch(/<option value="fresh"[^>]*selected="">Fresh<\/option>/);
    expect(html).not.toMatch(/<label class="wb-look">Look<select[^>]*disabled/);
  });
});
