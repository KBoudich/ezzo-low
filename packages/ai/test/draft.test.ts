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

test("a file whose edits arrive after its contents is never shown as finished", () => {
  const text = JSON.stringify({
    files: [{ path: "src/App.tsx", contents: "a", edits: [{ search: "a", replace: "b" }] }],
  });
  for (let n = 0; n <= text.length; n++) {
    expect(partialDraft(text.slice(0, n), reactVite).files).toEqual({});
  }
});

test("a nested key called files does not stand in for the real one", () => {
  const text = '{"meta":{"files":["x"]},"files":[{"path":"src/App.tsx","contents":"ok"}]}';
  expect(partialDraft(text, reactVite).files).toEqual({ "src/App.tsx": "ok" });
});

test("half of an escaped emoji is not shown, and the whole one is", () => {
  const text = '{"files":[{"path":"src/App.tsx","contents":"hi \\uD83D\\uDE80 there';
  const half = partialDraft(text.slice(0, text.indexOf("\\uDE80")), reactVite);
  expect(half.writing?.contents).toBe("hi ");
  expect(partialDraft(text, reactVite).writing?.contents).toBe("hi 🚀 there");
});

test("a large call is read in a time that does not freeze the page", () => {
  const big = JSON.stringify({
    files: [{ path: "src/App.tsx", contents: "const a = 1;\n".repeat(20000) }],
  });
  const t = performance.now();
  for (let i = 0; i < 20; i++) partialDraft(big.slice(0, big.length - 5), reactVite);
  expect((performance.now() - t) / 20).toBeLessThan(40);
});
