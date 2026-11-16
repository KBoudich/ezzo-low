import { describe, expect, test } from "bun:test";
import { driftAgainst, readState } from "../src";

const fixtureGraph = {
  version: 1 as const,
  app: { name: "ezzo-state-fixture", region: "local" },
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
  test("reads the real Pulumi snapshot, outputs, and captured update history", async () => {
    const state = await readState();

    expect(state.resources.some((resource) => resource.type === "sst:sst:Linkable")).toBe(true);
    expect(
      state.resources.some((resource) => resource.type === "random:index/randomPet:RandomPet"),
    ).toBe(true);
    expect(state.resources.some((resource) => resource.type === "command:local:Command")).toBe(
      true,
    );
    expect(state.outputs).toMatchObject({
      suffix: "JVyG3fUkf5",
      command: "fixture-command",
    });
    expect(state.updates.map((update) => update.kind)).toEqual(["deploy", "refresh", "deploy"]);
    expect(state.updates[2]?.changes.length).toBeGreaterThan(0);
  });

  test("matches an SST component by its Pulumi type and component name", async () => {
    const state = await readState();

    expect(driftAgainst(fixtureGraph, state)).toEqual({
      missingFromState: [],
      unexpectedInState: [],
    });
    expect(
      driftAgainst(
        {
          ...fixtureGraph,
          nodes: [
            ...fixtureGraph.nodes,
            { ...fixtureGraph.nodes[0]!, id: "n2", name: "MissingLink" },
          ],
        },
        state,
      ).missingFromState,
    ).toEqual([{ name: "MissingLink", type: "sst:sst:Linkable" }]);
  });
});
