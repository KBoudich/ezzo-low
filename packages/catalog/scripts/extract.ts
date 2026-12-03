/**
 * Builds src/catalog.json from SST's own component sources, so the palette and the
 * property forms describe exactly the SST version pinned in sst-project/package.json.
 *
 * Run with `bun run extract` (it installs SST's platform sources first).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ClassDeclaration,
  type InterfaceDeclaration,
  Project,
  type PropertySignature,
  type SourceFile,
} from "ts-morph";
import type { Component, Control, Prop } from "../src/types";

const here = import.meta.dir;
const platform = join(here, "../sst-project/.sst/platform");
const sstVersion = JSON.parse(readFileSync(join(here, "../sst-project/package.json"), "utf8"))
  .dependencies.sst as string;
const project = new Project({ skipAddingFilesFromTsConfig: true });

// Frontend components (Astro, Nextjs, ...) extend an abstract SsrSite that lives in another file,
// and their args extend interfaces from other files too. So lookups go across the whole tree,
// preferring the same file, then the same namespace folder.
const all = project.addSourceFilesAtPaths(join(platform, "src/components/**/*.ts"));
function lookup<T>(from: SourceFile, find: (f: SourceFile) => T | undefined): T | undefined {
  const sameDir = all.filter((f) => f.getDirectoryPath() === from.getDirectoryPath());
  for (const f of [from, ...sameDir, ...all]) {
    const hit = find(f);
    if (hit) return hit;
  }
  return undefined;
}

function unwrap(type: string): string {
  let t = type.trim();
  for (;;) {
    const m = t.match(/^(?:Input|Prettify|\$util\.Input|Output)<([\s\S]*)>$/);
    if (!m) break;
    t = m[1]!.trim();
  }
  return t.replace(/^\|\s*/, "");
}

/** Splits a union on top-level `|` only. */
function unionParts(t: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  let quote: string | undefined;
  for (const ch of t) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    if ("<({[".includes(ch)) depth++;
    if (">)}]".includes(ch)) depth--;
    if (ch === "|" && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function classify(name: string, rawType: string): { control: Control; options?: string[] } {
  if (name === "transform") return { control: "code-only" };
  if (name === "link") return { control: "link" };
  const parts = unionParts(unwrap(rawType))
    .map(unwrap)
    .filter((p) => p !== "undefined");
  const all = (re: RegExp) => parts.length > 0 && parts.every((p) => re.test(p));
  if (all(/^boolean$|^true$|^false$/)) return { control: "switch" };
  if (all(/^string$/)) return { control: "text" };
  if (all(/^number$/)) return { control: "number" };
  if (all(/^"[^"]*"$/)) return { control: "select", options: parts.map((p) => p.slice(1, -1)) };
  if (all(/^Duration\w*$/)) return { control: "duration" };
  if (all(/^Size\w*$/)) return { control: "size" };
  return { control: "complex" };
}

function firstParagraph(text: string | undefined): string | undefined {
  return (
    text
      ?.trim()
      .split(/\n\s*\n/)[0]
      ?.replace(/\s+/g, " ") || undefined
  );
}

/** A property on an interface or on anything it extends. */
function findProp(
  decl: InterfaceDeclaration | undefined,
  name: string,
  depth = 0,
): PropertySignature | undefined {
  if (!decl || depth > 6) return undefined;
  const own = decl.getProperty(name);
  if (own) return own;
  for (const e of decl.getExtends()) {
    const base = lookup(decl.getSourceFile(), (f) => f.getInterface(e.getExpression().getText()));
    const hit = findProp(base, name, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

/** `SsrSiteArgs["path"]` -> the type that prop has on SsrSiteArgs. */
function resolveIndexed(p: PropertySignature, raw: string, depth = 0): string {
  const m = raw.trim().match(/^(\w+)\["(\w+)"\]$/);
  if (!m || depth > 4) return raw;
  const target = findProp(
    lookup(p.getSourceFile(), (f) => f.getInterface(m[1]!)),
    m[2]!,
  );
  const next = target?.getTypeNode()?.getText();
  return target && next ? resolveIndexed(target, next, depth + 1) : raw;
}

function toProp(p: PropertySignature): Prop {
  const raw = resolveIndexed(p, p.getTypeNode()?.getText() ?? "unknown");
  const doc = p.getJsDocs().at(-1);
  const tag = (n: string) => doc?.getTags().find((t) => t.getTagName() === n);
  const prop: Prop = {
    name: p.getName(),
    optional: p.hasQuestionToken(),
    // Comments inside inline object types are noise for a form and for a model prompt.
    type: unwrap(raw)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\s+/g, " "),
    ...classify(p.getName(), raw),
  };
  const description = firstParagraph(doc?.getDescription());
  if (description) prop.description = description;
  const def = tag("default")?.getCommentText()?.replace(/`/g, "").trim();
  if (def) prop.default = def;
  if (tag("deprecated")) prop.deprecated = true;
  return prop;
}

function propsOf(decl: InterfaceDeclaration | undefined, seen = new Set<string>()): Prop[] {
  if (!decl || seen.has(decl.getName())) return [];
  seen.add(decl.getName());
  const inherited = decl.getExtends().flatMap((e) => {
    const name = e.getExpression().getText();
    return propsOf(
      lookup(decl.getSourceFile(), (f) => f.getInterface(name)),
      seen,
    );
  });
  const own = decl.getProperties().map(toProp);
  return [...inherited.filter((i) => !own.some((o) => o.name === i.name)), ...own];
}

/** A class and its ancestors, nearest first, stopping at SST's `Component` base. */
function lineage(cls: ClassDeclaration): { chain: ClassDeclaration[]; isComponent: boolean } {
  const chain = [cls];
  for (let cur = cls; ; ) {
    const base = cur.getExtends()?.getExpression().getText();
    if (base === "Component") return { chain, isComponent: true };
    const next = base ? lookup(cur.getSourceFile(), (f) => f.getClass(base)) : undefined;
    if (!next || chain.includes(next)) return { chain, isComponent: false };
    chain.push(next);
    cur = next;
  }
}

const components: Component[] = [];
for (const ns of ["aws", "cloudflare"]) {
  const dir = join(platform, "src/components", ns);
  // Only what the namespace index re-exports is constructible as `sst.<ns>.<Name>`.
  // This also skips the v1 classes SST keeps beside current ones under the same class name.
  const index = project.addSourceFileAtPath(join(dir, "index.ts"));
  for (const exp of index.getExportDeclarations()) {
    const spec = exp.getModuleSpecifierValue();
    if (!spec) continue;
    const file = project.addSourceFileAtPathIfExists(join(dir, `${spec.replace(/\.js$/, "")}.ts`));
    for (const cls of file?.getClasses() ?? []) {
      if (!cls.isExported() || cls.isAbstract()) continue;
      const { chain, isComponent } = lineage(cls);
      if (!isComponent) continue;
      const ctor = chain.map((c) => c.getConstructors()[0]).find((c) => c !== undefined);
      const [nameParam, argsParam] = ctor?.getParameters() ?? [];
      if (nameParam?.getTypeNode()?.getText() !== "string") continue;
      const argsType = argsParam?.getTypeNode()?.getText();
      const decl = argsType
        ? lookup(ctor!.getSourceFile(), (f) => f.getInterface(argsType))
        : undefined;
      const methods = new Set<string>();
      const deprecatedMethods = new Set<string>();
      for (const c of chain) {
        for (const m of c.getMethods()) {
          const hidden = m.isStatic() || m.hasModifier("private") || m.hasModifier("protected");
          if (hidden || m.getName() === "getSSTLink") continue;
          methods.add(m.getName());
          if (m.getJsDocs().some((d) => d.getTags().some((t) => t.getTagName() === "deprecated")))
            deprecatedMethods.add(m.getName());
        }
      }
      const component: Component = {
        kind: `${ns}.${cls.getName()}`,
        ctor: `sst.${ns}.${cls.getName()}`,
        linkable: chain.some((c) => c.getImplements().some((i) => /Linkable/.test(i.getText()))),
        props: propsOf(decl).filter((p) => !p.name.startsWith("_")),
        methods: [...methods],
      };
      const description = firstParagraph(cls.getJsDocs().at(-1)?.getDescription());
      if (description) component.description = description;
      if (
        chain.some((c) =>
          c.getJsDocs().some((d) => d.getTags().some((t) => t.getTagName() === "deprecated")),
        )
      )
        component.deprecated = true;
      if (deprecatedMethods.size) component.deprecatedMethods = [...deprecatedMethods];
      components.push(component);
    }
  }
}
components.sort((a, b) => a.kind.localeCompare(b.kind));

const kinds = new Set(components.map((c) => c.kind));
if (kinds.size !== components.length) throw new Error("duplicate component kinds in catalog");

writeFileSync(
  join(here, "../src/catalog.json"),
  `${JSON.stringify({ sstVersion, components }, null, 2)}\n`,
);
const props = components.flatMap((c) => c.props.filter((p) => !p.deprecated));
const simple = props.filter((p) => !["complex", "code-only", "link"].includes(p.control)).length;
console.log(
  `SST ${sstVersion}: ${components.length} components, ${props.length} props, ${simple} with a simple form control`,
);
