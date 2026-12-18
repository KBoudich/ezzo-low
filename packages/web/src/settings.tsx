import { OPENROUTER } from "@ezzo-low/ai";
import { useEffect, useState, useSyncExternalStore } from "react";

/** Model settings. Bring your own key: it lives in this browser and goes only to the endpoint. */
export type Settings = {
  apiKey: string;
  model: string;
  baseUrl: string;
  /** The model that reads an image on import. Empty: the chat model. */
  readModel?: string;
  /** The model that designs the SST system from what was read. Empty: the chat model. */
  designModel?: string;
};

const STORAGE_KEY = "ezzo-low.ai";
const DEFAULTS: Settings = { apiKey: "", model: "anthropic/claude-haiku-5.5", baseUrl: OPENROUTER };
const MODELS = [
  "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-5.5",
  "openai/gpt-6-luna",
  "deepseek/deepseek-v4.1-flash",
];

function load(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

// One copy for the whole app, so the canvas assistant and the workbench always agree.
let current = load();
const listeners = new Set<() => void>();

export function saveSettings(next: Settings) {
  current = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Private windows may refuse storage; the key then lasts for this page only.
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

export type ModelInfo = {
  id: string /** Reads images: true or false when the endpoint says, undefined when it does not. */;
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

/** The endpoint's own model list (`GET <base>/models`, the OpenAI-compatible shape). Empty if it cannot be read. */
async function fetchModels(
  baseUrl: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<ModelInfo[]> {
  const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, {
    signal,
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
  });
  if (!response.ok) return [];
  return parseModels(await response.json());
}

function useModelInfos(baseUrl: string, apiKey: string): ModelInfo[] {
  const [models, setModels] = useState<ModelInfo[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    // Wait a moment so typing a key or URL does not fire a request per keystroke.
    const timer = setTimeout(() => {
      fetchModels(baseUrl, apiKey, controller.signal)
        .then(setModels)
        .catch(() => setModels([]));
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [baseUrl, apiKey]);
  return models;
}

function useModelList(baseUrl: string, apiKey: string): string[] {
  return useModelInfos(baseUrl, apiKey).map((m) => m.id);
}

/** What the endpoint says about each model, for a picker that has to know which ones read images. */
export function useModelCatalog(): { models: ModelInfo[]; loaded: boolean } {
  const settings = useSettings();
  const models = useModelInfos(settings.baseUrl, settings.apiKey);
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
  const fetched = useModelList(settings.baseUrl, settings.apiKey);
  const all = fetched.length > 0 ? fetched : MODELS;
  const ids = all.includes(settings.model) ? all : [settings.model, ...all];
  const groups = new Map<string, string[]>();
  for (const id of ids) groups.set(providerOf(id), [...(groups.get(providerOf(id)) ?? []), id]);
  return (
    <select
      className="model-picker"
      aria-label="Model"
      title={
        fetched.length > 0
          ? `${fetched.length} models available from this endpoint`
          : "Suggestions only: the endpoint's model list could not be loaded"
      }
      value={settings.model}
      onChange={(e) => saveSettings({ ...settings, model: e.target.value })}
    >
      {[...groups].map(([provider, list]) => (
        <optgroup key={provider} label={provider}>
          {list.map((id) => (
            <option key={id} value={id}>
              {id.includes("/") ? id.slice(id.indexOf("/") + 1) : id}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/** Connection details. The model itself is chosen with `ModelPicker`. */
export function SettingsForm() {
  const settings = useSettings();
  return (
    <div className="chat-settings">
      <label className="field stacked">
        <span>API key</span>
        <input
          type="password"
          name="ai-api-key"
          autoComplete="new-password"
          data-1p-ignore="true"
          data-lpignore="true"
          placeholder="Your OpenRouter key"
          value={settings.apiKey}
          onChange={(e) => saveSettings({ ...settings, apiKey: e.target.value })}
        />
      </label>
      <label className="field stacked">
        <span>Endpoint</span>
        <input
          type="text"
          value={settings.baseUrl}
          onChange={(e) => saveSettings({ ...settings, baseUrl: e.target.value })}
        />
      </label>
      <label className="field stacked">
        <span>Model id, if it is not in the list</span>
        <input
          type="text"
          value={settings.model}
          onChange={(e) => saveSettings({ ...settings, model: e.target.value })}
        />
      </label>
      <div className="sub">
        The key stays in this browser and goes only to the endpoint above. Any OpenAI-compatible
        endpoint works, including a local one.
      </div>
    </div>
  );
}
