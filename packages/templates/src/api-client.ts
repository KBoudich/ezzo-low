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

export function apiClientSource(routes: string[], env: string): string {
  const fns = clientFunctions(routes).map((f) => {
    const hasBody = ["POST", "PUT", "PATCH"].includes(f.method);
    const args = [...f.params.map((p) => `${p}: string`), ...(hasBody ? ["body: unknown"] : [])];
    const url = f.path.replace(/\{(\w+)\}/g, (_, p) => `\${encodeURIComponent(${p})}`);
    return `  /** ${f.method} ${f.path} */
  ${f.name}<T = unknown>(${args.join(", ")}): Promise<T> {
    return request<T>("${f.method}", \`${url}\`${hasBody ? ", body" : ""});
  },`;
  });
  return `// Generated from the routes on the canvas. Do not edit: it is rewritten when routes change.
// Call the backend only through \`api\`.

const base = import.meta.env.${env} as string | undefined;

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!base) return mock(method, path, body) as T;
  const res = await fetch(base.replace(/\\/$/, "") + path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(\`\${method} \${path} failed with \${res.status}\`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

// Stand-in backend for when no API is connected yet: one in-memory list per resource.
const store: Record<string, Record<string, unknown>[]> = {};
function mock(method: string, path: string, body: unknown): unknown {
  const [resource = "", id] = path.split("/").filter(Boolean);
  if (!store[resource]) store[resource] = [];
  const rows = store[resource];
  const index = rows.findIndex((r) => r.id === id);
  if (method === "GET") return id === undefined ? [...rows] : (rows[index] ?? null);
  if (method === "POST") {
    const row = { id: String(rows.length + 1), ...(body as object) };
    rows.push(row);
    return row;
  }
  if (method === "DELETE") {
    if (index >= 0) rows.splice(index, 1);
    return null;
  }
  if (index >= 0) rows[index] = { ...rows[index], ...(body as object) };
  return rows[index] ?? null;
}

export const api = {
${fns.join("\n")}
};
`;
}
