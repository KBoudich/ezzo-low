# AI Providers & BYOK Security

`ezzo-low` is **Bring Your Own Key (BYOK)** and works with **18 AI providers** plus local runtimes and an offline simulated endpoint for testing.

## Supported Providers

| Category | Providers | Notes |
|---|---|---|
| **1-Click OAuth** | **OpenRouter** | OAuth 2.0 PKCE (`S256`) directly from Assistant settings |
| **Frontier & Cloud** | **Anthropic** *(native Messages API)*, **OpenAI**, **Google Gemini**, **AWS Bedrock** *(regional OpenAI-compatible runtime)*, **Azure OpenAI** *(v1 API)* | Connect multiple providers simultaneously and switch in 1 click |
| **Open-Weight & Fast Inference** | **DeepSeek**, **Groq**, **xAI (Grok)**, **Mistral**, **Together AI**, **Fireworks**, **Cerebras**, **Perplexity**, **GitHub Models** | Searchable model picker with `Recommended`, `Vision`, and `Reasoning` badges |
| **Local & Self-Hosted (OSS CLI)** | **Ollama** (`http://localhost:11434/v1`), **LM Studio** (`http://localhost:1234/v1`), **Custom OpenAI-Compatible** | Enabled in local OSS mode; private/loopback endpoints are blocked in Cloud mode (SSRF protection) |

## How Keys Are Stored

- **Zero plaintext keys in `localStorage` or any database.**
- Provider API keys are encrypted with **AES-256-GCM** inside an **`HttpOnly`** cookie (`packages/ai/src/byok.ts`) and injected server-side by the streaming AI proxy.
- In local OSS mode, you can also provide keys via `.env.local` (see [`.env.example`](../.env.example)).

## Offline Simulated AI Endpoint (No API Key)

To test the canvas and workbench proposal workflow with zero network calls or API keys:

```bash
bun run dev:fake-ai
```

Then select **Custom OpenAI-Compatible** in **Assistant → Key & endpoint** and set the URL to `http://localhost:5197`. Every response from this endpoint is explicitly labeled `[Simulated offline AI — no LLM API key used]`.
