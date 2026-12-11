import { describe, expect, test } from "bun:test";
import { DevErrorFilter } from "../src/dev-errors";

/** Feeds lines in order and returns the ones that were taken as errors. */
function errorsIn(lines: string[], gap = 0): string[] {
  const f = new DevErrorFilter();
  let now = 1_000_000;
  return lines.filter((l) => {
    now += gap;
    return f.feed(l, now);
  });
}

describe("dev server errors", () => {
  test("a file that does not compile: the headline and the lines that say where and what", () => {
    const out = errorsIn([
      "8:58:33 PM [vite] Internal server error: Transform failed with 1 error:",
      '/site/src/routes/syntax.tsx:3:0: ERROR: Expected ">" but found "}"',
      "Plugin: vite:esbuild",
      "File: /site/src/routes/syntax.tsx:3:0",
      'Expected ">" but found "}"',
      "1  |  export default function Bad() {",
      "at failureErrorWithLog (/site/node_modules/esbuild/lib/main.js:1467:15)",
    ]);
    expect(out[0]).toContain("Internal server error");
    expect(out.join("\n")).toContain("syntax.tsx:3:0: ERROR");
    expect(out.join("\n")).not.toContain("failureErrorWithLog");
    expect(out.length).toBe(4);
  });

  test("an import that does not resolve", () => {
    const out = errorsIn([
      "8:58:49 PM [vite] (ssr) Error when evaluating SSR module virtual:react-router/server-build: Failed to load url ../does-not-exist",
    ]);
    expect(out.length).toBe(1);
  });

  test("a page that throws while rendering, in React Router and in Astro", () => {
    expect(errorsIn(["Error: boom at render", "at Boom (/site/src/routes/boom.tsx:2:9)"])).toEqual([
      "Error: boom at render",
    ]);
    expect(errorsIn(["TypeError: x is not a function"]).length).toBe(1);
    expect(
      errorsIn([
        "20:59:35 [ERROR] boom in frontmatter",
        "Stack trace:",
        "[...] See full stack trace",
      ]).length,
    ).toBe(3);
  });

  test("an unknown URL is not a bug", () => {
    expect(
      errorsIn([
        'Error: No route matches URL "/nope"',
        "ErrorResponseImpl {",
        "status: 404,",
        "20:59:41 [404] /nope 1ms",
      ]),
    ).toEqual([]);
  });

  test("ordinary server output is ignored", () => {
    expect(
      errorsIn([
        "8:58:45 PM [vite] (client) ✨ new dependencies optimized: lucide-react",
        "➜  Local:   http://localhost:5393/",
        "20:59:35 [200] / 23ms",
        "⚠️  Future Flag Warning: Route middleware support is changing in React Router v8.",
        "watching for file changes...",
      ]),
    ).toEqual([]);
  });

  test("the same error printed again for each request counts once, and counts again later", () => {
    const head = "8:58:33 PM [vite] Internal server error: Transform failed with 1 error:";
    const where = "/site/src/routes/syntax.tsx:3:0: ERROR: bad";
    expect(errorsIn([head, where, head, where, head, where], 100)).toEqual([head, where]);
    // After the window it is a new occurrence: the person fixed it and broke it again.
    const f = new DevErrorFilter();
    expect(f.feed(head, 0)).toBe(true);
    expect(f.feed(head, 10_000)).toBe(true);
  });

  test("a new log line ends the previous error's detail", () => {
    const out = errorsIn(["[ERROR] boom", "20:59:36 [200] / 5ms", "this is not part of the error"]);
    expect(out).toEqual(["[ERROR] boom"]);
  });
});
