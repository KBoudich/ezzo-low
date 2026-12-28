import { describe, expect, test } from "bun:test";
import { checkProjectWrites, isCanvasProjectFileWritable } from "../src/frontend";

describe("Canvas Assistant project file tools", () => {
  test("allows non-managed project files and blocks managed infra/CI/env/traversal paths", () => {
    expect(isCanvasProjectFileWritable("package.json")).toBe(true);
    expect(isCanvasProjectFileWritable("Dockerfile")).toBe(true);
    expect(isCanvasProjectFileWritable("tsconfig.json")).toBe(true);
    expect(isCanvasProjectFileWritable("packages/workers/src/on-sale-edge-gate.ts")).toBe(true);
    expect(isCanvasProjectFileWritable("packages/functions/src/orders.ts")).toBe(true);

    // Managed canvas files must be edited via propose_canvas_changes, never file tools
    expect(isCanvasProjectFileWritable("infra/app.ts")).toBe(false);
    expect(isCanvasProjectFileWritable("sst.config.ts")).toBe(false);
    expect(isCanvasProjectFileWritable("lowcode/app.graph.json")).toBe(false);

    // CI, git, secrets, and node_modules are blocked
    expect(isCanvasProjectFileWritable(".github/workflows/ezzo-deploy.yml")).toBe(false);
    expect(isCanvasProjectFileWritable(".gitlab-ci.yml")).toBe(false);
    expect(isCanvasProjectFileWritable(".env")).toBe(false);
    expect(isCanvasProjectFileWritable("packages/workers/.env.local")).toBe(false);
    expect(isCanvasProjectFileWritable("node_modules/sst/index.js")).toBe(false);
  });

  test("checkProjectWrites applies search/replace edits to Worker files and rejects managed files", () => {
    const base = {
      "packages/workers/src/on-sale-edge-gate.ts": `export default {\n  async fetch() { return new Response("ok"); }\n};\n`,
      "infra/app.ts": `export const Api = new sst.aws.ApiGatewayV2("Api");\n`,
    };
    const res = checkProjectWrites(
      [
        {
          path: "packages/workers/src/on-sale-edge-gate.ts",
          edits: [
            {
              search: "export default {",
              replace: "export class VirtualWaitingRoom {}\n\nexport default {",
            },
          ],
        },
        {
          path: "infra/app.ts",
          contents: "// hacked",
        },
      ],
      base,
    );
    expect(res.files["packages/workers/src/on-sale-edge-gate.ts"]).toContain(
      "export class VirtualWaitingRoom {}",
    );
    expect(res.files["infra/app.ts"]).toBeUndefined();
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0]).toContain("infra/app.ts");
  });
});
