import { OPENROUTER } from "./model";

export type ProviderId =
  | "openrouter"
  | "anthropic"
  | "openai"
  | "google"
  | "bedrock"
  | "azure"
  | "deepseek"
  | "groq"
  | "xai"
  | "mistral"
  | "together"
  | "fireworks"
  | "cerebras"
  | "perplexity"
  | "github"
  | "ollama"
  | "lmstudio"
  | "custom";

export type ProviderProtocol = "openai-compatible" | "anthropic" | "azure";

export const BEDROCK_REGIONS = [
  "us-east-1",
  "us-west-2",
  "eu-west-1",
  "eu-central-1",
  "eu-north-1",
  "ap-northeast-1",
  "ap-southeast-1",
  "ap-south-1",
] as const;

export function bedrockBaseUrl(region = "us-east-1"): string {
  const safe = /^[a-z]{2}-[a-z]+-\d$/.test(region.trim()) ? region.trim() : "us-east-1";
  return `https://bedrock-runtime.${safe}.amazonaws.com/openai/v1`;
}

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
  /** True when the provider requires an explicit endpoint URL (e.g. Azure OpenAI, Custom). */
  requiresBaseUrl?: boolean;
  /** Optional placeholder shown in the endpoint URL input. */
  baseUrlPlaceholder?: string;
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
    id: "bedrock",
    label: "AWS Bedrock",
    protocol: "openai-compatible",
    defaultBaseUrl: bedrockBaseUrl("us-east-1"),
    defaultModel: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
    apiKeyUrl: "https://console.aws.amazon.com/bedrock/home#/api-keys",
    requiresKey: true,
    editableBaseUrl: true,
    baseUrlPlaceholder: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1",
    envVar: "AWS_BEARER_TOKEN_BEDROCK",
    staticModels: [
      {
        id: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
        label: "Claude Sonnet 4.5 (Bedrock)",
        vision: true,
        recommended: true,
      },
      {
        id: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
        label: "Claude Haiku 4.5 (Bedrock)",
        vision: true,
        recommended: true,
      },
      {
        id: "us.amazon.nova-pro-v1:0",
        label: "Amazon Nova Pro",
        vision: true,
      },
      {
        id: "us.meta.llama3-3-70b-instruct-v1:0",
        label: "Llama 3.3 70B",
        vision: false,
      },
      {
        id: "us.deepseek.r1-v1:0",
        label: "DeepSeek R1",
        vision: false,
        reasoning: true,
      },
    ],
  },
  {
    id: "azure",
    label: "Azure OpenAI",
    protocol: "azure",
    defaultBaseUrl: "",
    defaultModel: "gpt-4.1",
    apiKeyUrl: "https://ai.azure.com/",
    requiresKey: true,
    editableBaseUrl: true,
    requiresBaseUrl: true,
    baseUrlPlaceholder: "https://your-resource.openai.azure.com/openai/v1",
    envVar: "AZURE_OPENAI_API_KEY",
    staticModels: [
      { id: "gpt-4.1", vision: true, recommended: true },
      { id: "gpt-4o", vision: true, recommended: true },
      { id: "gpt-4o-mini", vision: true },
      { id: "o3", vision: true, reasoning: true },
      { id: "o4-mini", vision: true, reasoning: true },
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
    id: "together",
    label: "Together AI",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://api.together.xyz/v1",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    apiKeyUrl: "https://api.together.xyz/settings/api-keys",
    requiresKey: true,
    envVar: "TOGETHER_API_KEY",
    staticModels: [
      { id: "meta-llama/Llama-3.3-70B-Instruct-Turbo", vision: false, recommended: true },
      { id: "Qwen/Qwen2.5-Coder-32B-Instruct", vision: false, recommended: true },
      { id: "deepseek-ai/DeepSeek-V3", vision: false },
      { id: "deepseek-ai/DeepSeek-R1", vision: false, reasoning: true },
    ],
  },
  {
    id: "fireworks",
    label: "Fireworks",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://api.fireworks.ai/inference/v1",
    defaultModel: "accounts/fireworks/models/deepseek-v3",
    apiKeyUrl: "https://fireworks.ai/account/api-keys",
    requiresKey: true,
    envVar: "FIREWORKS_API_KEY",
    staticModels: [
      { id: "accounts/fireworks/models/deepseek-v3", vision: false, recommended: true },
      {
        id: "accounts/fireworks/models/qwen2p5-coder-32b-instruct",
        vision: false,
        recommended: true,
      },
      { id: "accounts/fireworks/models/llama-v3p3-70b-instruct", vision: false },
      { id: "accounts/fireworks/models/deepseek-r1", vision: false, reasoning: true },
    ],
  },
  {
    id: "cerebras",
    label: "Cerebras",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://api.cerebras.ai/v1",
    defaultModel: "llama-3.3-70b",
    apiKeyUrl: "https://cloud.cerebras.ai/",
    requiresKey: true,
    envVar: "CEREBRAS_API_KEY",
    staticModels: [
      { id: "llama-3.3-70b", vision: false, recommended: true },
      { id: "qwen-3-32b", vision: false, recommended: true },
      { id: "llama3.1-8b", vision: false },
    ],
  },
  {
    id: "perplexity",
    label: "Perplexity",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://api.perplexity.ai",
    defaultModel: "sonar-pro",
    apiKeyUrl: "https://www.perplexity.ai/settings/api",
    requiresKey: true,
    envVar: "PERPLEXITY_API_KEY",
    staticModels: [
      { id: "sonar-pro", vision: false, recommended: true },
      { id: "sonar", vision: false },
      { id: "sonar-reasoning-pro", vision: false, reasoning: true },
    ],
  },
  {
    id: "github",
    label: "GitHub Models",
    protocol: "openai-compatible",
    defaultBaseUrl: "https://models.inference.ai.azure.com",
    defaultModel: "gpt-4.1",
    apiKeyUrl: "https://github.com/settings/tokens",
    requiresKey: true,
    envVar: "GITHUB_MODELS_TOKEN",
    staticModels: [
      { id: "gpt-4.1", vision: true, recommended: true },
      { id: "gpt-4o", vision: true, recommended: true },
      { id: "Llama-3.3-70B-Instruct", vision: false },
      { id: "DeepSeek-R1", vision: false, reasoning: true },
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
    requiresBaseUrl: true,
    baseUrlPlaceholder: "https://api.example.com/v1",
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
  if (clean.includes("bedrock-runtime.") && clean.includes(".amazonaws.com")) return "bedrock";
  if (clean.includes(".openai.azure.com") || clean.includes(".services.ai.azure.com"))
    return "azure";
  if (clean.includes("api.deepseek.com")) return "deepseek";
  if (clean.includes("api.groq.com")) return "groq";
  if (clean.includes("api.x.ai")) return "xai";
  if (clean.includes("api.mistral.ai")) return "mistral";
  if (clean.includes("api.together.xyz")) return "together";
  if (clean.includes("api.fireworks.ai")) return "fireworks";
  if (clean.includes("api.cerebras.ai")) return "cerebras";
  if (clean.includes("api.perplexity.ai")) return "perplexity";
  if (clean.includes("models.inference.ai.azure.com")) return "github";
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
