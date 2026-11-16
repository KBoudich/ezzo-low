# Model Provider Browser Access (CORS)

Date checked: **2026-11-16**
Origin tested: `http://localhost:5199`
Script: `bun packages/ai/scripts/cors-check.ts`

## Important Caveats

1. **Preflight behaviour can change at any time.** Cloud gateways and CDN configurations (Cloudflare, Envoy, Fastly, Google Frontend) are updated by providers without notice. Furthermore, passing an unauthenticated `OPTIONS` preflight does not guarantee that an authenticated `POST` from every production origin will never be blocked by WAF or rate-limit policies down the line.
2. **`Access-Control-Allow-Origin: *` is not the same as `Access-Control-Allow-Credentials: true`.** Under the WHATWG Fetch specification, a wildcard `*` in `Access-Control-Allow-Origin` only works when the request is made with `credentials: "omit"` (or `"same-origin"` on a cross-origin call without cookies/client certs). Additionally, per the WHATWG Fetch specification ([§ 4.9 CORS-preflight fetch](https://fetch.spec.whatwg.org/#cors-preflight-fetch-0) and [§ 3.2.2 Header `Authorization` wildcard exclusion](https://fetch.spec.whatwg.org/#cors-non-wildcard-request-header-name)), a wildcard `*` in `Access-Control-Allow-Headers` **does not** cover the `Authorization` header in browsers — `Authorization` is a `CORS non-wildcard request-header name` and must be explicitly listed by name in `Access-Control-Allow-Headers`.
3. **Interpreting `unknown (needs a real key to test)` in "Errors readable".** Some API gateways reject unauthenticated `POST` requests before their CORS middleware runs or only attach `Access-Control-Allow-Origin` when an `Authorization` header is present, so an unauthenticated probe cannot establish whether authenticated 4xx/5xx error bodies are readable in the browser. To verify for a given provider, make a single browser `fetch()` call using your own real API key (for example, requesting a nonexistent model ID to trigger a `400`/`404`) and check whether JS can read the error response body.

## Results

| Provider | Endpoint | Preflight status | Allows our origin | Allows Authorization header | Can call directly | Errors readable | Verdict | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| OpenRouter | `https://openrouter.ai/api/v1/chat/completions` | 204 | Yes | Yes | yes | yes | **direct** | ACAO: *; POST -> 401 (ACAO: *) |
| OpenAI | `https://api.openai.com/v1/chat/completions` | 200 | Yes | Yes | yes | yes | **direct** | ACAO: http://localhost:5199; POST -> 401 (ACAO: *) |
| Anthropic | `https://api.anthropic.com/v1/messages` | 200 | Yes | Yes | yes | yes | **direct** | ACAO: *; ACAC: true with ACAO: *; POST -> 401 (ACAO: *) |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` | 200 | Yes | Yes | yes | yes | **direct** | ACAO: http://localhost:5199; POST -> 400 (ACAO: http://localhost:5199) |
| Mistral | `https://api.mistral.ai/v1/chat/completions` | 200 | Yes | Yes | yes | yes | **direct** | ACAO: *; POST -> 401 (ACAO: *) |
| DeepSeek | `https://api.deepseek.com/chat/completions` | 200 | Yes | Yes | yes | yes | **direct** | ACAO: http://localhost:5199; POST -> 401 (ACAO: http://localhost:5199) |
| xAI | `https://api.x.ai/v1/chat/completions` | 200 | Yes | No | no | yes | **needs relay** | ACAO: *; ACAH: * (WHATWG Fetch spec § 4.9 / § 3.2.2 requires explicit 'Authorization' in ACAH, not just '*'); POST -> 400 (ACAO: *) |
| Groq | `https://api.groq.com/openai/v1/chat/completions` | 204 | Yes | Yes | yes | yes | **direct** | ACAO: *; POST -> 401 (ACAO: *) |
| Together | `https://api.together.xyz/v1/chat/completions` | 200 | Yes | Yes | yes | yes | **direct** | ACAO: *; POST -> 401 (ACAO: *) |
| Fireworks | `https://api.fireworks.ai/inference/v1/chat/completions` | 200 | Yes | Yes | yes | yes | **direct** | ACAO: *; POST -> 400 (ACAO: *) |
| Cerebras | `https://api.cerebras.ai/v1/chat/completions` | 200 | Yes | Yes | yes | unknown (needs a real key to test) | **direct** | ACAO: *; POST -> 401 (no ACAO without key; needs a real key to test) |
| Perplexity | `https://api.perplexity.ai/chat/completions` | 204 | Yes | Yes | yes | yes | **direct** | ACAO: *; POST -> 401 (ACAO: *) |
| Ollama (local) | `http://localhost:11434/v1/chat/completions` | — | — | — | unknown | unknown | **unknown** | Skipped (local server not running) |
| LM Studio (local) | `http://localhost:1234/v1/chat/completions` | — | — | — | unknown | unknown | **unknown** | Skipped (local server not running) |

## Exact Response Headers Observed

Only `access-control-allow-origin` (ACAO), `access-control-allow-headers` (ACAH), `access-control-allow-methods` (ACAM), `access-control-allow-credentials` (ACAC), and `access-control-max-age` are recorded below. Each `POST` probe sent `Origin: http://localhost:5199` and every non-secret header from the provider's `requestHeaders` list (for Anthropic: `content-type: application/json`, `anthropic-version: 2023-06-01`, and `anthropic-dangerous-direct-browser-access: true`; for all others: `content-type: application/json`) with body `{}` and no credentials.

### OpenRouter

```http
# OPTIONS https://openrouter.ai/api/v1/chat/completions -> HTTP 204
  access-control-allow-origin: *
  access-control-allow-headers: Authorization,User-Agent,X-Api-Key,X-CSRF-Token,X-Requested-With,Accept,Accept-Version,Content-Length,Content-Encoding,Content-MD5,Content-Type,Date,X-Api-Version,HTTP-Referer,X-Windowai-Title,X-Openrouter-Title,X-Title,X-Openrouter-Categories,X-Openrouter-App-Visibility,X-Session-Id,X-Openrouter-Trace,X-Stainless-Lang,X-Stainless-Package-Version,X-Stainless-OS,X-Stainless-Arch,X-Stainless-Runtime,X-Stainless-Runtime-Version,X-Stainless-Retry-Count,X-Stainless-Timeout,X-Stainless-Helper-Method,Protection-Key,Idempotency-Key,Payment-Authorization,PAYMENT-SIGNATURE,traceparent,tracestate,b3
  access-control-allow-methods: GET,OPTIONS,PATCH,DELETE,POST,PUT

# POST https://openrouter.ai/api/v1/chat/completions -> HTTP 401
  access-control-allow-origin: *
```

### OpenAI

```http
# OPTIONS https://api.openai.com/v1/chat/completions -> HTTP 200
  access-control-allow-origin: http://localhost:5199
  access-control-allow-headers: authorization, content-type
  access-control-allow-methods: GET, OPTIONS, POST
  access-control-max-age: 86400

# POST https://api.openai.com/v1/chat/completions -> HTTP 401
  access-control-allow-origin: *
```

### Anthropic

```http
# OPTIONS https://api.anthropic.com/v1/messages -> HTTP 200
  access-control-allow-origin: *
  access-control-allow-headers: authorization, content-type, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access
  access-control-allow-methods: DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT
  access-control-allow-credentials: true
  access-control-max-age: 600

# POST https://api.anthropic.com/v1/messages -> HTTP 401
  access-control-allow-origin: *
```

### Google Gemini

```http
# OPTIONS https://generativelanguage.googleapis.com/v1beta/openai/chat/completions -> HTTP 200
  access-control-allow-origin: http://localhost:5199
  access-control-allow-headers: authorization, content-type
  access-control-allow-methods: DELETE,GET,HEAD,OPTIONS,PATCH,POST,PUT
  access-control-max-age: 3600

# POST https://generativelanguage.googleapis.com/v1beta/openai/chat/completions -> HTTP 400
  access-control-allow-origin: http://localhost:5199
```

### Mistral

```http
# OPTIONS https://api.mistral.ai/v1/chat/completions -> HTTP 200
  access-control-allow-origin: *
  access-control-allow-headers: Authorization,Content-Type,User-Agent,Cache-Control,Keep-Alive,X-Mistral-User-Agent,X-External-Organization-Id,X-External-Workspace-Id
  access-control-allow-methods: GET,HEAD,PUT,PATCH,POST,OPTIONS,DELETE
  access-control-max-age: 3600

# POST https://api.mistral.ai/v1/chat/completions -> HTTP 401
  access-control-allow-origin: *
```

### DeepSeek

```http
# OPTIONS https://api.deepseek.com/chat/completions -> HTTP 200
  access-control-allow-origin: http://localhost:5199
  access-control-allow-headers: authorization, content-type
  access-control-allow-methods: POST
  access-control-allow-credentials: true

# POST https://api.deepseek.com/chat/completions -> HTTP 401
  access-control-allow-origin: http://localhost:5199
  access-control-allow-credentials: true
```

### xAI

```http
# OPTIONS https://api.x.ai/v1/chat/completions -> HTTP 200
  access-control-allow-origin: *
  access-control-allow-headers: *
  access-control-allow-methods: *

# POST https://api.x.ai/v1/chat/completions -> HTTP 400
  access-control-allow-origin: *
```

### Groq

```http
# OPTIONS https://api.groq.com/openai/v1/chat/completions -> HTTP 204
  access-control-allow-origin: *
  access-control-allow-headers: authorization, content-type
  access-control-allow-methods: GET,HEAD,PUT,PATCH,POST,DELETE

# POST https://api.groq.com/openai/v1/chat/completions -> HTTP 401
  access-control-allow-origin: *
```

### Together

```http
# OPTIONS https://api.together.xyz/v1/chat/completions -> HTTP 200
  access-control-allow-origin: *
  access-control-allow-headers: authorization, content-type
  access-control-allow-methods: POST,OPTIONS

# POST https://api.together.xyz/v1/chat/completions -> HTTP 401
  access-control-allow-origin: *
```

### Fireworks

```http
# OPTIONS https://api.fireworks.ai/inference/v1/chat/completions -> HTTP 200
  access-control-allow-origin: *
  access-control-allow-headers: Authorization, Content-Type
  access-control-allow-methods: POST

# POST https://api.fireworks.ai/inference/v1/chat/completions -> HTTP 400
  access-control-allow-origin: *
```

### Cerebras

```http
# OPTIONS https://api.cerebras.ai/v1/chat/completions -> HTTP 200
  access-control-allow-origin: *
  access-control-allow-headers: authorization, content-type
  access-control-allow-methods: DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT
  access-control-max-age: 600

# POST https://api.cerebras.ai/v1/chat/completions -> HTTP 401
  (no Access-Control-* headers returned)
```

### Perplexity

```http
# OPTIONS https://api.perplexity.ai/chat/completions -> HTTP 204
  access-control-allow-origin: *
  access-control-allow-headers: Authorization,DNT,User-Agent,X-Requested-With,If-Modified-Since,Cache-Control,Content-Type,Range,x-comet-version,x-datadog-parent-id,x-datadog-tags,x-datadog-trace-id,x-datadog-sampling-priority,traceparent,tracestate,x-request-id,x-device-id,X-Client-User-Id,x-source,x-title,X-Pplx-Integration,Perplexity-Safety-Identifier
  access-control-allow-methods: GET, POST, OPTIONS
  access-control-max-age: 1728000

# POST https://api.perplexity.ai/chat/completions -> HTTP 401
  access-control-allow-origin: *
```

### Ollama (local)

```text
Skipped (local server not running)
```

### LM Studio (local)

```text
Skipped (local server not running)
```

## What Could Not Be Tested

1. **Local providers — Ollama (`http://localhost:11434`) and LM Studio (`http://localhost:1234`)**: Neither local server was running in this environment during the probe. To test them on your machine, start Ollama (e.g. `OLLAMA_ORIGINS=http://localhost:5199 ollama serve`) and/or LM Studio's local server (with **Enable CORS** turned on in Server Settings), then run `bun packages/ai/scripts/cors-check.ts` (or `bun packages/ai/scripts/cors-check.ts --write` to update this document).
2. **Authenticated error readability for Cerebras**: Because Cerebras returns HTTP `401` without `access-control-allow-origin` when no `Authorization` header is sent, and our rules prohibit sending real, fake, or invalid API keys, whether Cerebras includes `access-control-allow-origin` on authenticated 4xx/5xx responses could not be tested without a real key.
