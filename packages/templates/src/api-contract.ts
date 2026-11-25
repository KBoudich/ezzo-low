import { clientFunctions } from "./api-client";

/** A route on the canvas and whether the function behind it is linked to a sign-in server. */
export type ContractRoute = { route: string; signedIn: boolean };

/**
 * What a site may call, as a generated file the site's assistant can read but not write. It lists what the canvas
 * actually says: each route's client call, method, path, path parameters, and whether its function is linked to a
 * sign-in server. It says nothing about request or response bodies, because nothing on the canvas knows them, and says so.
 *
 * - "routes": an API Gateway with routes; the calls are the client's functions.
 * - "any": a Worker routes requests itself, so there is no list; the client has get/post/put/patch/delete for any path.
 * - "none": no API is connected; the client answers from an in-memory stand-in.
 */
export function apiContractSource(
  routes: ContractRoute[],
  options: { connected: boolean; generic: boolean },
): string {
  const signedIn = new Map(routes.map((r) => [r.route, r.signedIn]));
  const fns = options.generic ? [] : clientFunctions(routes.map((r) => r.route));
  const covered = new Set(fns.map((f) => `${f.method} ${f.path}`));
  const other = options.generic
    ? []
    : routes
        .map((r) => r.route)
        .filter((r) => !covered.has(r))
        .sort();
  const calls = !options.connected ? "none" : options.generic ? "any" : "routes";
  const entry = (f: (typeof fns)[number]) =>
    `    { call: "api.${f.name}", method: "${f.method}", path: ${JSON.stringify(f.path)}, params: ${JSON.stringify(f.params)}, signedIn: ${signedIn.get(`${f.method} ${f.path}`) === true} },`;
  return `// Generated from the canvas. Do not edit: it is rewritten when the canvas changes, and the assistant cannot change it.
// What this site may call, and nothing more: each route's call in the API client, its method and path, its path
// parameters, and whether the function behind it is linked to a sign-in server (\`signedIn\`; the generated handler
// then checks for a signed-in person, which a hand-edited handler might not).
// It says NOTHING about request or response bodies: the designer does not know them. Do not assume their shapes;
// check what comes back.

export const contract = {
  /** "routes": the calls below. "any": a Worker routes requests itself; use api.get, post, put, patch, delete with any path. "none": no API is connected. */
  calls: "${calls}",
  routes: [
${fns.map(entry).join("\n")}
  ],
  /** Routes on the canvas that the client has no function for (catch-alls); not offered as calls. */
  other: ${JSON.stringify(other)},
} as const;
`;
}
