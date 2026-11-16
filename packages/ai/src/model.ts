import { opsJsonSchema } from "./ops";
import { systemPrompt } from "./prompt";

export const OPENROUTER = "https://openrouter.ai/api/v1";

export type ModelResult = {
  operations: unknown;
  ms: number;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  raw?: string;
};

/**
 * One OpenRouter chat call that must answer with the canvas tool.
 * Plain fetch on the OpenAI-compatible endpoint: the same request shape works from a browser,
 * which is what BYOK needs.
 */
export async function askForOps(opts: {
  apiKey: string;
  model: string;
  user: string;
  feedback?: string;
  /** Which components the model may use. Defaults to the small palette. */
  offered?: string[];
  /** Override for tests and for other OpenAI-compatible endpoints (Ollama, LM Studio). */
  baseUrl?: string;
  fetch?: typeof fetch;
}): Promise<ModelResult> {
  const started = Date.now();
  const messages = [
    { role: "system", content: systemPrompt(opts.offered) },
    { role: "user", content: opts.user },
    ...(opts.feedback
      ? [
          {
            role: "user",
            content: `Your previous operations had errors. Send the full corrected list.\n${opts.feedback}`,
          },
        ]
      : []),
  ];
  const tool = {
    type: "function",
    function: {
      name: "apply_canvas_operations",
      description: "Apply a list of operations to the canvas.",
      parameters: opsJsonSchema,
    },
  };
  const send = (toolChoice: unknown) =>
    (opts.fetch ?? fetch)(`${opts.baseUrl ?? OPENROUTER}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        "Content-Type": "application/json",
        "X-Title": "ezzo-low",
      },
      body: JSON.stringify({
        model: opts.model,
        messages,
        temperature: 0,
        tools: [tool],
        tool_choice: toolChoice,
      }),
    });
  let res = await send({ type: "function", function: { name: "apply_canvas_operations" } });
  let text = await res.text();
  // Some models refuse a forced tool call. Fall back to letting the model choose; the prompt already tells it to call the tool.
  if (res.status === 400 && text.includes("tool_choice")) {
    res = await send("auto");
    text = await res.text();
  }
  if (!res.ok) throw new Error(`Model provider answered ${res.status}: ${text.slice(0, 300)}`);
  const body = JSON.parse(text);
  const call = body.choices?.[0]?.message?.tool_calls?.[0];
  if (!call)
    return {
      operations: undefined,
      ms: Date.now() - started,
      usage: body.usage,
      raw: JSON.stringify(body.choices?.[0]?.message).slice(0, 400),
    };
  let args: { operations?: unknown };
  try {
    args =
      typeof call.function.arguments === "string"
        ? JSON.parse(call.function.arguments)
        : call.function.arguments;
  } catch {
    return {
      operations: undefined,
      ms: Date.now() - started,
      usage: body.usage,
      raw: String(call.function.arguments).slice(0, 400),
    };
  }
  return { operations: args.operations, ms: Date.now() - started, usage: body.usage };
}
