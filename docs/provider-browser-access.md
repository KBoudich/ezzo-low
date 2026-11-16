# Model Provider Browser Access (CORS)

Date checked: **2026-11-16**
Origin tested: `http://localhost:5199`
Script: `bun packages/ai/scripts/cors-check.ts`

## Important Caveats

1. **Preflight behaviour can change at any time.** Cloud gateways and CDN configurations (Cloudflare, Envoy, Fastly, Google Frontend) are updated by providers without notice. Furthermore, passing an unauthenticated `OPTIONS` preflight does not guarantee that an authenticated `POST` from every production origin will never be blocked by WAF or rate-limit policies down the line.
2. **`Access-Control-Allow-Origin: *` is not the same as `Access-Control-Allow-Credentials: true`.** Under the WHATWG Fetch specification, a wildcard `*` in `Access-Control-Allow-Origin` only works when the request is made with `credentials: "omit"` (or `"same-origin"` on a cross-origin call without cookies/client certs). Additionally, a wildcard `*` in `Access-Control-Allow-Headers` **does not** cover the `Authorization` header in browsers — the Fetch specification explicitly requires `Authorization` to be listed by name in `Access-Control-Allow-Headers`.

## Results

| Provider | Endpoint | Preflight status | Allows our origin | Allows Authorization header | Readable error responses | Verdict | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| OpenRouter | `https://openrouter.ai/api/v1/chat/completions` | 204 | Yes | Yes | Yes | **direct** | `ACAO: *`; explicitly lists `Authorization`, `Content-Type`, `X-Title`, etc. in `ACAH`. `POST` without key returns `401` with `ACAO: *`. |
| OpenAI | `https://api.openai.com/v1/chat/completions` | 200 | Yes | Yes | Yes | **direct** | Echoes `ACAO: http://localhost:5199` and `ACAH: authorization, content-type` on `OPTIONS` (`max-age: 86400`). `POST` without key returns `401` with `ACAO: *`. |
| Anthropic | `https://api.anthropic.com/v1/messages` | 200 | Yes | Yes | No | **direct** | `OPTIONS` returns `ACAO: *`, `ACAC: true`, and echoes all requested headers (`authorization, content-type, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access`). However, an unauthenticated `POST` without `anthropic-dangerous-direct-browser-access` returns `401` with **no** `Access-Control-Allow-Origin` header, making that error response body opaque to browser JS. |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` | 200 | Yes | Yes | Yes | **direct** | Echoes `ACAO: http://localhost:5199` and `ACAH: authorization, content-type` (`max-age: 3600`). Unauthenticated empty `POST` returns `400` with `ACAO: http://localhost:5199`. |
| Mistral | `https://api.mistral.ai/v1/chat/completions` | 200 | Yes | Yes | Yes | **direct** | `ACAO: *` and explicit `Authorization,Content-Type,...` in `ACAH` (`max-age: 3600`). Unauthenticated `POST` returns `401` with `ACAO: *`. |
| DeepSeek | `https://api.deepseek.com/chat/completions` | 200 | Yes | Yes | Yes | **direct** | Echoes `ACAO: http://localhost:5199`, `ACAH: authorization, content-type`, and `ACAC: true` on both `OPTIONS` and `401` `POST`. |
| xAI | `https://api.x.ai/v1/chat/completions` | 200 | Yes | No | Yes | **needs relay** | Returns `ACAO: *`, `ACAM: *`, and `ACAH: *` on `OPTIONS`, and `400` with `ACAO: *` on `POST`. Surprising: per the WHATWG Fetch spec, `Access-Control-Allow-Headers: *` does **not** cover the `Authorization` header (`Authorization` must be explicitly named in `ACAH`), so spec-compliant browsers reject the preflight when `Authorization` is sent. |
| Groq | `https://api.groq.com/openai/v1/chat/completions` | 204 | Yes | Yes | Yes | **direct** | Returns `ACAO: *` and echoes `ACAH: authorization, content-type`. Unauthenticated `POST` returns `401` with `ACAO: *`. |
| Together | `https://api.together.xyz/v1/chat/completions` | 200 | Yes | Yes | Yes | **direct** | Returns `ACAO: *` and echoes `ACAH: authorization, content-type`. Unauthenticated `POST` returns `401` with `ACAO: *`. |
| Fireworks | `https://api.fireworks.ai/inference/v1/chat/completions` | 200 | Yes | Yes | Yes | **direct** | Returns `ACAO: *` and explicit `ACAH: Authorization, Content-Type`. Unauthenticated empty `POST` returns `400` with `ACAO: *`. |
| Cerebras | `https://api.cerebras.ai/v1/chat/completions` | 200 | Yes | Yes | No | **direct** | `OPTIONS` succeeds (`200`) with `ACAO: *` and `ACAH: authorization, content-type` (`max-age: 600`), but the `401` response to an unauthenticated `POST` omits `Access-Control-Allow-Origin`, so the browser cannot read the `401` status/body directly. |
| Perplexity | `https://api.perplexity.ai/chat/completions` | 204 | Yes | Yes | Yes | **direct** | Returns `ACAO: *` and explicitly lists `Authorization` and `Content-Type` in `ACAH` (`max-age: 1728000`). Unauthenticated `POST` returns `401` with `ACAO: *`. |
| Ollama (local) | `http://localhost:11434/v1/chat/completions` | — | — | — | — | **unknown** | Skipped (local server not running on `http://localhost:11434` in this environment). Note: by default Ollama only allows localhost/127.0.0.1 origins unless `OLLAMA_ORIGINS` is configured. |
| LM Studio (local) | `http://localhost:1234/v1/chat/completions` | — | — | — | — | **unknown** | Skipped (local server not running on `http://localhost:1234` in this environment). Note: LM Studio has a "Enable CORS" toggle in its local server settings. |

## Raw Header Details Observed

- **OpenAI, Google Gemini, DeepSeek, Groq, Together, Cerebras, Anthropic**: Reflect `Access-Control-Request-Headers` back in `Access-Control-Allow-Headers` on `OPTIONS` (and OpenAI, Google Gemini, and DeepSeek also reflect `Origin` in `Access-Control-Allow-Origin`).
- **OpenRouter, Mistral, Fireworks, Perplexity**: Return a static allow-list in `Access-Control-Allow-Headers` that explicitly includes `Authorization` and `Content-Type`, alongside `Access-Control-Allow-Origin: *`.
- **xAI**: Returns wildcard `Access-Control-Allow-Headers: *` without naming `Authorization`. Under the Fetch specification ([CORS-preflight fetch](https://fetch.spec.whatwg.org/#cors-preflight-fetch-0)), `Authorization` is the one header never matched by `*` in `Access-Control-Allow-Headers`; therefore xAI requires the relay Worker when authenticating via `Authorization: Bearer ...`.
- **Anthropic & Cerebras (`readableErrors: false`)**: Both pass preflight for direct browser requests, but when an unauthenticated `POST` is rejected with `401`, neither includes `Access-Control-Allow-Origin` on that `401` response. In a browser, `fetch()` will reject with a generic `TypeError: Failed to fetch` (CORS error) on an unauthenticated/invalid-key response that lacks `ACAO`, so the UI must treat a network/CORS failure after a configured key as a likely authentication or connection error.
