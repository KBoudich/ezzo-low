import { OPENROUTER } from "@ezzo-low/ai";
import { useEffect, useState, useSyncExternalStore } from "react";

/** Model settings. Bring your own key: it lives in this browser and goes only to the endpoint. */
export type Settings = { apiKey: string; model: string; baseUrl: string };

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
  );
}

/** The endpoint's own model list (`GET <base>/models`, the OpenAI-compatible shape). Empty if it cannot be read. */
async function fetchModels(
  baseUrl: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<string[]> {
  const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, {
    signal,
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
  });
  if (!response.ok) return [];
  const body = (await response.json()) as { data?: { id?: unknown }[] };
  return (body.data ?? [])
    .map((m) => m.id)
    .filter((id): id is string => typeof id === "string")
    .sort((a, b) => a.localeCompare(b));
}

function useModelList(baseUrl: string, apiKey: string): string[] {
  const [models, setModels] = useState<string[]>([]);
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
          autoComplete="off"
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
