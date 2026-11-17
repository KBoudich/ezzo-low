import type { MiddlewareHandler } from "hono";
import type { Config } from "./config";

/**
 * Protects a server that can run shell commands and use the developer's AWS credentials.
 *
 * Anything on the internet can make the browser send requests to localhost, so three checks apply:
 * 1. The Host header must be ours. A page on an attacker's domain whose DNS is switched to
 *    127.0.0.1 ("DNS rebinding") keeps its own Host header, so it is refused here.
 * 2. When the browser sends an Origin header it must be the designer's or our own.
 * 3. Anything that changes state needs the custom header `X-Ezzo-Low`. A cross-origin page cannot
 *    send a custom header without a CORS preflight, and this server never approves one.
 */
export function guard(config: Config): MiddlewareHandler {
  const hosts = new Set<string>();
  for (const port of [config.port, config.webPort]) {
    hosts.add(`127.0.0.1:${port}`);
    hosts.add(`localhost:${port}`);
  }
  const origins = new Set([...hosts].map((host) => `http://${host}`));
  const mutating = new Set(["POST", "PUT", "PATCH", "DELETE"]);

  return async (c, next) => {
    const host = c.req.header("host");
    if (!host || !hosts.has(host.toLowerCase())) return c.json({ error: "Host not allowed" }, 403);
    const origin = c.req.header("origin");
    if (origin && !origins.has(origin.toLowerCase()))
      return c.json({ error: "Origin not allowed" }, 403);
    if (mutating.has(c.req.method) && c.req.header("x-ezzo-low") !== "1") {
      return c.json({ error: "Missing X-Ezzo-Low header" }, 403);
    }
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    await next();
  };
}
