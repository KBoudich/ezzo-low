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

export function SettingsForm() {
  const settings = useSettings();
  const fetched = useModelList(settings.baseUrl, settings.apiKey);
  const [filter, setFilter] = useState("");
  const all = fetched.length > 0 ? fetched : MODELS;
  const needle = filter.trim().toLowerCase();
  const shown = all.filter((m) => !needle || m.toLowerCase().includes(needle));
  // The current choice stays selectable even when the filter or the list does not contain it.
  const options = shown.includes(settings.model) ? shown : [settings.model, ...shown];
  return (
    <div className="chat-settings">
      <label className="field">
        <span>API key</span>
        <input
          type="password"
          autoComplete="off"
          placeholder="Your OpenRouter key"
          value={settings.apiKey}
          onChange={(e) => saveSettings({ ...settings, apiKey: e.target.value })}
        />
      </label>
      <label className="field">
        <span>
          Model{" "}
          {fetched.length > 0 ? `(${fetched.length} available)` : "(suggestions; list not loaded)"}
        </span>
        <input
          type="search"
          placeholder="Filter models, e.g. sonnet or gpt"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <select
          value={settings.model}
          onChange={(e) => saveSettings({ ...settings, model: e.target.value })}
        >
          {options.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Or type a model id</span>
        <input
          type="text"
          value={settings.model}
          onChange={(e) => saveSettings({ ...settings, model: e.target.value })}
        />
      </label>
      <label className="field">
        <span>Endpoint</span>
        <input
          type="text"
          value={settings.baseUrl}
          onChange={(e) => saveSettings({ ...settings, baseUrl: e.target.value })}
        />
      </label>
      <div className="sub">
        Your key is stored in this browser only and sent only to the endpoint above. Any
        OpenAI-compatible endpoint works, including a local one.
      </div>
    </div>
  );
}
