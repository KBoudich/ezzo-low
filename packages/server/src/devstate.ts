import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Graph } from "@ezzo-low/graph";
import { type Drift, driftAgainst, parseSnapshot, type State } from "@ezzo-low/state";

/** What we remember about the deployed dev stage of one stack. `state` is null when nothing is deployed. */
export type SavedDevState = { fetchedAt: string; state: State | null; note?: string };

export type DevView = {
  fetchedAt?: string;
  deployed: boolean;
  note?: string;
  resources: { type: string; name: string }[];
  urls: { label: string; url: string }[];
  drift?: Drift;
};

export const NOT_DEPLOYED_NOTE = "Nothing is deployed to dev";

const URL_PATTERN = /^https?:\/\/\S+$/;

/** Turns the raw output of `sst state export` into what we keep. An empty or removed stack means "not deployed". */
export function stateFromExport(stdout: string): SavedDevState {
  const fetchedAt = new Date().toISOString();
  try {
    return { fetchedAt, state: parseSnapshot(stdout) };
  } catch (error) {
    const message = (error as Error).message;
    if (message.includes("empty or has been removed"))
      return { fetchedAt, state: null, note: NOT_DEPLOYED_NOTE };
    return {
      fetchedAt,
      state: null,
      note: `Could not read the dev state: ${message.slice(0, 160)}`,
    };
  }
}

/** URLs worth showing: the stack's own outputs first, then any `url` an SST component reports. */
export function urlsFrom(state: State): { label: string; url: string }[] {
  const found = new Map<string, string>();
  const add = (label: string, value: unknown) => {
    if (typeof value === "string" && URL_PATTERN.test(value) && !found.has(value))
      found.set(value, label);
  };
  for (const [key, value] of Object.entries(state.outputs)) {
    if (value && typeof value === "object")
      for (const [inner, v] of Object.entries(value)) add(`${key}.${inner}`, v);
    else add(key, value);
  }
  for (const resource of state.resources) {
    if (!resource.type.startsWith("sst:")) continue;
    add(resource.name, resource.outputs.url);
    add(resource.name, resource.outputs._hint);
  }
  return [...found].map(([url, label]) => ({ label, url }));
}

/** What the dev panel shows, compared against the graph as it is now. */
export function viewOf(saved: SavedDevState | undefined, graph: Graph): DevView {
  if (!saved) return { deployed: false, resources: [], urls: [], note: "Not checked yet" };
  if (!saved.state) {
    return {
      fetchedAt: saved.fetchedAt,
      deployed: false,
      resources: [],
      urls: [],
      ...(saved.note ? { note: saved.note } : {}),
    };
  }
  return {
    fetchedAt: saved.fetchedAt,
    deployed: true,
    resources: saved.state.resources
      .filter((r) => r.type.startsWith("sst:") && !r.type.endsWith(":LinkRef"))
      .map((r) => ({ type: r.type, name: r.name })),
    urls: urlsFrom(saved.state),
    drift: driftAgainst(graph, saved.state),
  };
}

/** The local `dev` stage and the cloud preview keep separate state, so one never overwrites the other. */
export const DEV_STATE_FILE = "dev-state.json";
export const PREVIEW_STATE_FILE = "preview-state.json";

const pathOf = (homeDir: string, stackId: string, file: string) =>
  join(homeDir, "stacks", stackId, file);

export async function loadDevState(
  homeDir: string,
  stackId: string,
  file: string = DEV_STATE_FILE,
): Promise<SavedDevState | undefined> {
  try {
    return JSON.parse(await readFile(pathOf(homeDir, stackId, file), "utf8")) as SavedDevState;
  } catch {
    return undefined;
  }
}

export async function saveDevState(
  homeDir: string,
  stackId: string,
  saved: SavedDevState,
  file: string = DEV_STATE_FILE,
): Promise<void> {
  await writeFile(pathOf(homeDir, stackId, file), `${JSON.stringify(saved)}\n`);
}
