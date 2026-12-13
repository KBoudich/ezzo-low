/**
 * Which lines of a dev server's output are errors in the site, so the assistant can read them and the
 * self-heal can act on them. The patterns come from what Vite (React Router, Astro), Astro and Next.js really print:
 * - `[vite] Internal server error: …` and `[vite] (ssr) Error when evaluating …`: a file that does not compile
 *   or an import that does not resolve (the whole app then answers 500);
 * - `[ERROR] …` (Astro) and a bare `TypeError: …` (a page that throws while rendering);
 * - `⨯ ./src/app/x/page.tsx` (Next.js: a file that does not compile, an import that does not resolve, a hook in
 *   a server component) and `⨯ TypeError: …` (a page that throws while rendering, followed by the one stack
 *   frame in the site's own code);
 * - TanStack Start: `Error in renderToReadableStream: ReferenceError: …` (a page that throws while rendering) and
 *   `Error [SyntaxError]: …` (a route file that does not compile, after the route generator's own `Error: …`);
 * - a missing page is not one: `No route matches URL` (React Router) and Next's plain `GET /x 404` line are
 *   somebody opening a URL the site does not have; warnings (`⚠ …`) are not errors.
 * A syntax error in an Astro page is not printed by its dev server at all (only the browser shows it), so
 * that one is not seen here.
 */

/** The lines after an error's first line that belong to it: the file and place, the message, the code frame. */
const DETAIL_LINES = 3;
/** The same error is printed again for every request the page makes; within this window it counts once. */
const REPEAT_MS = 3000;

const HEADLINE = [
  /\[vite\].*\b[Ee]rror\b/,
  /\[ERROR\]/,
  /^(?:[A-Z]\w*)?Error: /,
  /^⨯ /,
  /^Error in renderTo\w+: /,
  /^(?:[A-Z]\w*)?Error \[\w+\]: /,
];
const NOT_A_BUG = /No route matches URL|^ErrorResponseImpl\b/;
const STACK_FRAME = /^at /;
/** Next prints the frame in the site's own code with a relative path, and nothing else of the stack: it is the useful one. */
const SITE_FRAME = /^at .*\((?:\.\/)?src\//;
/** A new log line of its own, so the previous error is over: `8:58:33 PM [vite] …` or `20:59:35 [200] …`. */
const NEW_LOG_LINE = /^\d{1,2}:\d{2}:\d{2}(\s?[AP]M)?\s/;

export class DevErrorFilter {
  private detail = 0;
  private recent = new Map<string, number>();

  /** Whether this line is part of an error. Lines come one at a time, trimmed and without colour codes. */
  feed(line: string, now: number = Date.now()): boolean {
    if (NOT_A_BUG.test(line)) {
      this.detail = 0;
      return false;
    }
    if (HEADLINE.some((re) => re.test(line))) {
      // Next prints one error three times for a request, with other headlines between, so every recent one is kept.
      const seen = this.recent.get(line);
      const repeat = seen !== undefined && now - seen < REPEAT_MS;
      this.recent.set(line, now);
      for (const [l, at] of this.recent) if (now - at >= REPEAT_MS) this.recent.delete(l);
      this.detail = repeat ? 0 : DETAIL_LINES;
      return !repeat;
    }
    if (
      this.detail > 0 &&
      (SITE_FRAME.test(line) || !STACK_FRAME.test(line)) &&
      !NEW_LOG_LINE.test(line)
    ) {
      this.detail--;
      return true;
    }
    this.detail = 0;
    return false;
  }
}
