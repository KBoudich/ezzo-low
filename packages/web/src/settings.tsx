import { OPENROUTER } from "@ezzo-low/ai";
import { useSyncExternalStore } from "react";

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

export function SettingsForm() {
  const settings = useSettings();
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
        <span>Model</span>
        <input
          type="text"
          list="models"
          value={settings.model}
          onChange={(e) => saveSettings({ ...settings, model: e.target.value })}
        />
      </label>
      <datalist id="models">
        {MODELS.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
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
