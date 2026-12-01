import { expect, test } from "bun:test";
import { parseModels, readsImages } from "../src/settings";

test("the endpoint's list says which models read images, and unknown stays unknown", () => {
  const models = parseModels({
    data: [
      { id: "b/text", architecture: { input_modalities: ["text"] } },
      { id: "a/vision", architecture: { input_modalities: ["text", "image"] } },
      { id: "c/plain" },
      { nope: 1 },
    ],
  });
  expect(models.map((m) => m.id)).toEqual(["a/vision", "b/text", "c/plain"]);
  expect(readsImages(models, "a/vision")).toBe(true);
  expect(readsImages(models, "b/text")).toBe(false);
  expect(readsImages(models, "c/plain")).toBeUndefined();
  expect(readsImages(models, "unlisted")).toBeUndefined();
  expect(parseModels(undefined)).toEqual([]);
});
