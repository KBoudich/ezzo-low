/**
 * Which lines of a dev server's output are errors in the site, so the assistant can read them and the
 * self-heal can act on them. The patterns come from what Vite (React Router, Astro) and Astro really print:
 * - `[vite] Internal server error: …` and `[vite] (ssr) Error when evaluating …`: a file that does not compile
 *   or an import that does not resolve (the whole app then answers 500);
 * - `[ERROR] …` (Astro) and a bare `TypeError: …` (a page that throws while rendering);
 * - a missing page is not one: `No route matches URL` is somebody opening a URL the site does not have.
 * A syntax error in an Astro page is not printed by its dev server at all (only the browser shows it), so
 * that one is not seen here.
 */

/** The lines after an error's first line that belong to it: the file and place, the message, the code frame. */
const DETAIL_LINES = 3;
/** The same error is printed again for every request the page makes; within this window it counts once. */
const REPEAT_MS = 3000;

const HEADLINE = [/\[vite\].*\b[Ee]rror\b/, /\[ERROR\]/, /^(?:[A-Z]\w*)?Error: /];
const NOT_A_BUG = /No route matches URL|^ErrorResponseImpl\b/;
const STACK_FRAME = /^at /;
/** A new log line of its own, so the previous error is over: `8:58:33 PM [vite] …` or `20:59:35 [200] …`. */
const NEW_LOG_LINE = /^\d{1,2}:\d{2}:\d{2}(\s?[AP]M)?\s/;

export class DevErrorFilter {
  private detail = 0;
  private lastHead = "";
  private lastAt = 0;

  /** Whether this line is part of an error. Lines come one at a time, trimmed and without colour codes. */
  feed(line: string, now: number = Date.now()): boolean {
    if (NOT_A_BUG.test(line)) {
      this.detail = 0;
      return false;
    }
    if (HEADLINE.some((re) => re.test(line))) {
      const repeat = line === this.lastHead && now - this.lastAt < REPEAT_MS;
      this.lastHead = line;
      this.lastAt = now;
      this.detail = repeat ? 0 : DETAIL_LINES;
      return !repeat;
    }
    if (this.detail > 0 && !STACK_FRAME.test(line) && !NEW_LOG_LINE.test(line)) {
      this.detail--;
      return true;
    }
    this.detail = 0;
    return false;
  }
}
