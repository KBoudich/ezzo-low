import { expect, test } from "bun:test";
import { askForFiles, checkWrites } from "../src";

test("writes are limited to unlocked files under src/", () => {
  const r = checkWrites([
    { path: "src/App.tsx", contents: "a" },
    { path: "./src/components/Table.tsx", contents: "b" },
    { path: "src/api.ts", contents: "x" },
    { path: "package.json", contents: "x" },
    { path: "src/../../.env", contents: "x" },
    { path: "/etc/passwd", contents: "x" },
    { path: "src/NoContents.tsx" },
  ]);
  expect(Object.keys(r.files)).toEqual(["src/App.tsx", "src/components/Table.tsx"]);
  expect(r.rejected).toHaveLength(5);
});

test("the client returns checked files from the tool call", async () => {
  const body = {
    usage: { total_tokens: 42 },
    choices: [
      {
        message: {
          tool_calls: [
            {
              function: {
                arguments: JSON.stringify({
                  files: [
                    { path: "src/App.tsx", contents: "ok" },
                    { path: "vite.config.ts", contents: "no" },
                  ],
                }),
              },
            },
          ],
        },
      },
    ],
  };
  const fake = (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
  const r = await askForFiles({ apiKey: "k", model: "m", context: {}, request: "x", fetch: fake });
  expect(r.files).toEqual({ "src/App.tsx": "ok" });
  expect(r.rejected).toEqual(["vite.config.ts is locked"]);
  expect(r.tokens).toBe(42);
});
