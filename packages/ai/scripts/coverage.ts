/**
 * What the app can build from SST, and what it knowingly cannot, with the reason. Run: bun run catalog:coverage
 * No model is called. Add --json for a machine-readable form.
 */
import { components, METHOD_STATUS, rulesFor, sstVersion } from "@ezzo-low/catalog";
import { DESIGN_KINDS } from "../src/design";
import { kindHints } from "../src/vision";

const inReader = new Set(Object.keys(kindHints));
const inDesigner = new Set(DESIGN_KINDS);

type Row = {
  kind: string;
  deprecated: boolean;
  reader: boolean;
  designer: boolean;
  connections: string[];
};
const rows: Row[] = [...components.entries()].map(([kind, c]) => ({
  kind,
  deprecated: c.deprecated === true,
  reader: inReader.has(kind),
  designer: inDesigner.has(kind),
  connections: [
    ...new Set(
      rulesFor(kind)
        .filter((r) => r.kind !== "link")
        .map((r) => r.kind),
    ),
  ],
}));
const methods = Object.entries(METHOD_STATUS);
const count = (s: string) => methods.filter(([, v]) => v.status === s).length;
const aws = rows.filter((r) => r.kind.startsWith("aws."));

const report = {
  sstVersion,
  components: {
    total: rows.length,
    aws: aws.length,
    cloudflare: rows.length - aws.length,
    deprecated: rows.filter((r) => r.deprecated).map((r) => r.kind),
    awsNotKnownToReaderOrDesigner: aws
      .filter((r) => !r.reader && !r.designer && !r.deprecated)
      .map((r) => r.kind),
    awsReaderOnly: aws.filter((r) => r.reader && !r.designer).map((r) => r.kind),
    awsDesignerOnly: aws.filter((r) => !r.reader && r.designer).map((r) => r.kind),
  },
  methods: {
    total: methods.length,
    wired: count("wired"),
    notModelled: count("not-modelled"),
    codeOnly: count("code-only"),
    deprecated: count("deprecated"),
  },
  notModelled: methods.flatMap(([m, v]) =>
    v.status === "not-modelled" ? [{ method: m, reason: v.reason }] : [],
  ),
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const c = report.components;
  const m = report.methods;
  console.log(`SST ${report.sstVersion} coverage`);
  console.log(
    `Components: ${c.total} (${c.aws} aws, ${c.cloudflare} cloudflare), ${c.deprecated.length} deprecated by SST`,
  );
  console.log(
    `Methods:    ${m.total} | ${m.wired} wired | ${m.notModelled} not modelled yet | ${m.codeOnly} code only | ${m.deprecated} deprecated`,
  );
  console.log(
    `\nAWS components the reader and designer do not know (${c.awsNotKnownToReaderOrDesigner.length}):\n  ${c.awsNotKnownToReaderOrDesigner.join(", ") || "none"}`,
  );
  console.log(
    `\nSST supports these, the canvas does not draw them yet (${report.notModelled.length}):`,
  );
  for (const n of report.notModelled) console.log(`  ${n.method}: ${n.reason}`);
  console.log(`\nDeprecated by SST: ${c.deprecated.join(", ") || "none"}`);
}
