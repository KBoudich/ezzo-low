import { expect, test } from "bun:test";
import { reactVite } from "@ezzo-low/templates";
import { partialDraft } from "../src";

const call = {
  files: [
    { path: "src/App.tsx", contents: 'export const App = () => <p>"quoted"\n\tline é ✓</p>;\n' },
    { path: "src/components/Row.tsx", contents: "export const Row = () => null;\n" },
  ],
};
const json = JSON.stringify(call);

test("a finished file is shown whole and the one being written is shown so far", () => {
  const cut = json.indexOf('"src/components/Row.tsx"') + 40;
  const d = partialDraft(json.slice(0, cut), reactVite);
  expect(d.files).toEqual({ "src/App.tsx": call.files[0]!.contents });
  expect(d.writing?.path).toBe("src/components/Row.tsx");
  expect(call.files[1]!.contents.startsWith(d.writing!.contents)).toBe(true);
});

test("the whole call gives every file and nothing still being written", () => {
  const d = partialDraft(json, reactVite);
  expect(Object.keys(d.files)).toEqual(["src/App.tsx", "src/components/Row.tsx"]);
  expect(d.writing).toBeUndefined();
});

test("any cut of the text gives only a prefix of the real contents, never garbage", () => {
  for (let n = 0; n <= json.length; n++) {
    const d = partialDraft(json.slice(0, n), reactVite);
    for (const f of call.files) {
      if (d.files[f.path] !== undefined) expect(d.files[f.path]).toBe(f.contents);
    }
    if (d.writing) {
      const real = call.files.find((f) => f.path === d.writing!.path)!;
      expect(real.contents.startsWith(d.writing.contents)).toBe(true);
    }
  }
});

test("a locked file, a path trick and a file given as edits never appear", () => {
  const text = JSON.stringify({
    files: [
      { path: "src/api.ts", contents: "x" },
      { path: "../x.ts", contents: "y" },
      { path: "src/App.tsx", edits: [{ search: "a", replace: "b" }] },
      { path: "src/Ok.tsx", contents: "ok" },
    ],
  });
  expect(partialDraft(text, reactVite).files).toEqual({ "src/Ok.tsx": "ok" });
  const half = text.slice(0, text.indexOf('"src/api.ts"') + 30);
  expect(partialDraft(half, reactVite).writing).toBeUndefined();
});

test("text that is not a files call gives an empty draft", () => {
  expect(partialDraft("", reactVite)).toEqual({ files: {} });
  expect(partialDraft('{"operations":[', reactVite)).toEqual({ files: {} });
  expect(partialDraft("not json", reactVite)).toEqual({ files: {} });
});
