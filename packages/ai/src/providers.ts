import { OPENROUTER } from "./model";

export type ProviderId =
  | "openrouter"
  | "anthropic"
  | "openai"
  | "google"
  | "deepseek"
  | "groq"
  | "xai"
  | "mistral"
  | "ollama"
  | "lmstudio"
  | "custom";

export type ProviderProtocol = "openai-compatible" | "anthropic";

export interface StaticModel {
  id: string;
  label?: string;
  vision?: boolean;
  reasoning?: boolean;
  recommended?: boolean;
}

export interface ProviderSpec {
  id: ProviderId;
  label: string;
  protocol: ProviderProtocol;
  defaultBaseUrl: string;
  defaultModel: string;
  /** Console URL where the user can create an API key. */
  apiKeyUrl?: string;
  /** False for keyless local runtimes (Ollama, LM Studio). */
  requiresKey: boolean;
  /** True for local runtimes that only work in local OSS CLI, not Cloud Workers. */
  localOnly?: boolean;
  /** Whether the user can customize the endpoint URL in Settings. */
  editableBaseUrl?: boolean;
  /** Optional local environment variable fallback in OSS mode. */
  envVar?: string;
  /** Curated static models shown immediately before or when live /models fails. */
  staticModels: StaticModel[];
}

export const PROVIDERS: readonly ProviderSpec[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    protocol: "openai-compatible",
    defaultBaseUrl: OPENROUTER,
    defaultModel: "anthropic/claude-sonnet-4.5",
    apiKeyUrl: "https://openrouter.ai/keys",
    requiresKey: true,
    envVar: "OPENROUTER_API_KEY",
    staticModels: [
      { id: "anthropic/claude-sonnet-4.5", vision: true, recommended: true },
      { id: "anthropic/claude-haiku-4.5", vision: true, recommended: true },
      { id: "anthropic/claude-opus-4.5", vision: true },
      { id: "openai/gpt-4.1", vision: true, recommended: true },
      { id: "openai/gpt-4o", vision: true },
      { id: "google/gemini-2.5-pro", vision: true, recommended: true },
      { id: "google/gemini-2.5-flash", vision: true },
      { id: "deepseek/deepseek-chat-v3-0324", vision: false },
      { id: "x-ai/grok-3", vision: false },
    ],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    protocol: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-5-20250929",
    apiKeyUrl: "https://console.anthropic.com/settings/keys",
    requiresKey: true,
    envVar: "ANTHROPIC_API_KEY",
    staticModels: [
      {
        id: "claude-sonnet-4-5-20250929",
        label: "Claude Sonnet 4.5",
        vision: true,
        recommended: true,
      },
      { id: "claude-opus-4-5-20251101", label: "Claude Opus 4.5", vision: true },
      {
        id: "claude-haiku-4-5-20251001",
        label: "Claude Haiku 4.5",
        vision: true,
        recommended: true,
      },
      {
        id: "claude-3-7-sonnet-20250219",
        label: "Claude 3.7 Sonnet",
        vision: true,
        reasoning: true,
      },
      { id: "claude-3-5-sonnet-20241022", label: "Claude 3.5 Sonnet", vision: true },
    ],
  },
  {
    id: "openai",
    label: "OpenAI",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
    apiKeyUrl: "https://platform.openai.com/api-keys",
    requiresKey: true,
    envVar: "OPENAI_API_KEY",
    staticModels: [
      { id: "gpt-4.1", vision: true, recommended: true },
      { id: "gpt-4.1-mini", vision: true, recommended: true },
      { id: "gpt-4o", vision: true },
      { id: "gpt-4o-mini", vision: true },
      { id: "o3", vision: true, reasoning: true },
      { id: "o4-mini", vision: true, reasoning: true },
    ],
  },
  {
    id: "google",
    label: "Google Gemini",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-pro",
    apiKeyUrl: "https://aistudio.google.com/apikey",
    requiresKey: true,
    envVar: "GOOGLE_GENERATIVE_AI_API_KEY",
    staticModels: [
      { id: "gemini-2.5-pro", vision: true, recommended: true },
      { id: "gemini-2.5-flash", vision: true, recommended: true },
      { id: "gemini-2.0-flash", vision: true },
    ],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    apiKeyUrl: "https://platform.deepseek.com/api_keys",
    requiresKey: true,
    envVar: "DEEPSEEK_API_KEY",
    staticModels: [
      { id: "deepseek-chat", label: "DeepSeek V3", vision: false, recommended: true },
      { id: "deepseek-reasoner", label: "DeepSeek R1", vision: false, reasoning: true },
    ],
  },
  {
    id: "groq",
    label: "Groq",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    apiKeyUrl: "https://console.groq.com/keys",
    requiresKey: true,
    envVar: "GROQ_API_KEY",
    staticModels: [
      { id: "llama-3.3-70b-versatile", vision: false, recommended: true },
      { id: "meta-llama/llama-4-scout-17b-16e-instruct", vision: true, recommended: true },
      { id: "qwen-qwq-32b", vision: false, reasoning: true },
      { id: "deepseek-r1-distill-llama-70b", vision: false, reasoning: true },
    ],
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-3",
    apiKeyUrl: "https://console.x.ai/",
    requiresKey: true,
    envVar: "XAI_API_KEY",
    staticModels: [
      { id: "grok-3", vision: false, recommended: true },
      { id: "grok-3-mini", vision: false, reasoning: true },
      { id: "grok-2-vision-1212", vision: true },
    ],
  },
  {
    id: "mistral",
    label: "Mistral",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    defaultModel: "mistral-large-latest",
    apiKeyUrl: "https://console.mistral.ai/api-keys/",
    requiresKey: true,
    envVar: "MISTRAL_API_KEY",
    staticModels: [
      { id: "mistral-large-latest", vision: false, recommended: true },
      { id: "codestral-latest", vision: false, recommended: true },
      { id: "mistral-medium-latest", vision: false },
      { id: "pixtral-large-latest", vision: true },
    ],
  },
  {
    id: "ollama",
    label: "Ollama",
    protocol: "openai-compatible",
    defaultBaseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5-coder:14b",
    requiresKey: false,
    localOnly: true,
    editableBaseUrl: true,
    staticModels: [
      { id: "qwen2.5-coder:14b", vision: false, recommended: true },
      { id: "qwen2.5-coder:7b", vision: false },
      { id: "llama3.3:70b", vision: false },
      { id: "deepseek-r1:14b", vision: false, reasoning: true },
    ],
  },
  {
    id: "lmstudio",
    label: "LM Studio",
    protocol: "openai-compatible",
    defaultBaseUrl: "http://localhost:1234/v1",
    defaultModel: "qwen2.5-coder-14b-instruct",
    requiresKey: false,
    localOnly: true,
    editableBaseUrl: true,
    staticModels: [
      { id: "qwen2.5-coder-14b-instruct", vision: false, recommended: true },
      { id: "llama-3.3-70b-instruct", vision: false },
    ],
  },
  {
    id: "custom",
    label: "Custom OpenAI-Compatible",
    protocol: "openai-compatible",
    defaultBaseUrl: "",
    defaultModel: "gpt-4o",
    requiresKey: false,
    editableBaseUrl: true,
    staticModels: [],
  },
] as const;

export const PROVIDER_MAP: Record<ProviderId, ProviderSpec> = Object.fromEntries(
  PROVIDERS.map((p) => [p.id, p]),
) as Record<ProviderId, ProviderSpec>;

export const PROVIDER_IDS: readonly ProviderId[] = PROVIDERS.map((p) => p.id);

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && value in PROVIDER_MAP;
}

export function getProvider(id: string | undefined): ProviderSpec {
  return isProviderId(id) ? PROVIDER_MAP[id] : PROVIDER_MAP.openrouter;
}

/** Maps a legacy baseUrl (from v1 cookies or localStorage) to the closest ProviderId. */
export function inferProviderFromBaseUrl(baseUrl: string | undefined): ProviderId {
  const clean = (baseUrl ?? "").trim().replace(/\/+$/, "").toLowerCase();
  if (!clean || clean.includes("openrouter.ai")) return "openrouter";
  if (clean.includes("api.anthropic.com")) return "anthropic";
  if (clean.includes("api.openai.com")) return "openai";
  if (clean.includes("generativelanguage.googleapis.com")) return "google";
  if (clean.includes("api.deepseek.com")) return "deepseek";
  if (clean.includes("api.groq.com")) return "groq";
  if (clean.includes("api.x.ai")) return "xai";
  if (clean.includes("api.mistral.ai")) return "mistral";
  if (clean.includes(":11434")) return "ollama";
  if (clean.includes(":1234")) return "lmstudio";
  return "custom";
}

export interface NormalizedModel {
  id: string;
  vision?: boolean;
  reasoning?: boolean;
  recommended?: boolean;
}

const REASONING_RE = /(^|\/)(o1|o3|o4|r1|qwq|deepseek-r1|deepseek-reasoner)|thinking|reasoner/i;

/** Normalizes live `/models` responses across OpenRouter, OpenAI, Anthropic, Gemini, and Ollama. */
export function normalizeModelsResponse(providerId: ProviderId, body: unknown): NormalizedModel[] {
  const spec = getProvider(providerId);
  const staticById = new Map(spec.staticModels.map((m) => [m.id, m]));
  const rawList = Array.isArray((body as { data?: unknown })?.data)
    ? (body as { data: unknown[] }).data
    : Array.isArray((body as { models?: unknown })?.models)
      ? (body as { models: unknown[] }).models
      : [];

  const seen = new Set<string>();
  const out: NormalizedModel[] = [];

  for (const item of rawList) {
    const rec = item as {
      id?: unknown;
      name?: unknown;
      architecture?: { input_modalities?: unknown };
    };
    let id = typeof rec.id === "string" ? rec.id : typeof rec.name === "string" ? rec.name : "";
    if (!id) continue;
    // Google Gemini OpenAI-compat /models sometimes prefixes ids with "models/".
    if (providerId === "google" && id.startsWith("models/")) {
      id = id.slice("models/".length);
    }
    // Filter out non-chat models (embeddings, tts, whisper, dall-e, moderation) on OpenAI.
    if (
      providerId === "openai" &&
      /(embedding|whisper|tts-|dall-e|moderation|babbage|davinci|audio|realtime|transcribe|image)/i.test(
        id,
      )
    ) {
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);

    const staticMeta = staticById.get(id);
    const modalities = rec.architecture?.input_modalities;
    let vision: boolean | undefined;
    if (Array.isArray(modalities)) {
      vision = modalities.includes("image");
    } else if (providerId === "anthropic") {
      vision = !id.startsWith("claude-2") && !id.startsWith("claude-instant");
    } else if (providerId === "google") {
      vision = id.includes("gemini");
    } else if (staticMeta?.vision !== undefined) {
      vision = staticMeta.vision;
    }
    const reasoning = staticMeta?.reasoning ?? (REASONING_RE.test(id) ? true : undefined);
    const recommended = staticMeta?.recommended;
    out.push({
      id,
      ...(vision !== undefined ? { vision } : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(recommended ? { recommended } : {}),
    });
  }

  return out.sort((a, b) => a.id.localeCompare(b.id));
}
