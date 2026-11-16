import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(
  import.meta.dir,
  "../../catalog/sst-project/.sst/platform/src/components",
);
const catalogPath = path.resolve(import.meta.dir, "../../catalog/src/catalog.json");
const output = path.resolve(import.meta.dir, "../src/pulumi-types.json");
const catalog = JSON.parse(await readFile(catalogPath, "utf8")) as {
  components: { kind: string; ctor: string }[];
};
async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((entry) =>
        entry.isDirectory()
          ? files(path.join(dir, entry.name))
          : entry.name.endsWith(".ts")
            ? [path.join(dir, entry.name)]
            : [],
      ),
    )
  ).flat();
}
const all = await files(root);
const mapping: Record<string, string | null> = {};
for (const item of catalog.components) {
  const [namespace] = item.kind.split(".");
  const className = item.ctor.split(".").at(-1);
  if (!namespace || !className) {
    mapping[item.kind] = null;
    continue;
  }
  const candidates: { value: string; legacy: boolean }[] = [];
  for (const file of all.filter((file) => file.includes(`${path.sep}${namespace}${path.sep}`))) {
    const source = await readFile(file, "utf8");
    const variable = new RegExp(`\\b${className}\\.__pulumiType = (\\w+)`).exec(source)?.[1];
    const found =
      variable && new RegExp(`const ${variable} = [\\"']([^\\"']+)[\\"']`).exec(source)?.[1];
    if (found) candidates.push({ value: found, legacy: /-v1\.ts$/.test(file) });
  }
  const current = candidates.filter((candidate) => !candidate.legacy);
  mapping[item.kind] =
    current.length === 1
      ? current[0]!.value
      : candidates.length === 1
        ? candidates[0]!.value
        : null;
}
const linkableSource = await readFile(path.join(root, "linkable.ts"), "utf8");
const linkableType = /export class Linkable[\s\S]*?super\("(sst:[^"]+)"/.exec(linkableSource)?.[1];
mapping["sst.Linkable"] = linkableType ?? null;
await writeFile(output, `${JSON.stringify(mapping, null, 2)}\n`);
const unknown = Object.entries(mapping)
  .filter(([, value]) => value === null)
  .map(([kind]) => kind);
console.log(
  JSON.stringify(
    {
      mapped: Object.keys(mapping).length - unknown.length,
      total: Object.keys(mapping).length,
      unknown,
    },
    null,
    2,
  ),
);
