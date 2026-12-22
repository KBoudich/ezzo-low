/**
 * The typed-enough client a frontend uses to call its API, generated from the routes on the canvas.
 * With no API URL (in preview, or before the first deploy) it answers from an in-memory store,
 * so a generated screen can be tried before anything is deployed.
 */

const pascal = (s: string) =>
  s
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");

export type ClientFunction = { name: string; method: string; path: string; params: string[] };

/** `GET /orders/{id}` -> getOrdersById(id). Catch-all routes have no fixed shape and are skipped. */
export function clientFunctions(routes: string[]): ClientFunction[] {
  const seen = new Set<string>();
  const out: ClientFunction[] = [];
  for (const route of [...routes].sort()) {
    const m = route.match(/^(GET|POST|PUT|PATCH|DELETE) (\/\S*)$/);
    if (!m) continue;
    const [, method, path] = m as unknown as [string, string, string];
    const segments = path.split("/").filter(Boolean);
    const params = segments
      .filter((s) => /^\{.+\}$/.test(s))
      .map((s) => s.slice(1, -1).replace(/\W/g, ""));
    const fixed = segments.filter((s) => !/^\{.+\}$/.test(s));
    const by = params.length ? `By${params.map(pascal).join("And")}` : "";
    const name = `${method.toLowerCase()}${pascal(fixed.join(" ")) || "Root"}${by}`;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, method, path, params });
  }
  return out;
}

/**
 * How site code reads the variable that holds a URL. Vite and Astro put it on import.meta.env. Next.js replaces
 * only a literal process.env.NEXT_PUBLIC_NAME when it builds (import.meta.env is undefined there, and reading a
 * name from it would throw), so a Next site reads it that way.
 */
export function envRead(env: string): string {
  return env.startsWith("NEXT_PUBLIC_") ? `process.env.${env}` : `import.meta.env.${env}`;
}

export function apiClientSource(
  routes: string[],
  env: string,
  options: { generic?: boolean } = {},
): string {
  const fns = clientFunctions(routes).map((f) => {
    const hasBody = ["POST", "PUT", "PATCH"].includes(f.method);
    const args = [...f.params.map((p) => `${p}: string`), ...(hasBody ? ["body: unknown"] : [])];
    const url = f.path.replace(/\{(\w+)\}/g, (_, p) => `\${encodeURIComponent(${p})}`);
    return `  /** ${f.method} ${f.path} */
  ${f.name}<T = unknown>(${args.join(", ")}): Promise<T> {
    return request<T>("${f.method}", \`${url}\`${hasBody ? ", body" : ""});
  },`;
  });
  // A Worker routes requests itself, so there are no routes on the canvas to make functions from.
  // Its client gets the plain calls instead: api.get("/links"), api.post("/links", { url }).
  if (options.generic)
    fns.push(
      ...["get", "delete"].map(
        (m) => `  /** ${m.toUpperCase()} <path> */
  ${m}<T = unknown>(path: string): Promise<T> {
    return request<T>("${m.toUpperCase()}", path);
  },`,
      ),
      ...["post", "put", "patch"].map(
        (m) => `  /** ${m.toUpperCase()} <path> */
  ${m}<T = unknown>(path: string, body?: unknown): Promise<T> {
    return request<T>("${m.toUpperCase()}", path, body);
  },`,
      ),
    );
  return `// Generated from the routes on the canvas. Do not edit: it is rewritten when routes change.
// Call the backend only through \`api\`.

const base = ${envRead(env)} as string | undefined;
const API_CFG_KEY = "ezzo.preview.api";
const MOCK_STORE_KEY = "ezzo.mock.store";

type ApiMode = "auto" | "mock" | "live";
type ApiConfig = { mode: ApiMode; baseUrl?: string };

let runtimeCfg: ApiConfig = (() => {
  try {
    if (typeof sessionStorage === "undefined") return { mode: "auto" };
    const saved = JSON.parse(sessionStorage.getItem(API_CFG_KEY) ?? "null") as ApiConfig | null;
    if (saved && (saved.mode === "mock" || saved.mode === "live" || saved.mode === "auto")) {
      return saved;
    }
  } catch {}
  return { mode: "auto" };
})();

// Set by the sign-in module (when the site has one), so every call carries the person's token.
let tokenFor: (() => Promise<string | undefined>) | undefined;
export function signRequestsWith(get: () => Promise<string | undefined>) {
  tokenFor = get;
}

function emitTrace(trace: {
  method: string;
  path: string;
  mode: "mock" | "live";
  status: number;
  ms: number;
  ok: boolean;
  requestBody?: unknown;
  responseBody?: unknown;
  error?: string;
}) {
  try {
    if (typeof window !== "undefined" && window.parent && window.parent !== window) {
      window.parent.postMessage(
        {
          type: "ezzo-api-trace",
          id: \`\${Date.now()}-\${Math.random().toString(36).slice(2, 7)}\`,
          ...trace,
        },
        "*",
      );
    }
  } catch {}
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const started = Date.now();
  const effectiveBase =
    runtimeCfg.mode === "mock"
      ? undefined
      : runtimeCfg.mode === "live"
        ? (runtimeCfg.baseUrl || base)
        : (runtimeCfg.baseUrl || base);

  if (!effectiveBase) {
    try {
      const data = mock(method, path, body);
      emitTrace({
        method,
        path,
        mode: "mock",
        status: method === "POST" ? 201 : method === "DELETE" ? 204 : 200,
        ms: Date.now() - started,
        ok: true,
        ...(body !== undefined ? { requestBody: body } : {}),
        ...(data !== undefined ? { responseBody: data } : {}),
      });
      return data as T;
    } catch (err) {
      emitTrace({
        method,
        path,
        mode: "mock",
        status: 500,
        ms: Date.now() - started,
        ok: false,
        ...(body !== undefined ? { requestBody: body } : {}),
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  const token = await tokenFor?.();
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = \`Bearer \${token}\`;
  try {
    const res = await fetch(effectiveBase.replace(/\\/$/, "") + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = res.status === 204 ? "" : await res.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    emitTrace({
      method,
      path,
      mode: "live",
      status: res.status,
      ms: Date.now() - started,
      ok: res.ok,
      ...(body !== undefined ? { requestBody: body } : {}),
      ...(parsed !== undefined ? { responseBody: parsed } : {}),
      ...(!res.ok ? { error: \`\${method} \${path} failed with \${res.status}\` } : {}),
    });
    if (!res.ok) throw new Error(\`\${method} \${path} failed with \${res.status}\`);
    return parsed as T;
  } catch (err) {
    if (!(err instanceof Error && err.message.includes("failed with"))) {
      emitTrace({
        method,
        path,
        mode: "live",
        status: 0,
        ms: Date.now() - started,
        ok: false,
        ...(body !== undefined ? { requestBody: body } : {}),
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
}

// Persistent stand-in backend for preview before deploy: one table per resource, backed by localStorage.
function loadStore(): Record<string, Record<string, unknown>[]> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = JSON.parse(localStorage.getItem(MOCK_STORE_KEY) ?? "null");
    if (raw && typeof raw === "object") return raw as Record<string, Record<string, unknown>[]>;
  } catch {}
  return {};
}
let store: Record<string, Record<string, unknown>[]> = loadStore();
function persistStore() {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(MOCK_STORE_KEY, JSON.stringify(store));
    }
  } catch {}
}

function mock(method: string, rawPath: string, body: unknown): unknown {
  const [pathname = "", query = ""] = rawPath.split("?");
  const [resource = "", id] = pathname.split("/").filter(Boolean);
  if (!store[resource]) store[resource] = [];
  const rows = store[resource];
  const index = rows.findIndex((r) => String(r.id) === id);
  if (method === "GET") {
    if (id !== undefined) return rows[index] ?? null;
    if (!query) return [...rows];
    const params = new URLSearchParams(query);
    return rows.filter((r) => {
      for (const [k, v] of params.entries()) {
        if (String(r[k] ?? "").toLowerCase() !== v.toLowerCase()) return false;
      }
      return true;
    });
  }
  if (method === "POST") {
    const maxId = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
    const row = { id: String(maxId + 1), ...(body as object) };
    rows.push(row);
    persistStore();
    return row;
  }
  if (method === "DELETE") {
    if (index >= 0) {
      rows.splice(index, 1);
      persistStore();
    }
    return null;
  }
  if (index >= 0) {
    rows[index] = { ...rows[index], ...(body as object) };
    persistStore();
  }
  return rows[index] ?? null;
}

if (typeof window !== "undefined") {
  window.addEventListener("message", (event) => {
    const msg = event.data as { type?: string; mode?: ApiMode; baseUrl?: string } | null;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "ezzo-api-config" && (msg.mode === "mock" || msg.mode === "live" || msg.mode === "auto")) {
      runtimeCfg = { mode: msg.mode, ...(msg.baseUrl ? { baseUrl: msg.baseUrl } : {}) };
      try {
        sessionStorage.setItem(API_CFG_KEY, JSON.stringify(runtimeCfg));
      } catch {}
    } else if (msg.type === "ezzo-api-reset") {
      store = {};
      try {
        localStorage.removeItem(MOCK_STORE_KEY);
      } catch {}
    }
  });
}

export const api = {
${fns.join("\n")}
};
`;
}

/**
 * The site's sign-in module, generated once when the site is connected to a sign-in server (OpenAuth). It
 * works in the browser for React and for Astro pages' scripts. With no sign-in server URL (the designer's
 * preview, or before the first deploy) it signs in a fake test user, labelled as such.
 */
export function authClientSource(env: string, apiImport: string): string {
  return `// Sign-in for this site (OpenAuth). Created by the designer once; this file is yours.
// signIn() sends the person to the sign-in server and back; API calls then carry their token automatically.
// The site's home page must import this module: that is where the sign-in server sends people back.
import { createClient } from "@openauthjs/openauth/client";
import { signRequestsWith } from "${apiImport}";

export type User = { id: string; email: string };

const issuer = ${envRead(env)} as string | undefined;
/** True in the designer's preview and before the first deploy: sign-in is faked with a test user. */
export const fakeSignIn = !issuer;
const client = issuer ? createClient({ clientID: "web", issuer }) : undefined;
// One fixed address to come back to, so a page's own path (or a trailing slash added on the way) cannot
// make it differ from the one sign-in started with; the page to return to is kept aside.
const redirectURI = () => \`\${location.origin}/\`;
// Fake and real tokens are kept apart, so a fake sign-in from local development never reaches a real server.
const KEY = fakeSignIn ? "auth.fake" : "auth.tokens";
type Tokens = { access: string; refresh: string };
const isJwt = (t: unknown) => typeof t === "string" && t.split(".").length === 3;

let tokens: Tokens | undefined = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Tokens | null;
    if (!saved) return undefined;
    return fakeSignIn || isJwt(saved.access) ? saved : undefined;
  } catch {
    return undefined;
  }
})();
const listeners = new Set<() => void>();
function save(next: Tokens | undefined) {
  tokens = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
  } catch {}
  for (const l of listeners) l();
}

/** Called when the person signs in or out. Returns a function that stops listening. */
export function onAuthChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The signed-in person, read from their token, or undefined. */
export function currentUser(): User | undefined {
  if (!tokens) return undefined;
  if (fakeSignIn) return { id: "test-user", email: "test@example.com" };
  try {
    const payload = JSON.parse(atob(tokens.access.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    return payload.properties as User;
  } catch {
    return undefined;
  }
}

/** The last sign-in problem, such as a refused or cancelled sign-in, to show to the person. */
export let signInError: string | undefined;

export async function signIn() {
  if (!client) return save({ access: "fake", refresh: "fake" });
  const { challenge, url } = await client.authorize(redirectURI(), "code", { pkce: true });
  sessionStorage.setItem("auth.challenge", JSON.stringify(challenge));
  sessionStorage.setItem("auth.returnTo", location.pathname + location.search + location.hash);
  location.href = url;
}

export function signOut() {
  save(undefined);
}

/** A valid access token for API calls, refreshed when it is about to expire. */
export async function accessToken(): Promise<string | undefined> {
  if (!tokens || !client) return undefined;
  const next = await client.refresh(tokens.refresh, { access: tokens.access });
  if (next.err) {
    save(undefined);
    return undefined;
  }
  if (next.tokens) save({ access: next.tokens.access, refresh: next.tokens.refresh });
  return tokens?.access;
}

// Back from the sign-in server at the site's root with ?code= (or ?error=): finish, then go back to the page.
async function finishSignIn() {
  const params = new URLSearchParams(location.search);
  const code = params.get("code");
  const error = params.get("error");
  const saved = sessionStorage.getItem("auth.challenge");
  if (!client || !saved || (!code && !error)) return;
  sessionStorage.removeItem("auth.challenge");
  const challenge = JSON.parse(saved) as { state: string; verifier?: string };
  const returnTo = sessionStorage.getItem("auth.returnTo") ?? "/";
  sessionStorage.removeItem("auth.returnTo");
  if (error) signInError = params.get("error_description") ?? error;
  else if (params.get("state") !== challenge.state) signInError = "The sign-in could not be checked. Try again.";
  else {
    const exchanged = await client.exchange(code!, redirectURI(), challenge.verifier);
    if (exchanged.err) signInError = "The sign-in did not complete. Try again.";
    else save({ access: exchanged.tokens.access, refresh: exchanged.tokens.refresh });
  }
  // Only a path on this site: never an address taken from elsewhere.
  history.replaceState(null, "", returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/");
  for (const l of listeners) l();
}

signRequestsWith(accessToken);
if (typeof window !== "undefined") void finishSignIn();
`;
}
