/**
 * Simulated offline AI endpoint for trying the assistant without an API key or network.
 *
 * Run `bun run dev:fake-ai` (or `bun packages/ai/scripts/fake-endpoint.ts`), then in the
 * assistant's settings select "Custom OpenAI-Compatible" and set Endpoint to:
 *   http://localhost:5197
 *
 * All responses are deterministic fixtures clearly labeled as "[Simulated offline AI]".
 * Connect any of the 18 BYOK providers (or local Ollama / LM Studio) for real LLM generation.
 */

export const SIMULATED_MODEL_ID = "simulated-offline";
export const SIMULATED_LABEL = "[Simulated offline AI — no LLM API key used]";

const canvasOperations = [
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
];

const canvasOperationsWithAuth = [
  { op: "addNode", kind: "aws.Auth", name: "Auth" },
  { op: "addNode", kind: "aws.Astro", name: "Web" },
  { op: "connect", from: "Web", to: "Api" },
  { op: "connect", from: "Web", to: "Auth" },
  {
    op: "addNode",
    kind: "aws.Function",
    name: "GetOrder",
    props: { handler: "packages/functions/src/get-order.handler" },
  },
  { op: "connect", from: "Api", to: "GetOrder", route: "GET /orders/{id}", auth: "jwt" },
  { op: "connect", from: "GetOrder", to: "Orders" },
];

const reactFiles = [
  {
    path: "src/App.tsx",
    contents: `import { useState } from "react";

export function App() {
  const [count, setCount] = useState(0);
  return (
    <main className="mx-auto max-w-xl p-8">
      <p className="text-xs uppercase tracking-wide text-neutral-500">
        Simulated offline AI preview
      </p>
      <h1 className="mt-1 text-2xl font-semibold">ezzo-low offline walkthrough</h1>
      <p className="mt-2 text-sm text-neutral-600">
        This page was written by the local simulated endpoint (no LLM API key used).
        Connect any BYOK provider or Ollama in Assistant settings for live generation.
      </p>
      <button
        type="button"
        className="mt-4 rounded bg-orange-600 px-4 py-2 font-medium text-white"
        onClick={() => setCount((c) => c + 1)}
      >
        Clicked {count} times
      </button>
    </main>
  );
}
`,
  },
];

const astroFiles = [
  {
    path: "src/pages/index.astro",
    contents: `---
import Layout from "../layouts/Layout.astro";
const now = new Date().getFullYear();
---

<Layout title="Simulated offline AI preview">
  <p>Simulated offline AI preview (no LLM API key used)</p>
  <h1>ezzo-low offline walkthrough</h1>
  <p>Rendered on the server in {now}.</p>
</Layout>
`,
  },
];

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

type ChatMessage = { role?: string; content?: unknown };
type ChatTool = { function?: { name?: string } };
type ChatRequest = {
  model?: string;
  stream?: boolean;
  messages?: ChatMessage[];
  tools?: ChatTool[];
};

function messageText(m: ChatMessage): string {
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content)) {
    return m.content
      .map((part) => (typeof part === "object" && part && "text" in part ? String(part.text) : ""))
      .join("\n");
  }
  return "";
}

type FakeChoice =
  | { kind: "tool"; id: string; name: string; args: string; text?: string }
  | { kind: "text"; text: string };

function decideResponse(body: ChatRequest): FakeChoice {
  const messages = body.messages ?? [];
  const toolNames = new Set((body.tools ?? []).map((t) => t.function?.name).filter(Boolean));
  const toolMessages = messages.filter((m) => m.role === "tool");

  // Canvas assistant
  if (toolNames.has("propose_canvas_changes")) {
    if (toolMessages.length === 0) {
      return {
        kind: "tool",
        id: "call_sim_canvas_1",
        name: "propose_canvas_changes",
        args: JSON.stringify({ operations: canvasOperations }),
      };
    }
    const lastTool = messageText(toolMessages[toolMessages.length - 1] ?? {});
    const needsAuthRepair =
      toolMessages.length === 1 &&
      (lastTool.includes("zero trust") || lastTool.includes('"ok":false'));
    if (needsAuthRepair) {
      return {
        kind: "tool",
        id: "call_sim_canvas_2",
        name: "propose_canvas_changes",
        args: JSON.stringify({ operations: canvasOperationsWithAuth }),
        text: `${SIMULATED_LABEL} Proposed adding an Astro frontend (Web), JWT Auth, and a GET /orders/{id} Function wired to Orders. Review the canvas diff and click Accept to sync infra/app.ts.`,
      };
    }
    return {
      kind: "text",
      text: `${SIMULATED_LABEL} Proposed adding an Astro frontend (Web), JWT Auth, and a GET /orders/{id} Function wired to Orders. Review the canvas diff and click Accept to sync infra/app.ts.`,
    };
  }

  // Workbench site assistant
  if (toolNames.has("propose_file_changes")) {
    if (toolMessages.length === 0) {
      const systemText = messages.map(messageText).join("\n");
      const isAstro = systemText.includes("Astro") || systemText.includes("src/pages/index.astro");
      return {
        kind: "tool",
        id: "call_sim_site_1",
        name: "propose_file_changes",
        args: JSON.stringify({ files: isAstro ? astroFiles : reactFiles }),
        text: `${SIMULATED_LABEL} Proposed a sample page update for offline preview testing. Connect any BYOK provider or Ollama for live frontend generation.`,
      };
    }
    return {
      kind: "text",
      text: `${SIMULATED_LABEL} Proposed a sample page update for offline preview testing. Connect any BYOK provider or Ollama for live frontend generation.`,
    };
  }

  // Plain text / plan turn
  return {
    kind: "text",
    text: `${SIMULATED_LABEL} Sections: Header, interactive counter card. Calls: none. Look: clean neutral starter.`,
  };
}

function sseResponse(model: string, choice: FakeChoice): Response {
  const created = Math.floor(Date.now() / 1000);
  const id = `chatcmpl-sim-${created}`;
  const chunks: string[] = [];
  const push = (delta: Record<string, unknown>, finishReason: string | null = null) => {
    const payload = {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    };
    chunks.push(`data: ${JSON.stringify(payload)}\n\n`);
  };

  if (choice.kind === "tool") {
    if (choice.text) {
      push({ role: "assistant", content: choice.text });
    }
    push({
      role: "assistant",
      tool_calls: [
        {
          index: 0,
          id: choice.id,
          type: "function",
          function: { name: choice.name, arguments: choice.args },
        },
      ],
    });
    push({}, "tool_calls");
  } else {
    push({ role: "assistant", content: choice.text });
    push({}, "stop");
  }

  chunks.push(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    })}\n\n`,
  );
  chunks.push("data: [DONE]\n\n");

  return new Response(chunks.join(""), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    },
  });
}

function jsonResponse(model: string, choice: FakeChoice): Response {
  const created = Math.floor(Date.now() / 1000);
  const message =
    choice.kind === "tool"
      ? {
          role: "assistant",
          content: choice.text ?? null,
          tool_calls: [
            {
              id: choice.id,
              type: "function",
              function: { name: choice.name, arguments: choice.args },
            },
          ],
        }
      : { role: "assistant", content: choice.text };

  return Response.json(
    {
      id: `chatcmpl-sim-${created}`,
      object: "chat.completion",
      created,
      model,
      choices: [
        {
          index: 0,
          message,
          finish_reason: choice.kind === "tool" ? "tool_calls" : "stop",
        },
      ],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    },
    { headers: CORS_HEADERS },
  );
}

/** Pure fetch handler for the simulated offline OpenAI-compatible endpoint. */
export function createFakeEndpointHandler() {
  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "");

    if (req.method === "GET" && (path === "/models" || path === "/v1/models" || path === "")) {
      return Response.json(
        {
          object: "list",
          data: [
            {
              id: SIMULATED_MODEL_ID,
              object: "model",
              owned_by: "ezzo-low-simulated-offline",
            },
          ],
        },
        { headers: CORS_HEADERS },
      );
    }

    if (
      req.method === "POST" &&
      (path === "/chat/completions" || path === "/v1/chat/completions" || path === "")
    ) {
      let body: ChatRequest;
      try {
        body = (await req.json()) as ChatRequest;
      } catch {
        return Response.json(
          { error: "Invalid JSON body" },
          { status: 400, headers: CORS_HEADERS },
        );
      }
      const model = body.model || SIMULATED_MODEL_ID;
      const choice = decideResponse(body);
      return body.stream ? sseResponse(model, choice) : jsonResponse(model, choice);
    }

    return Response.json({ error: "Not found" }, { status: 404, headers: CORS_HEADERS });
  };
}

if (import.meta.main) {
  const port = Number(process.env.FAKE_AI_PORT ?? 5197);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: createFakeEndpointHandler(),
  });
  console.log(
    `Simulated offline AI endpoint listening on http://127.0.0.1:${server.port} (no LLM API key required)`,
  );
  console.log(
    `In ezzo-low: Assistant -> Key & endpoint -> Custom OpenAI-Compatible -> http://localhost:${server.port}`,
  );
}
