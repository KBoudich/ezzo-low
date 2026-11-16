/**
 * A stand-in model endpoint for trying the chat panel without a key or network.
 * Run `bun packages/ai/scripts/fake-endpoint.ts`, then in the assistant's settings set
 * Endpoint to http://localhost:5197 and any non-empty API key.
 * On the canvas it always proposes the same change: a web frontend and a "get order" endpoint.
 * In the workbench it always writes the same small page.
 */
const operations = [
  { op: "addNode", kind: "aws.Astro", name: "Web" },
  { op: "connect", from: "Web", to: "Api" },
  {
    op: "addNode",
    kind: "aws.Function",
    name: "GetOrder",
    props: { handler: "packages/functions/src/get-order.handler" },
  },
  { op: "connect", from: "Api", to: "GetOrder", route: "GET /orders/{id}" },
  { op: "connect", from: "GetOrder", to: "Orders" },
  // Deliberately invalid, to show how skipped operations are reported.
  { op: "connect", from: "Receipts", to: "GetOrder" },
];

// What the fake "model" writes in the workbench. The last entry of each is not allowed
// and shows how refused writes are reported.
const reactFiles = [
  {
    path: "src/App.tsx",
    contents: `import { useState } from "react";

export function App() {
  const [count, setCount] = useState(0);
  return (
    <main className="mx-auto max-w-xl p-8">
      <h1 className="text-2xl font-semibold">Written by the fake assistant</h1>
      <button
        className="mt-4 rounded bg-orange-600 px-4 py-2 font-medium text-white"
        onClick={() => setCount(count + 1)}
      >
        Clicked {count} times
      </button>
    </main>
  );
}
`,
  },
  { path: "package.json", contents: "{}" },
];
const astroFiles = [
  {
    path: "src/pages/index.astro",
    contents: `---
import Layout from "../layouts/Layout.astro";
const now = new Date().getFullYear();
---

<Layout title="Fake assistant">
  <h1>Written by the fake assistant</h1>
  <p>Rendered on the server in {now}.</p>
</Layout>
`,
  },
  { path: "astro.config.mjs", contents: "" },
];

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const server = Bun.serve({
  port: 5197,
  async fetch(req) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const body = (await req.json()) as {
      messages: { content: string }[];
      tools?: { function: { name: string } }[];
    };
    // The workbench asks for files instead of canvas operations.
    if (body.tools?.[0]?.function.name === "write_files") {
      const astro = body.messages[0]?.content.includes("Astro");
      const files = astro ? astroFiles : reactFiles;
      return Response.json(
        {
          choices: [
            {
              message: {
                tool_calls: [
                  { function: { name: "write_files", arguments: JSON.stringify({ files }) } },
                ],
              },
            },
          ],
          usage: { total_tokens: 0 },
        },
        { headers: cors },
      );
    }
    // On the retry the client sends the errors back; answer with the valid operations only.
    const retry = body.messages.some((m) => m.content.includes("previous operations had errors"));
    const reply = {
      choices: [
        {
          message: {
            tool_calls: [
              {
                function: {
                  name: "apply_canvas_operations",
                  arguments: JSON.stringify({
                    operations: retry ? operations.slice(0, 5) : operations,
                  }),
                },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 0, completion_tokens: 0 },
    };
    return Response.json(reply, { headers: cors });
  },
});
console.log(`fake model endpoint on http://localhost:${server.port}`);
