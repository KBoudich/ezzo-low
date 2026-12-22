import {
  AI_PROXY_SENTINEL_KEY,
  type AiKeyStatus,
  BEDROCK_REGIONS,
  bedrockBaseUrl,
  getProvider,
  inferProviderFromBaseUrl,
  isProviderId,
  type KeyVerifyResult,
  OPENROUTER,
  PROVIDERS,
  type ProviderConnectionStatus,
  type ProviderId,
} from "@ezzo-low/ai";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useWorkspaceBackend } from "./workspaceBackend";

/**
 * Non-secret model & provider preferences stored in `localStorage`.
 * API keys are NEVER stored in `localStorage` — they live exclusively inside an
 * AES-256-GCM encrypted `HttpOnly` cookie managed by the server-side AI proxy.
 */
export type Settings = {
  provider: ProviderId;
  model: string;
  baseUrl: string;
  /** Remembered model per provider when switching providers in the picker. */
  modelsByProvider?: Partial<Record<ProviderId, string>>;
  /** Custom endpoint URLs per provider (Ollama, LM Studio, Custom). */
  baseUrls?: Partial<Record<ProviderId, string>>;
  /** The model that reads an image on import. Empty: the chat model. */
  readModel?: string;
  /** The model that designs the SST system from what was read. Empty: the chat model. */
  designModel?: string;
};

const STORAGE_KEY = "ezzo-low.ai";
const DEFAULTS: Settings = {
  provider: "openrouter",
  model: "anthropic/claude-sonnet-4.5",
  baseUrl: OPENROUTER,
};

function load(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    // Security migration: strip any legacy plaintext apiKey from localStorage immediately.
    if ("apiKey" in parsed) {
      const { apiKey: _removed, ...safe } = parsed;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(safe));
    }
    const baseUrl =
      typeof parsed.baseUrl === "string" && parsed.baseUrl ? parsed.baseUrl : DEFAULTS.baseUrl;
    const provider: ProviderId = isProviderId(parsed.provider)
      ? parsed.provider
      : inferProviderFromBaseUrl(baseUrl);
    const spec = getProvider(provider);
    const model =
      typeof parsed.model === "string" && parsed.model ? parsed.model : spec.defaultModel;
    const modelsByProvider =
      parsed.modelsByProvider && typeof parsed.modelsByProvider === "object"
        ? (parsed.modelsByProvider as Partial<Record<ProviderId, string>>)
        : undefined;
    const baseUrls =
      parsed.baseUrls && typeof parsed.baseUrls === "object"
        ? (parsed.baseUrls as Partial<Record<ProviderId, string>>)
        : undefined;
    return {
      provider,
      model,
      baseUrl: baseUrls?.[provider] || baseUrl || spec.defaultBaseUrl,
      ...(modelsByProvider ? { modelsByProvider } : {}),
      ...(baseUrls ? { baseUrls } : {}),
      ...(typeof parsed.readModel === "string" ? { readModel: parsed.readModel } : {}),
      ...(typeof parsed.designModel === "string" ? { designModel: parsed.designModel } : {}),
    };
  } catch {
    return DEFAULTS;
  }
}

// One copy for the whole app, so the canvas assistant and the workbench always agree.
let current = load();
const listeners = new Set<() => void>();

export function saveSettings(next: Settings) {
  const spec = getProvider(next.provider);
  const modelsByProvider: Partial<Record<ProviderId, string>> = {
    ...next.modelsByProvider,
    [next.provider]: next.model,
  };
  const safe: Settings = {
    provider: next.provider,
    model: next.model,
    baseUrl: next.baseUrl || spec.defaultBaseUrl,
    modelsByProvider,
    ...(next.baseUrls ? { baseUrls: next.baseUrls } : {}),
    ...(next.readModel !== undefined ? { readModel: next.readModel } : {}),
    ...(next.designModel !== undefined ? { designModel: next.designModel } : {}),
  };
  current = safe;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(safe));
  } catch {
    // Private windows may refuse storage; preferences then last for this page only.
  }
  for (const l of listeners) l();
}

/** Switches active provider while restoring that provider's last-used (or default) model & endpoint. */
export function selectProvider(providerId: ProviderId) {
  const spec = getProvider(providerId);
  const nextModel = current.modelsByProvider?.[providerId] || spec.defaultModel;
  const nextBaseUrl = current.baseUrls?.[providerId] || spec.defaultBaseUrl;
  saveSettings({
    ...current,
    provider: providerId,
    model: nextModel,
    baseUrl: nextBaseUrl,
  });
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => current,
  );
}

// Shared reactive store for server-side HttpOnly AI key status
let keyStatusState: AiKeyStatus = { connected: false, source: null };
let keyStatusLoadedFor: string | null = null;
const keyListeners = new Set<() => void>();

function setKeyStatus(next: AiKeyStatus) {
  keyStatusState = next;
  for (const l of keyListeners) l();
}

async function fetchKeyStatus(proxyBaseUrl: string): Promise<AiKeyStatus> {
  try {
    const res = await fetch(`${proxyBaseUrl}/key`, { credentials: "include" });
    if (!res.ok) return { connected: false, source: null };
    const data = (await res.json()) as AiKeyStatus;
    setKeyStatus(data);
    return data;
  } catch {
    return { connected: false, source: null };
  }
}

/**
 * Provides the active server-proxied AI connection (using the AES-256-GCM HttpOnly cookie)
 * across all supported LLM providers without ever exposing or persisting a raw API key in JS.
 */
export function useAiConnection() {
  const backend = useWorkspaceBackend();
  const settings = useSettings();
  const proxyBaseUrl = (backend.aiProxyBaseUrl ?? "/api/ai").replace(/\/+$/, "");

  const status = useSyncExternalStore(
    (l) => {
      keyListeners.add(l);
      return () => keyListeners.delete(l);
    },
    () => keyStatusState,
    () => keyStatusState,
  );

  useEffect(() => {
    if (keyStatusLoadedFor === proxyBaseUrl) return;
    keyStatusLoadedFor = proxyBaseUrl;
    void fetchKeyStatus(proxyBaseUrl);
  }, [proxyBaseUrl]);

  const refresh = useCallback(() => fetchKeyStatus(proxyBaseUrl), [proxyBaseUrl]);

  const saveKey = useCallback(
    async (provider: ProviderId, apiKey: string, baseUrl?: string) => {
      const res = await fetch(`${proxyBaseUrl}/key`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json", "x-ezzo-low": "1" },
        body: JSON.stringify({
          provider,
          ...(apiKey ? { apiKey } : {}),
          ...(baseUrl ? { baseUrl } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as AiKeyStatus & {
        error?: string;
        verification?: KeyVerifyResult;
      };
      if (!res.ok) throw new Error(body.error ?? `Failed to save key (${res.status})`);
      setKeyStatus(body);
      const savedBase = body.providers?.[provider]?.baseUrl;
      if (savedBase) {
        saveSettings({
          ...current,
          provider,
          baseUrl: savedBase,
          baseUrls: { ...current.baseUrls, [provider]: savedBase },
        });
      }
      return body;
    },
    [proxyBaseUrl],
  );

  const verifyKey = useCallback(
    async (provider: ProviderId): Promise<KeyVerifyResult> => {
      const res = await fetch(`${proxyBaseUrl}/key/verify`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", "x-ezzo-low": "1" },
        body: JSON.stringify({ provider }),
      });
      const body = (await res.json().catch(() => ({}))) as KeyVerifyResult & { error?: string };
      if (!res.ok) {
        return {
          ok: false,
          verified: false,
          message: body.message ?? body.error ?? `Verification failed (${res.status})`,
        };
      }
      return body;
    },
    [proxyBaseUrl],
  );

  const disconnectKey = useCallback(
    async (provider?: ProviderId) => {
      const q = provider ? `?provider=${encodeURIComponent(provider)}` : "";
      const res = await fetch(`${proxyBaseUrl}/key${q}`, {
        method: "DELETE",
        credentials: "include",
        headers: { "x-ezzo-low": "1" },
      });
      const body = (await res
        .json()
        .catch(() => ({ connected: false, source: null }))) as AiKeyStatus;
      setKeyStatus(body);
      return body;
    },
    [proxyBaseUrl],
  );

  const proxyFetch = useMemo<typeof fetch>(() => {
    const fn = (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("x-ezzo-low", "1");
      return fetch(input, { ...init, credentials: "include", headers });
    };
    return fn as typeof fetch;
  }, []);

  const openRouterConnectUrl = `${proxyBaseUrl}/oauth/openrouter/start?returnTo=${encodeURIComponent(
    typeof window !== "undefined" ? window.location.href : "/",
  )}`;

  const providers = status.providers ?? {};
  const activeProviderStatus: ProviderConnectionStatus = providers[settings.provider] ?? {
    connected: settings.provider === "openrouter" ? status.connected : false,
    source: settings.provider === "openrouter" ? status.source : null,
    hint: settings.provider === "openrouter" ? status.hint : undefined,
    baseUrl: settings.provider === "openrouter" ? status.baseUrl : undefined,
  };

  return {
    provider: settings.provider,
    connected: activeProviderStatus.connected,
    anyConnected: status.connected,
    providerStatus: activeProviderStatus,
    providers,
    allowLocalhost: status.allowLocalhost ?? false,
    status,
    proxyBaseUrl,
    apiKey: AI_PROXY_SENTINEL_KEY,
    baseUrl: `${proxyBaseUrl}/p/${settings.provider}`,
    fetch: proxyFetch,
    refresh,
    saveKey,
    verifyKey,
    disconnectKey,
    openRouterConnectUrl,
  };
}

export type ModelInfo = {
  id: string;
  /** Reads images: true or false when the endpoint says, undefined when it does not. */
  vision?: boolean;
  /** Chain-of-thought / reasoning model (o3, R1, QwQ, etc.). */
  reasoning?: boolean;
  /** Curated top pick for architecture & vibe coding. */
  recommended?: boolean;
};

/**
 * The endpoint's model list. OpenRouter says what each model accepts (`architecture.input_modalities`);
 * normalized proxy responses may also carry `vision`, `reasoning`, and `recommended` directly.
 */
export function parseModels(body: unknown): ModelInfo[] {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const out: ModelInfo[] = [];
  for (const m of data) {
    const rec = m as {
      id?: unknown;
      vision?: unknown;
      reasoning?: unknown;
      recommended?: unknown;
      architecture?: { input_modalities?: unknown };
    };
    if (typeof rec.id !== "string") continue;
    const modalities = rec.architecture?.input_modalities;
    const vision =
      typeof rec.vision === "boolean"
        ? rec.vision
        : Array.isArray(modalities)
          ? modalities.includes("image")
          : undefined;
    out.push({
      id: rec.id,
      ...(vision !== undefined ? { vision } : {}),
      ...(rec.reasoning === true ? { reasoning: true } : {}),
      ...(rec.recommended === true ? { recommended: true } : {}),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Fetches the model list for a specific provider via the server-side proxy. */
async function fetchModels(
  proxyBaseUrl: string,
  provider: ProviderId,
  baseUrl: string,
  signal: AbortSignal,
): Promise<ModelInfo[]> {
  try {
    const q = baseUrl ? `?baseUrl=${encodeURIComponent(baseUrl)}` : "";
    const response = await fetch(`${proxyBaseUrl}/p/${provider}/models${q}`, {
      signal,
      credentials: "include",
    });
    if (response.ok) return parseModels(await response.json());
  } catch {
    // Fall back to direct public catalog for OpenRouter if proxy is unavailable (e.g. unit tests)
  }
  if (provider === "openrouter" && baseUrl) {
    const fallback = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, { signal });
    if (fallback.ok) return parseModels(await fallback.json());
  }
  return getProvider(provider).staticModels.map((m) => ({
    id: m.id,
    ...(m.vision !== undefined ? { vision: m.vision } : {}),
    ...(m.reasoning ? { reasoning: true } : {}),
    ...(m.recommended ? { recommended: true } : {}),
  }));
}

function useModelInfos(
  proxyBaseUrl: string,
  provider: ProviderId,
  baseUrl: string,
  connected: boolean,
): ModelInfo[] {
  const [models, setModels] = useState<ModelInfo[]>(() =>
    getProvider(provider).staticModels.map((m) => ({
      id: m.id,
      ...(m.vision !== undefined ? { vision: m.vision } : {}),
      ...(m.reasoning ? { reasoning: true } : {}),
      ...(m.recommended ? { recommended: true } : {}),
    })),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-fetch catalog when key connection changes
  useEffect(() => {
    const spec = getProvider(provider);
    setModels(
      spec.staticModels.map((m) => ({
        id: m.id,
        ...(m.vision !== undefined ? { vision: m.vision } : {}),
        ...(m.reasoning ? { reasoning: true } : {}),
        ...(m.recommended ? { recommended: true } : {}),
      })),
    );
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchModels(proxyBaseUrl, provider, baseUrl, controller.signal)
        .then((next) => {
          if (next.length > 0) setModels(next);
        })
        .catch(() => {});
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [proxyBaseUrl, provider, baseUrl, connected]);
  return models;
}

/** What the endpoint says about each model, for a picker that has to know which ones read images. */
export function useModelCatalog(): { models: ModelInfo[]; loaded: boolean } {
  const settings = useSettings();
  const ai = useAiConnection();
  const models = useModelInfos(ai.proxyBaseUrl, settings.provider, settings.baseUrl, ai.connected);
  return { models, loaded: models.length > 0 };
}

/**
 * A model choice for the import panel. With `vision` set, each option says whether the model reads images, as far as
 * the endpoint says; a model it says cannot read images is marked and listed last.
 */
export function ImportModelSelect({
  label,
  value,
  onChange,
  vision = false,
  models,
}: {
  label: string;
  value: string;
  onChange: (id: string) => void;
  vision?: boolean;
  models: ModelInfo[];
}) {
  const settings = useSettings();
  const fallback = getProvider(settings.provider).staticModels.map((m) => ({
    id: m.id,
    ...(m.vision !== undefined ? { vision: m.vision } : {}),
  }));
  const known = models.length > 0 ? models : fallback;
  const ids = known.some((m) => m.id === value) ? known : [{ id: value } as ModelInfo, ...known];
  const mark = (m: ModelInfo) =>
    !vision
      ? m.id
      : m.vision === true
        ? `${m.id} · sees images`
        : m.vision === false
          ? `${m.id} · text only`
          : m.id;
  const ordered = vision
    ? [...ids].sort((a, b) => Number(b.vision === true) - Number(a.vision === true))
    : ids;
  return (
    <label className="import-model">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {ordered.map((m) => (
          <option key={m.id} value={m.id}>
            {mark(m)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Whether a model reads images, per the endpoint's list: true, false, or undefined when it does not say. */
export const readsImages = (models: ModelInfo[], id: string): boolean | undefined =>
  models.find((m) => m.id === id)?.vision;

/** `anthropic/claude-sonnet-4.5` -> group `anthropic`; ids without a slash go under active provider. */
const groupOf = (id: string, fallback: string) =>
  id.includes("/") ? id.slice(0, id.indexOf("/")) : fallback;

/**
 * Bolt.diy-style searchable Provider + Model picker.
 * Shows the active provider & model in a compact pill; clicking opens a popover
 * with a provider switcher strip and live-filtered model catalog.
 */
export function ModelPicker() {
  const settings = useSettings();
  const ai = useAiConnection();
  const spec = getProvider(settings.provider);
  const fetched = useModelInfos(ai.proxyBaseUrl, settings.provider, settings.baseUrl, ai.connected);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const visibleProviders = useMemo(
    () => PROVIDERS.filter((p) => !p.localOnly || ai.allowLocalhost),
    [ai.allowLocalhost],
  );

  const staticInfos = useMemo<ModelInfo[]>(
    () =>
      spec.staticModels.map((m) => ({
        id: m.id,
        ...(m.vision !== undefined ? { vision: m.vision } : {}),
        ...(m.reasoning ? { reasoning: true } : {}),
        ...(m.recommended ? { recommended: true } : {}),
      })),
    [spec],
  );
  const all = fetched.length > 0 ? fetched : staticInfos;
  const items = useMemo(
    () => (all.some((m) => m.id === settings.model) ? all : [{ id: settings.model }, ...all]),
    [all, settings.model],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((m) => m.id.toLowerCase().includes(q));
  }, [items, query]);
  const recommended = useMemo(
    () => (query.trim() ? [] : filtered.filter((m) => m.recommended)),
    [filtered, query],
  );
  const groups = useMemo(() => {
    const map = new Map<string, ModelInfo[]>();
    for (const m of filtered) {
      const p = settings.provider === "openrouter" ? groupOf(m.id, "other") : spec.label;
      map.set(p, [...(map.get(p) ?? []), m]);
    }
    return map;
  }, [filtered, settings.provider, spec.label]);

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const shortName = settings.model.includes("/")
    ? settings.model.slice(settings.model.indexOf("/") + 1)
    : settings.model;

  const renderOption = (m: ModelInfo, keyPrefix = "") => (
    <button
      key={`${keyPrefix}${m.id}`}
      type="button"
      className={`model-picker-opt${m.id === settings.model ? " on" : ""}`}
      onClick={() => {
        saveSettings({ ...settings, model: m.id });
        setOpen(false);
        setQuery("");
      }}
    >
      <span className="model-opt-name">
        {settings.provider === "openrouter" && m.id.includes("/")
          ? m.id.slice(m.id.indexOf("/") + 1)
          : m.id}
      </span>
      {(m.vision || m.reasoning) && (
        <span className="model-opt-badges">
          {m.vision && <span className="model-badge vision">Vision</span>}
          {m.reasoning && <span className="model-badge reasoning">Reasoning</span>}
        </span>
      )}
    </button>
  );

  return (
    <div className="model-picker-wrap" ref={rootRef}>
      <button
        type="button"
        className="model-picker-btn"
        aria-label="Choose provider and model"
        aria-expanded={open}
        title={`${spec.label}: ${settings.model}${ai.connected ? "" : " (not connected)"}`}
        onClick={() => {
          setOpen((v) => !v);
          setQuery("");
        }}
      >
        <span className="model-picker-lead">
          <span
            className={`provider-dot${ai.connected ? " on" : ""}`}
            aria-hidden="true"
            title={ai.connected ? `${spec.label} connected` : `${spec.label} key needed`}
          />
          <span className="model-picker-prov">{spec.label}</span>
          <span className="model-picker-sep" aria-hidden="true">
            /
          </span>
          <span className="model-picker-label">{shortName}</span>
        </span>
        <span className="model-picker-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div className="model-picker-pop">
          <div className="model-picker-providers" role="tablist" aria-label="AI providers">
            {visibleProviders.map((p) => {
              const pConnected = Boolean(ai.providers[p.id]?.connected);
              const active = p.id === settings.provider;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={pConnected ? `${p.label} (connected)` : `${p.label} (add key in Settings)`}
                  className={`provider-chip${active ? " on" : ""}`}
                  onClick={() => {
                    selectProvider(p.id);
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                >
                  <span className={`provider-dot${pConnected ? " on" : ""}`} aria-hidden="true" />
                  <span>{p.label}</span>
                </button>
              );
            })}
          </div>
          {!ai.connected && (
            <div className="model-picker-warn">
              No {spec.label} key connected — add it in <b>Key &amp; endpoint</b>.
            </div>
          )}
          <input
            ref={searchRef}
            type="search"
            className="model-picker-search"
            placeholder={`Search ${items.length} ${spec.label} models…`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="model-picker-list">
            {recommended.length > 0 && (
              <div className="model-picker-group">
                <div className="model-picker-provider">Recommended</div>
                {recommended.map((m) => renderOption(m, "rec:"))}
              </div>
            )}
            {groups.size === 0 ? (
              <div className="model-picker-empty">No models match &ldquo;{query}&rdquo;</div>
            ) : (
              [...groups].map(([providerGroup, list]) => (
                <div key={providerGroup} className="model-picker-group">
                  <div className="model-picker-provider">{providerGroup}</div>
                  {list.map((m) => renderOption(m))}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Secure multi-provider BYOK connection settings (AES-256-GCM HttpOnly cookie vault). */
export function SettingsForm() {
  const settings = useSettings();
  const ai = useAiConnection();
  const spec = getProvider(settings.provider);
  const pStatus = ai.providerStatus;
  const [draftKey, setDraftKey] = useState("");
  const [draftUrl, setDraftUrl] = useState(
    pStatus.baseUrl || settings.baseUrls?.[settings.provider] || spec.defaultBaseUrl,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  useEffect(() => {
    setDraftKey("");
    setDraftUrl(pStatus.baseUrl || settings.baseUrls?.[settings.provider] || spec.defaultBaseUrl);
    setError(null);
    setOkMsg(null);
  }, [settings.provider, pStatus.baseUrl, settings.baseUrls, spec.defaultBaseUrl]);

  const visibleProviders = useMemo(
    () => PROVIDERS.filter((p) => !p.localOnly || ai.allowLocalhost),
    [ai.allowLocalhost],
  );

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (spec.requiresKey && !draftKey.trim()) return;
    if (spec.requiresBaseUrl && !draftUrl.trim()) return;
    setBusy(true);
    setError(null);
    setOkMsg(null);
    try {
      const saved = await ai.saveKey(
        settings.provider,
        draftKey.trim(),
        spec.editableBaseUrl ? draftUrl.trim() : spec.defaultBaseUrl,
      );
      setDraftKey("");
      setOkMsg(saved.verification?.message ?? `${spec.label} saved securely in HttpOnly cookie.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async () => {
    setBusy(true);
    setError(null);
    setOkMsg(null);
    try {
      const res = await ai.verifyKey(settings.provider);
      if (res.ok && res.verified) {
        setOkMsg(res.message ?? `${spec.label} key verified.`);
      } else if (!res.ok) {
        setError(res.message ?? `${spec.label} key verification failed.`);
      } else {
        setOkMsg(res.message ?? `${spec.label} endpoint reached.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    setError(null);
    setOkMsg(null);
    try {
      await ai.disconnectKey(settings.provider);
      setOkMsg(`${spec.label} disconnected.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const isLocalBlocked = Boolean(spec.localOnly && !ai.allowLocalhost);

  return (
    <div className="chat-settings">
      <div className="provider-grid" role="tablist" aria-label="Select AI provider">
        {visibleProviders.map((p) => {
          const pConnected = Boolean(ai.providers[p.id]?.connected);
          const active = p.id === settings.provider;
          return (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`provider-chip${active ? " on" : ""}`}
              onClick={() => selectProvider(p.id)}
              title={pConnected ? `${p.label} connected` : p.label}
            >
              <span className={`provider-dot${pConnected ? " on" : ""}`} aria-hidden="true" />
              <span>{p.label}</span>
            </button>
          );
        })}
      </div>

      {isLocalBlocked ? (
        <div
          className="sub"
          style={{ padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 6 }}
        >
          <b>{spec.label}</b> runs on <code>localhost</code> and is only available in local OSS CLI
          mode (<code>npx ezzo-low</code>). Pick a cloud provider above when using Ezzo Cloud.
        </div>
      ) : (
        <>
          {pStatus.connected ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "8px 10px",
                borderRadius: 6,
                border: "1px solid var(--line)",
                background: "var(--bg)",
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>
                  {pStatus.source === "oauth"
                    ? `${spec.label} connected via OAuth`
                    : pStatus.source === "env"
                      ? `${spec.label} connected via env var`
                      : pStatus.source === "local"
                        ? `${spec.label} ready (local runtime)`
                        : `${spec.label} API key connected`}
                </div>
                <div className="sub" style={{ fontSize: 11 }}>
                  {pStatus.hint
                    ? `${pStatus.hint} · HttpOnly encrypted cookie`
                    : pStatus.baseUrl || spec.defaultBaseUrl}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button type="button" disabled={busy} onClick={() => void handleVerify()}>
                  {busy ? "Checking…" : "Verify"}
                </button>
                {pStatus.source !== "env" && pStatus.source !== "local" && (
                  <button type="button" disabled={busy} onClick={() => void handleDisconnect()}>
                    Disconnect
                  </button>
                )}
              </div>
            </div>
          ) : spec.id === "openrouter" ? (
            <a
              href={ai.openRouterConnectUrl}
              className="primary"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "7px 12px",
                borderRadius: 6,
                textDecoration: "none",
                fontWeight: 600,
                fontSize: 12.5,
              }}
            >
              Connect OpenRouter (1-click OAuth)
            </a>
          ) : null}

          {spec.id === "openrouter" ? (
            <details open={false}>
              <summary className="sub" style={{ cursor: "pointer", fontSize: 12 }}>
                Or enter an OpenRouter API key manually
              </summary>
              <form
                onSubmit={(e) => void handleSaveManual(e)}
                style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}
              >
                <label className="field stacked">
                  <span>
                    OpenRouter API key{" "}
                    {spec.apiKeyUrl && (
                      <a href={spec.apiKeyUrl} target="_blank" rel="noreferrer">
                        Get key ↗
                      </a>
                    )}
                  </span>
                  <input
                    type="password"
                    name="ai-api-key"
                    autoComplete="new-password"
                    data-1p-ignore="true"
                    data-lpignore="true"
                    placeholder="sk-or-v1-…"
                    value={draftKey}
                    onChange={(e) => setDraftKey(e.target.value)}
                    disabled={busy}
                  />
                </label>
                <button type="submit" disabled={busy || !draftKey.trim()}>
                  {busy ? "Encrypting…" : "Save key securely"}
                </button>
              </form>
            </details>
          ) : (
            <form
              onSubmit={(e) => void handleSaveManual(e)}
              style={{ display: "flex", flexDirection: "column", gap: 8 }}
            >
              {spec.id === "bedrock" && (
                <label className="field stacked">
                  <span>AWS Region</span>
                  <select
                    value={
                      /bedrock-runtime\.([a-z0-9-]+)\.amazonaws\.com/.exec(draftUrl)?.[1] ??
                      "us-east-1"
                    }
                    onChange={(e) => setDraftUrl(bedrockBaseUrl(e.target.value))}
                    disabled={busy}
                  >
                    {BEDROCK_REGIONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {spec.editableBaseUrl && spec.id !== "bedrock" && (
                <label className="field stacked">
                  <span>{spec.id === "azure" ? "Azure OpenAI endpoint" : "Endpoint URL"}</span>
                  <input
                    type="text"
                    placeholder={
                      spec.baseUrlPlaceholder || spec.defaultBaseUrl || "https://api.example.com/v1"
                    }
                    value={draftUrl}
                    onChange={(e) => setDraftUrl(e.target.value)}
                    disabled={busy}
                  />
                </label>
              )}
              {(spec.requiresKey || spec.id === "custom") && (
                <label className="field stacked">
                  <span style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span>
                      {spec.label} API key{!spec.requiresKey ? " (optional)" : ""}
                    </span>
                    {spec.apiKeyUrl && (
                      <a href={spec.apiKeyUrl} target="_blank" rel="noreferrer">
                        Get key ↗
                      </a>
                    )}
                  </span>
                  <input
                    type="password"
                    name={`ai-api-key-${spec.id}`}
                    autoComplete="new-password"
                    data-1p-ignore="true"
                    data-lpignore="true"
                    placeholder={
                      pStatus.connected
                        ? "Paste a new key to replace…"
                        : "Paste key (stored only in HttpOnly cookie)"
                    }
                    value={draftKey}
                    onChange={(e) => setDraftKey(e.target.value)}
                    disabled={busy}
                  />
                </label>
              )}
              <button
                type="submit"
                disabled={
                  busy ||
                  (spec.requiresKey && !draftKey.trim()) ||
                  (spec.requiresBaseUrl && !draftUrl.trim())
                }
              >
                {busy
                  ? "Verifying…"
                  : spec.requiresKey
                    ? `Verify & save ${spec.label} key`
                    : "Save endpoint"}
              </button>
            </form>
          )}
        </>
      )}

      <label className="field stacked">
        <span>
          {spec.id === "azure"
            ? "Azure deployment name"
            : spec.id === "bedrock"
              ? "Bedrock inference profile / model id"
              : "Model id, if it is not in the list"}
        </span>
        <input
          type="text"
          value={settings.model}
          onChange={(e) => saveSettings({ ...settings, model: e.target.value })}
        />
      </label>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {okMsg && (
        <div className="sub" role="status">
          {okMsg}
        </div>
      )}

      <div className="sub">
        All provider keys are encrypted together with AES-256-GCM inside an <b>HttpOnly</b> cookie
        (invisible to JavaScript) and never stored in <code>localStorage</code> or our database.
        {!ai.allowLocalhost && (
          <>
            {" "}
            Local runtimes (Ollama, LM Studio) are available via <code>npx ezzo-low</code>.
          </>
        )}
      </div>
    </div>
  );
}
