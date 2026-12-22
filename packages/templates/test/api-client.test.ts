import { expect, test } from "bun:test";
import { apiClientSource, clientFunctions } from "../src";

test("routes become named functions; catch-alls and duplicates are skipped", () => {
  const fns = clientFunctions([
    "POST /orders",
    "GET /orders",
    "GET /orders/{id}",
    "DELETE /orders/{order-id}/items/{itemId}",
    "GET /",
    "ANY /proxy",
    "$default",
    "GET /orders",
  ]);
  expect(fns.map((f) => f.name)).toEqual([
    "deleteOrdersItemsByOrderidAndItemId",
    "getRoot",
    "getOrders",
    "getOrdersById",
    "postOrders",
  ]);
});

test("the generated client works against its in-memory stand-in when no API is connected", async () => {
  const source = apiClientSource(
    ["GET /notes", "POST /notes", "GET /notes/{id}", "DELETE /notes/{id}", "PATCH /notes/{id}"],
    "VITE_API_URL",
  );
  expect(source).toContain("import.meta.env.VITE_API_URL");
  // Run the generated module for real, the way a bundler would.
  const js = new Bun.Transpiler({ loader: "ts" })
    .transformSync(source)
    .replace("import.meta.env.VITE_API_URL", "undefined");
  const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
  const api = mod.api as Record<string, (...args: unknown[]) => Promise<unknown>>;
  expect(await api.getNotes!()).toEqual([]);
  const created: unknown = await api.postNotes!({ text: "hello" });
  expect(created).toEqual({ id: "1", text: "hello" });
  await api.patchNotesById!("1", { text: "edited" });
  expect(await api.getNotesById!("1")).toEqual({ id: "1", text: "edited" });
  await api.deleteNotesById!("1");
  expect(await api.getNotes!()).toEqual([]);
});

test("with no routes the client is still a valid module", () => {
  expect(apiClientSource([], "PUBLIC_API_URL")).toContain("export const api = {\n\n};");
});

test("generated client supports persistent mock filtering and runtime live/mock bridge config", async () => {
  const source = apiClientSource(
    ["GET /orders", "POST /orders", "DELETE /orders/{id}"],
    "PUBLIC_API_URL",
    {
      generic: true,
    },
  );
  expect(source).toContain("ezzo-api-config");
  expect(source).toContain("ezzo-api-trace");
  expect(source).toContain("ezzo-api-reset");

  const js = new Bun.Transpiler({ loader: "ts" })
    .transformSync(source)
    .replace("import.meta.env.PUBLIC_API_URL", "undefined");
  const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
  const api = mod.api as Record<string, (...args: unknown[]) => Promise<unknown>>;

  const a = await api.postOrders!({ customer: "Ada", status: "open" });
  const b = await api.postOrders!({ customer: "Linus", status: "completed" });
  expect(a).toEqual({ id: "1", customer: "Ada", status: "open" });
  expect(b).toEqual({ id: "2", customer: "Linus", status: "completed" });

  // Query string filtering in mock mode
  const openOnly = await api.get!("/orders?status=open");
  expect(openOnly).toEqual([{ id: "1", customer: "Ada", status: "open" }]);

  // Deleting id 1 and creating a new item allocates id 3 (no id collision)
  await api.deleteOrdersById!("1");
  const c = await api.postOrders!({ customer: "Grace", status: "open" });
  expect(c).toEqual({ id: "3", customer: "Grace", status: "open" });
});
