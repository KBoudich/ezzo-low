/**
 * Builds src/providers/ from the provider packages that `sst install` puts next to SST's platform sources, so the
 * designer can offer every resource of a provider, not only SST's own components.
 *
 *   src/providers/<provider>/index.json     one line per resource: constructor path and a short description
 *   src/providers/<provider>/<module>.json  the arguments and outputs of each resource in a module (loaded on demand)
 *   src/providers/loaders.ts                the lazy imports of all of the above (generated)
 *
 * Run with `bun run extract:providers` (after `bun run extract` has installed SST's platform). Only the four
 * providers SST bundles are read: aws, cloudflare, random, tls and vercel.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Project, type PropertySignature } from "ts-morph";
import type { ProviderArg, ProviderClass, ProviderIndex } from "../src/provider-types";
import { brief, controlOf, unwrap } from "./provider-controls";

const here = import.meta.dir;
const nodeModules = join(here, "../sst-project/.sst/platform/node_modules");
const out = join(here, "../src/providers");
/** Provider name (the global in an infra file) and where its package is installed. */
export const PROVIDERS = [
  { name: "aws", dir: "@pulumi/aws" },
  { name: "cloudflare", dir: "@pulumi/cloudflare" },
  { name: "random", dir: "@pulumi/random" },
  { name: "tls", dir: "@pulumi/tls" },
  { name: "vercel", dir: "@pulumiverse/vercel" },
] as const;

function argOf(p: PropertySignature): ProviderArg {
  const type = p.getTypeNode()?.getText() ?? "unknown";
  const doc = p
    .getJsDocs()
    .map((d) => d.getDescription())
    .join(" ");
  const deprecated = p
    .getJsDocs()
    .some((d) => d.getTags().some((t) => t.getTagName() === "deprecated"));
  const { control, options } = controlOf(type);
  return {
    name: p.getName(),
    type: unwrap(type).replace(/\s+/g, " ").slice(0, 120),
    control,
    ...(options ? { options } : {}),
    ...(p.hasQuestionToken() ? { optional: true } : {}),
    ...(deprecated ? { deprecated: true } : {}),
    description: brief(doc),
  };
}

function extract(
  provider: string,
  dir: string,
): {
  index: ProviderIndex;
  byModule: Map<string, Record<string, ProviderClass>>;
} {
  const root = join(nodeModules, dir);
  // Some packages write their version with a leading v (`v5.0.1`); SST's `providers` wants it without.
  const version = (
    JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version as string
  ).replace(/^v/, "");
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
  });
  // Resources live one folder down (`aws/s3/bucketV2.d.ts`) or at the top (`cloudflare/record.d.ts`).
  const files = [
    ...project.addSourceFilesAtPaths(join(root, "*/*.d.ts")),
    ...project.addSourceFilesAtPaths(join(root, "*.d.ts")),
  ].filter(
    (f) => !/\/(index|config|provider|utilities|types)\b/.test(f.getFilePath().slice(root.length)),
  );

  const index: ProviderIndex = { provider, version, classes: [] };
  const byModule = new Map<string, Record<string, ProviderClass>>();
  for (const file of files) {
    const rel = file
      .getFilePath()
      .slice(root.length + 1)
      .replace(/\.d\.ts$/, "");
    const module = rel.includes("/") ? rel.split("/")[0]! : "";
    for (const cls of file.getClasses()) {
      if (!cls.isExported() || cls.getExtends()?.getText() !== "pulumi.CustomResource") continue;
      const name = cls.getName()!;
      const ctor = [provider, module, name].filter(Boolean).join(".");
      const argsType = cls.getConstructors()[0]?.getParameters()[1]?.getTypeNode()?.getText();
      const args = argsType ? file.getInterface(argsType) : undefined;
      const outputs = cls
        .getProperties()
        .filter((p) => p.isReadonly() && !p.isStatic() && p.getName() !== "urn")
        .map((p) => ({
          name: p.getName(),
          type: unwrap(p.getTypeNode()?.getText() ?? "unknown").slice(0, 80),
        }));
      const doc = brief(
        cls
          .getJsDocs()
          .map((d) => d.getDescription())
          .join(" "),
      );
      const entry: ProviderClass = {
        ctor,
        description: doc,
        args: (args?.getProperties() ?? []).map(argOf),
        outputs,
      };
      index.classes.push({ ctor, description: doc });
      const bucket = byModule.get(module) ?? {};
      bucket[ctor] = entry;
      byModule.set(module, bucket);
    }
  }
  index.classes.sort((a, b) => a.ctor.localeCompare(b.ctor));
  return { index, byModule };
}

// Read every provider first: a failure part-way must not leave the output half deleted.
const extracted = PROVIDERS.map(({ name, dir }) => ({ name, ...extract(name, dir) }));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const loaders: string[] = [];
const versions: Record<string, string> = {};
for (const { name: provider, index, byModule } of extracted) {
  versions[provider] = index.version;
  mkdirSync(join(out, provider), { recursive: true });
  writeFileSync(join(out, provider, "index.json"), `${JSON.stringify(index)}\n`);
  const moduleLoaders: string[] = [];
  for (const [module, classes] of [...byModule].sort(([a], [b]) => a.localeCompare(b))) {
    const file = `${module || "_root"}.json`;
    writeFileSync(join(out, provider, file), `${JSON.stringify(classes)}\n`);
    moduleLoaders.push(`    ${JSON.stringify(module)}: () => import("./${provider}/${file}"),`);
  }
  loaders.push(
    `  ${provider}: {\n    index: () => import("./${provider}/index.json"),\n    modules: {\n${moduleLoaders.join("\n")}\n    },\n  },`,
  );
  console.log(
    `${provider}@${index.version}: ${index.classes.length} resources in ${byModule.size} modules`,
  );
}
writeFileSync(
  join(out, "loaders.ts"),
  `// Generated by scripts/extract-provider.ts. Do not edit.
/** The version of each provider's package, the one \`providers\` in sst.config pins. */
export const providerVersions = ${JSON.stringify(versions)} as const;

export const providerLoaders = {
${loaders.join("\n")}
} as const;
`,
);
