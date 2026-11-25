import { describe, expect, test } from "bun:test";
import { apiContractSource } from "../src";

const load = (src: string) => {
  // The generated file must be valid TypeScript, and its constant readable.
  const js = new Bun.Transpiler({ loader: "ts" })
    .transformSync(src)
    .replace("export const", "const");
  return new Function(`${js}\nreturn contract;`)() as {
    calls: string;
    routes: { call: string; method: string; path: string; params: string[]; signedIn: boolean }[];
    other: string[];
  };
};

describe("the site's contract with the backend", () => {
  test("lists each route's call, method, path, parameters and whether it needs sign-in", () => {
    const c = load(
      apiContractSource(
        [
          { route: "GET /orders", signedIn: false },
          { route: "GET /orders/{id}", signedIn: true },
          { route: "POST /orders", signedIn: true },
        ],
        { connected: true, generic: false },
      ),
    );
    expect(c.calls).toBe("routes");
    expect(c.routes).toEqual([
      { call: "api.getOrders", method: "GET", path: "/orders", params: [], signedIn: false },
      {
        call: "api.getOrdersById",
        method: "GET",
        path: "/orders/{id}",
        params: ["id"],
        signedIn: true,
      },
      { call: "api.postOrders", method: "POST", path: "/orders", params: [], signedIn: true },
    ]);
    expect(c.other).toEqual([]);
  });

  test("a catch-all the client has no function for is named, not offered as a call", () => {
    const c = load(
      apiContractSource(
        [
          { route: "GET /a", signedIn: false },
          { route: "ANY /{proxy+}", signedIn: false },
        ],
        { connected: true, generic: false },
      ),
    );
    expect(c.routes.map((r) => r.call)).toEqual(["api.getA"]);
    expect(c.other).toEqual(["ANY /{proxy+}"]);
  });

  test("a Worker routes requests itself, so the contract says any path and lists no routes", () => {
    const c = load(apiContractSource([], { connected: true, generic: true }));
    expect(c.calls).toBe("any");
    expect(c.routes).toEqual([]);
  });

  test("with no API connected it says so", () => {
    const src = apiContractSource([], { connected: false, generic: false });
    expect(load(src).calls).toBe("none");
  });

  test("it claims no request or response shapes, and says so", () => {
    const src = apiContractSource([{ route: "POST /orders", signedIn: true }], {
      connected: true,
      generic: false,
    });
    expect(src).toContain("NOTHING about request or response bodies");
    // The only fields of an entry are the ones the canvas knows.
    const c = load(src);
    expect(Object.keys(c.routes[0]!).sort()).toEqual([
      "call",
      "method",
      "params",
      "path",
      "signedIn",
    ]);
    expect(src).not.toMatch(/\b(request|response|schema|body):/i);
  });

  test("it is stable: the same canvas gives the same file", () => {
    const routes = [
      { route: "POST /b", signedIn: false },
      { route: "GET /a", signedIn: false },
    ];
    expect(apiContractSource(routes, { connected: true, generic: false })).toBe(
      apiContractSource([...routes].reverse(), { connected: true, generic: false }),
    );
  });
});
