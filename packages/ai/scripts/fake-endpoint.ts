/**
 * A stand-in model endpoint for trying the chat panel without a key or network.
 * Run `bun packages/ai/scripts/fake-endpoint.ts`, then in the assistant's settings set
 * Endpoint to http://localhost:5197 and any non-empty API key.
 * It always proposes the same change: a web frontend and a "get order" endpoint.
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

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const server = Bun.serve({
  port: 5197,
  async fetch(req) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const body = (await req.json()) as { messages: { content: string }[] };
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
