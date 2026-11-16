import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEventLog, parseSnapshot, type State, StateSchema } from "./index";

const defaultFixtures = fileURLToPath(new URL("../test/fixtures/", import.meta.url));
const eventPattern =
  /^\s*(?:\+\+|\+-|--|\+|-|~)\s+([^\s]+)\s+(.+?)\s+(creating|created|updating|updated|deleting|deleted|replacing|replaced|refreshing|refreshed)(?:\s|$)/;
type EventKind = "deploy" | "refresh" | "remove" | "import";

/** Best-effort extraction from Pulumi's human-readable text. Unknown formats safely yield no changes. */
export function parsePulumiLog(text: string): { resource: string; action: string }[] {
  const changes = new Map<string, { resource: string; action: string }>();
  for (const line of text.split(/\r?\n/)) {
    const match = eventPattern.exec(line);
    if (match?.[1] && match[2] && match[3]) {
      const resource = `${match[1]} ${match[2]}`;
      changes.set(`${resource}:${match[3]}`, { resource, action: match[3] });
    }
  }
  return [...changes.values()];
}

/** Node-only fixture convenience. The browser API is parseSnapshot(text) from the package root. */
export async function readState(fixturesDirectory = defaultFixtures): Promise<State> {
  const text = await readFile(path.join(fixturesDirectory, "state-snapshot.json"), "utf8");
  const state = parseSnapshot(text);
  const eventFiles = (await readdir(fixturesDirectory)).flatMap((file) => {
    const match =
      /^(deploy|refresh|changed-deploy|failed-deploy|remove)--([a-f0-9]{24})\.ndjson$/.exec(file);
    if (!match?.[1] || !match[2]) return [];
    const kind: EventKind =
      match[1] === "refresh" ? "refresh" : match[1] === "remove" ? "remove" : "deploy";
    return [{ file, id: match[2], kind }];
  });
  const updates = await Promise.all(
    eventFiles.map(async ({ file, id, kind }) =>
      parseEventLog(await readFile(path.join(fixturesDirectory, file), "utf8"), id, kind),
    ),
  );
  return StateSchema.parse({
    ...state,
    updates: updates
      .filter((update) => update !== undefined)
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt)),
  });
}
