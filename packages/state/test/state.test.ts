import { describe, expect, test } from "bun:test";
import catalog from "../../catalog/src/catalog.json" with { type: "json" };
import { driftAgainst, parseEventLog, parseSnapshot, pulumiTypeForKind } from "../src";
import { parsePulumiLog, readState } from "../src/node";

const fixtureGraph = {
  version: 1 as const,
  app: { name: "ezzo-state-fixture", region: "local", home: "aws" as const },
  nodes: [
    {
      id: "n1",
      kind: "sst.Linkable",
      name: "FixtureLink",
      props: {},
      position: { x: 0, y: 0 },
      managed: true,
    },
  ],
  edges: [],
};

describe("SST state reader", () => {
  test("parses the captured real state and outputs", async () => {
    const state = await readState();
    expect(state.resources.some((resource) => resource.type === "sst:sst:Linkable")).toBe(true);
    expect(
      state.resources.some((resource) => resource.type === "random:index/randomPet:RandomPet"),
    ).toBe(true);
    expect(state.resources.some((resource) => resource.type === "command:local:Command")).toBe(
      true,
    );
    expect(state.outputs).toMatchObject({
      command: "fixture-command",
      link: { command: "fixture-command" },
    });
    expect(state.updates.length).toBeGreaterThan(0);
    expect(state.updates.some((update) => update.kind === "refresh")).toBe(true);
    expect(
      state.updates.some((update) => update.kind === "deploy" && update.result === "succeeded"),
    ).toBe(true);
  });

  test("reports clear JSON, shape, and empty-stack errors", async () => {
    expect(() => parseSnapshot("{")).toThrow("Invalid SST state JSON");
    expect(() => parseSnapshot("{}")).toThrow("Unexpected SST state shape");
    const removed = await Bun.file(
      new URL("./fixtures/removed-state-export.txt", import.meta.url),
    ).text();
    expect(() => parseSnapshot(removed)).toThrow("SST stack is empty or has been removed");
  });

  test("reads real failed update evidence and snapshot left after failure", async () => {
    const log = await Bun.file(
      new URL("./fixtures/failed-deploy-pulumi.log", import.meta.url),
    ).text();
    expect(log).toContain("exit status 23");
    const failed = await Bun.file(
      new URL("./fixtures/failed-state-snapshot.json", import.meta.url),
    ).text();
    const state = parseSnapshot(failed);
    expect(state.resources.some((resource) => resource.name === "FixtureFailingCommand")).toBe(
      false,
    );
    expect(state.resources.some((resource) => resource.name === "FixtureCommand")).toBe(true);
    const history = await readState();
    const failedUpdate = history.updates.find((update) => update.result === "failed");
    expect(failedUpdate).toMatchObject({ kind: "deploy", result: "failed" });
    expect(failedUpdate?.id).toMatch(/^[a-f0-9]{24}$/);
    expect(failedUpdate?.changes).toContainEqual({
      resource: "FixtureFailingCommand",
      action: "create",
    });
  });

  test("unrecognised human log formats safely return no update changes", () => {
    expect(() => parsePulumiLog("future SST event format")).not.toThrow();
    expect(parsePulumiLog("future SST event format")).toEqual([]);
  });

  test("unrecognised machine event formats safely return no update", () => {
    expect(() => parseEventLog("future event format", "unknown", "deploy")).not.toThrow();
    expect(parseEventLog("future event format", "unknown", "deploy")).toBeUndefined();
  });

  test("maps every catalog kind from SST sources", () => {
    expect(catalog.components).toHaveLength(64);
    for (const component of catalog.components)
      expect(pulumiTypeForKind(component.kind)).toMatch(/^sst:/);
    expect(pulumiTypeForKind("sst.Linkable")).toBe("sst:sst:Linkable");
    expect(pulumiTypeForKind("aws.Cdn")).toBe("sst:aws:CDN");
  });

  test("detects matched, missing, and extra SST resources", async () => {
    const state = await readState();
    expect(driftAgainst(fixtureGraph, state)).toEqual({
      missingFromState: [],
      unexpectedInState: [],
    });
    const withMissing = {
      ...fixtureGraph,
      nodes: [...fixtureGraph.nodes, { ...fixtureGraph.nodes[0]!, id: "n2", name: "NotDeployed" }],
    };
    expect(driftAgainst(withMissing, state).missingFromState).toEqual([
      { name: "NotDeployed", type: "sst:sst:Linkable" },
    ]);
    const withCustom = {
      ...state,
      resources: [
        ...state.resources,
        {
          ...state.resources.find((r) => r.type === "sst:sst:Linkable")!,
          name: "CustomOnly",
          urn: "urn:test::sst:sst:Linkable::CustomOnly",
        },
      ],
    };
    expect(driftAgainst(fixtureGraph, withCustom).unexpectedInState).toEqual([
      { name: "CustomOnly", type: "sst:sst:Linkable" },
    ]);
  });

  test("main entry builds for browsers without Node builtins", async () => {
    const result = await Bun.build({
      entrypoints: [new URL("../src/index.ts", import.meta.url).pathname],
      target: "browser",
      write: false,
    } as unknown as Bun.BuildConfig);
    expect(result.success).toBe(true);
    const bundleText = (await Promise.all(result.outputs.map((output) => output.text()))).join(
      "\n",
    );
    expect(bundleText).not.toContain("node:fs");
  });
});
