/**
 * Builds src/catalog.json from SST's own component sources, so the palette and the
 * property forms describe exactly the SST version pinned in sst-project/package.json.
 *
 * Run with `bun run extract` (it installs SST's platform sources first).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type InterfaceDeclaration, Project, type PropertySignature } from "ts-morph";
import type { Component, Control, Prop } from "../src/types";

const here = import.meta.dir;
const platform = join(here, "../sst-project/.sst/platform");
const sstVersion = JSON.parse(readFileSync(join(here, "../sst-project/package.json"), "utf8"))
  .dependencies.sst as string;
const project = new Project({ skipAddingFilesFromTsConfig: true });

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

function toProp(p: PropertySignature): Prop {
  const raw = p.getTypeNode()?.getText() ?? "unknown";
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
  const inherited = decl
    .getExtends()
    .flatMap((e) => propsOf(decl.getSourceFile().getInterface(e.getExpression().getText()), seen));
  const own = decl.getProperties().map(toProp);
  return [...inherited.filter((i) => !own.some((o) => o.name === i.name)), ...own];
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
      if (cls.getExtends()?.getExpression().getText() !== "Component") continue;
      const [nameParam, argsParam] = cls.getConstructors()[0]?.getParameters() ?? [];
      if (nameParam?.getTypeNode()?.getText() !== "string") continue;
      const argsType = argsParam?.getTypeNode()?.getText();
      const decl = argsType ? file!.getInterface(argsType) : undefined;
      const component: Component = {
        kind: `${ns}.${cls.getName()}`,
        ctor: `sst.${ns}.${cls.getName()}`,
        linkable: cls.getImplements().some((i) => /Linkable/.test(i.getText())),
        props: propsOf(decl).filter((p) => !p.name.startsWith("_")),
        methods: cls
          .getMethods()
          .filter(
            (m) =>
              !m.isStatic() &&
              !m.hasModifier("private") &&
              !m.hasModifier("protected") &&
              m.getName() !== "getSSTLink",
          )
          .map((m) => m.getName()),
      };
      const description = firstParagraph(cls.getJsDocs().at(-1)?.getDescription());
      if (description) component.description = description;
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
