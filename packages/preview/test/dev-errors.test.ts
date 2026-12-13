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

  test("TanStack Start: a page that throws, and a route file that does not compile (captured from vite dev)", () => {
    const thrown = errorsIn([
      "Error in renderToReadableStream: ReferenceError: error is not defined",
      "at Home (/home/projects/web/src/routes/index.tsx:4:17)",
      "at Object.react_stack_bottom_frame (/home/projects/web/node_modules/react-dom/cjs/react-dom-server.node.development.js:10956:18)",
    ]);
    expect(thrown).toEqual([
      "Error in renderToReadableStream: ReferenceError: error is not defined",
    ]);
    const syntax = errorsIn([
      'Error: Error transforming route file /home/projects/web/src/routes/index.tsx: SyntaxError: Unexpected token, expected "," (2:0)',
      "at file:///home/projects/web/node_modules/@tanstack/router-generator/dist/esm/generator.js:144:13",
      "2:46:55 PM [vite] (ssr) hmr update /src/index.css",
      'Error [SyntaxError]: Unexpected token, expected "," (2:0)',
      "at constructor (/home/projects/web/node_modules/@babel/parser/lib/index.js:369:19)",
    ]);
    expect(syntax).toEqual([
      'Error: Error transforming route file /home/projects/web/src/routes/index.tsx: SyntaxError: Unexpected token, expected "," (2:0)',
      'Error [SyntaxError]: Unexpected token, expected "," (2:0)',
    ]);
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

  describe("Next.js", () => {
    // Lines as `next dev` 15.5 printed them, trimmed.
    const syntax = [
      "⨯ ./src/app/syn/page.tsx",
      "Error:   x Expected '>', got '}'",
      ",-[/site/src/app/syn/page.tsx:1:1]",
      "1 | export default function P(){ return <main>oops</main }",
      ":                                                      ^",
      "`----",
      "Caused by:",
      "Syntax Error",
      "Import trace for requested module:",
      "./src/app/syn/page.tsx",
    ];

    test("a file that does not compile, printed three times for one request, counts once", () => {
      const out = errorsIn([...syntax, ...syntax, ...syntax, "GET /syn 500 in 3006ms"], 50);
      expect(out[0]).toBe("⨯ ./src/app/syn/page.tsx");
      expect(out.join("\n")).toContain("Expected '>'");
      expect(out.filter((l) => l === "⨯ ./src/app/syn/page.tsx").length).toBe(1);
      expect(out.length).toBeLessThanOrEqual(5);
    });

    test("a page that throws while rendering, with the frame in the site's own code", () => {
      const out = errorsIn([
        "⨯ Error: boom in render",
        "at P (src/app/boom/page.tsx:1:36)",
        '> 1 | export default function P(){ throw new Error("boom in render"); }',
        "|                                    ^",
        "2 | {",
        "digest: '1964318744'",
        "GET /boom 500 in 736ms",
      ]);
      expect(out[0]).toBe("⨯ Error: boom in render");
      expect(out).toContain("at P (src/app/boom/page.tsx:1:36)");
      expect(out).not.toContain("GET /boom 500 in 736ms");
    });

    test("a TypeError, an unresolved import and a hook in a server component are errors", () => {
      expect(
        errorsIn(["⨯ TypeError: Cannot read properties of undefined (reading 'y')"]).length,
      ).toBe(1);
      expect(
        errorsIn([
          "⨯ ./src/app/missing/page.tsx:1:1",
          "Module not found: Can't resolve '../../nope'",
        ]).length,
      ).toBe(2);
      const hook = errorsIn([
        "⨯ ./src/app/hook/page.tsx",
        "Error:   x You're importing a component that needs `useState`. This React Hook only works in a Client Component.",
      ]);
      expect(hook.join("\n")).toContain("needs `useState`");
    });

    test("starting up, compiling, a 404 and a warning are not errors", () => {
      expect(
        errorsIn([
          "▲ Next.js 15.5.29",
          "✓ Ready in 2s",
          "○ Compiling / ...",
          "✓ Compiled / in 4s (621 modules)",
          "GET / 200 in 4475ms",
          "○ Compiling /_not-found ...",
          "GET /nope 404 in 878ms",
          "⚠ Warning: Next.js inferred your workspace root, but it may not be correct.",
        ]),
      ).toEqual([]);
    });
  });
});
