import { AI_PROXY_SENTINEL_KEY, type AiKeyStatus, OPENROUTER } from "@ezzo-low/ai";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useWorkspaceBackend } from "./workspaceBackend";

/**
 * Non-secret model preferences stored in `localStorage`.
 * API keys are NEVER stored in `localStorage` — they live exclusively inside an
 * AES-256-GCM encrypted `HttpOnly` cookie managed by the server-side AI proxy.
 */
export type Settings = {
  model: string;
  baseUrl: string;
  /** The model that reads an image on import. Empty: the chat model. */
  readModel?: string;
  /** The model that designs the SST system from what was read. Empty: the chat model. */
  designModel?: string;
};

const STORAGE_KEY = "ezzo-low.ai";
const DEFAULTS: Settings = { model: "anthropic/claude-haiku-5.5", baseUrl: OPENROUTER };
const MODELS = [
  "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-5.5",
  "openai/gpt-6-luna",
  "deepseek/deepseek-v4.1-flash",
];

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
    return {
      model: typeof parsed.model === "string" && parsed.model ? parsed.model : DEFAULTS.model,
      baseUrl:
        typeof parsed.baseUrl === "string" && parsed.baseUrl ? parsed.baseUrl : DEFAULTS.baseUrl,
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
  const safe: Settings = {
    model: next.model,
    baseUrl: next.baseUrl,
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
 * without ever exposing or persisting a raw API key in browser JavaScript.
 */
export function useAiConnection() {
  const backend = useWorkspaceBackend();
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
    async (apiKey: string, baseUrl?: string) => {
      const res = await fetch(`${proxyBaseUrl}/key`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json", "x-ezzo-low": "1" },
        body: JSON.stringify({ apiKey, ...(baseUrl ? { baseUrl } : {}) }),
      });
      const body = (await res.json().catch(() => ({}))) as AiKeyStatus & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Failed to save key (${res.status})`);
      setKeyStatus(body);
      if (body.baseUrl) saveSettings({ ...current, baseUrl: body.baseUrl });
      return body;
    },
    [proxyBaseUrl],
  );

  const disconnectKey = useCallback(async () => {
    const res = await fetch(`${proxyBaseUrl}/key`, {
      method: "DELETE",
      credentials: "include",
      headers: { "x-ezzo-low": "1" },
    });
    const body = (await res
      .json()
      .catch(() => ({ connected: false, source: null }))) as AiKeyStatus;
    setKeyStatus(body);
    return body;
  }, [proxyBaseUrl]);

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

  return {
    connected: status.connected,
    status,
    proxyBaseUrl,
    apiKey: AI_PROXY_SENTINEL_KEY,
    baseUrl: proxyBaseUrl,
    fetch: proxyFetch,
    refresh,
    saveKey,
    disconnectKey,
    openRouterConnectUrl,
  };
}

export type ModelInfo = {
  id: string;
  /** Reads images: true or false when the endpoint says, undefined when it does not. */
  vision?: boolean;
};

/**
 * The endpoint's model list. OpenRouter says what each model accepts (`architecture.input_modalities`); a plain
 * OpenAI-compatible list only has ids, so vision is then unknown, never assumed.
 */
export function parseModels(body: unknown): ModelInfo[] {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const out: ModelInfo[] = [];
  for (const m of data) {
    const id = (m as { id?: unknown })?.id;
    if (typeof id !== "string") continue;
    const modalities = (m as { architecture?: { input_modalities?: unknown } }).architecture
      ?.input_modalities;
    out.push({
      id,
      ...(Array.isArray(modalities) ? { vision: modalities.includes("image") } : {}),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Fetches the model list via the server-side proxy (falling back to public OpenRouter catalog). */
async function fetchModels(
  proxyBaseUrl: string,
  baseUrl: string,
  signal: AbortSignal,
): Promise<ModelInfo[]> {
  try {
    const q = baseUrl ? `?baseUrl=${encodeURIComponent(baseUrl)}` : "";
    const response = await fetch(`${proxyBaseUrl}/models${q}`, {
      signal,
      credentials: "include",
    });
    if (response.ok) return parseModels(await response.json());
  } catch {
    // Fall back to direct public catalog if proxy is unavailable (e.g. unit tests)
  }
  const fallback = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, { signal });
  if (!fallback.ok) return [];
  return parseModels(await fallback.json());
}

function useModelInfos(proxyBaseUrl: string, baseUrl: string, connected: boolean): ModelInfo[] {
  const [models, setModels] = useState<ModelInfo[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-fetch catalog when key connection changes
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchModels(proxyBaseUrl, baseUrl, controller.signal)
        .then(setModels)
        .catch(() => setModels([]));
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [proxyBaseUrl, baseUrl, connected]);
  return models;
}

function useModelList(proxyBaseUrl: string, baseUrl: string, connected: boolean): string[] {
  return useModelInfos(proxyBaseUrl, baseUrl, connected).map((m) => m.id);
}

/** What the endpoint says about each model, for a picker that has to know which ones read images. */
export function useModelCatalog(): { models: ModelInfo[]; loaded: boolean } {
  const settings = useSettings();
  const ai = useAiConnection();
  const models = useModelInfos(ai.proxyBaseUrl, settings.baseUrl, ai.connected);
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
  const known = models.length > 0 ? models : MODELS.map((id) => ({ id }) as ModelInfo);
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

/** `anthropic/claude-sonnet-5.5` -> provider `anthropic`; ids without a slash go under "other". */
const providerOf = (id: string) => (id.includes("/") ? id.slice(0, id.indexOf("/")) : "other");

/** The model choice, grouped by provider so a long list stays scannable. Lives next to the message box. */
export function ModelPicker() {
  const settings = useSettings();
  const ai = useAiConnection();
  const fetched = useModelList(ai.proxyBaseUrl, settings.baseUrl, ai.connected);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const all = fetched.length > 0 ? fetched : MODELS;
  const ids = useMemo(
    () => (all.includes(settings.model) ? all : [settings.model, ...all]),
    [all, settings.model],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ids;
    return ids.filter((id) => id.toLowerCase().includes(q));
  }, [ids, query]);
  const groups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const id of filtered) {
      const p = providerOf(id);
      map.set(p, [...(map.get(p) ?? []), id]);
    }
    return map;
  }, [filtered]);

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

  return (
    <div className="model-picker-wrap" ref={rootRef}>
      <button
        type="button"
        className="model-picker-btn"
        aria-label="Choose model"
        aria-expanded={open}
        title={
          fetched.length > 0
            ? `${settings.model} (${fetched.length} models available)`
            : `${settings.model} (suggestions only)`
        }
        onClick={() => {
          setOpen((v) => !v);
          setQuery("");
        }}
      >
        <span className="model-picker-label">{shortName}</span>
        <span className="model-picker-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div className="model-picker-pop">
          <input
            ref={searchRef}
            type="search"
            className="model-picker-search"
            placeholder={`Search ${ids.length} models…`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="model-picker-list">
            {groups.size === 0 ? (
              <div className="model-picker-empty">No models match "{query}"</div>
            ) : (
              [...groups].map(([provider, list]) => (
                <div key={provider} className="model-picker-group">
                  <div className="model-picker-provider">{provider}</div>
                  {list.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`model-picker-opt${id === settings.model ? " on" : ""}`}
                      onClick={() => {
                        saveSettings({ ...settings, model: id });
                        setOpen(false);
                        setQuery("");
                      }}
                    >
                      {id.includes("/") ? id.slice(id.indexOf("/") + 1) : id}
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Secure BYOK connection settings: 1-click OpenRouter OAuth PKCE or manual key in an HttpOnly cookie. */
export function SettingsForm() {
  const settings = useSettings();
  const ai = useAiConnection();
  const [draftKey, setDraftKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftKey.trim()) return;
    setBusy(true);
    setError(null);
    setOkMsg(null);
    try {
      await ai.saveKey(draftKey.trim(), settings.baseUrl);
      setDraftKey("");
      setOkMsg("Key encrypted in HttpOnly cookie.");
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
      await ai.disconnectKey();
      setOkMsg("Key disconnected.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat-settings">
      {ai.connected ? (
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
              {ai.status.source === "oauth"
                ? "Connected via OpenRouter OAuth"
                : ai.status.source === "env"
                  ? "Connected via environment key"
                  : "API key connected"}
            </div>
            {ai.status.hint && (
              <div className="sub" style={{ fontSize: 11 }}>
                {ai.status.hint} · HttpOnly encrypted cookie
              </div>
            )}
          </div>
          {ai.status.source !== "env" && (
            <button type="button" disabled={busy} onClick={() => void handleDisconnect()}>
              Disconnect
            </button>
          )}
        </div>
      ) : (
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
      )}

      <details open={!ai.connected && settings.baseUrl !== OPENROUTER}>
        <summary className="sub" style={{ cursor: "pointer", fontSize: 12 }}>
          Or enter a manual API key / custom endpoint
        </summary>
        <form
          onSubmit={(e) => void handleSaveManual(e)}
          style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}
        >
          <label className="field stacked">
            <span>API key</span>
            <input
              type="password"
              name="ai-api-key"
              autoComplete="new-password"
              data-1p-ignore="true"
              data-lpignore="true"
              placeholder="Paste key (stored only in HttpOnly cookie)"
              value={draftKey}
              onChange={(e) => setDraftKey(e.target.value)}
              disabled={busy}
            />
          </label>
          <label className="field stacked">
            <span>Endpoint</span>
            <input
              type="text"
              value={settings.baseUrl}
              onChange={(e) => saveSettings({ ...settings, baseUrl: e.target.value })}
              disabled={busy}
            />
          </label>
          <button type="submit" disabled={busy || !draftKey.trim()}>
            {busy ? "Encrypting…" : "Save key securely"}
          </button>
        </form>
      </details>

      <label className="field stacked">
        <span>Model id, if it is not in the list</span>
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
        Your API key is encrypted with AES-256-GCM inside an <b>HttpOnly</b> cookie (invisible to
        JavaScript) and never stored in <code>localStorage</code> or our database.
      </div>
    </div>
  );
}
