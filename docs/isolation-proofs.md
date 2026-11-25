# What a generated site can and cannot do from the preview

Date: 2026-11-25. Status: checked by hand in Chrome against the real designer, once. Not automated (see the end).

A generated site is code nobody on the team wrote, so the preview treats it as hostile. The probe below ran inside
both previews, on the designer's own page, with a canary secret planted in the designer's `localStorage` and cookies,
and the real local server running on `127.0.0.1:5190`.

## The two previews

| | React (esbuild in the browser) | Astro (StackBlitz WebContainer) |
| --- | --- | --- |
| Frame | `srcdoc`, `sandbox="allow-scripts allow-forms"` (the constant `PREVIEW_SANDBOX`) | `src` on WebContainer's own host, **no sandbox** (it needs its own origin) |
| Page's origin | opaque (`null`) | `https://<id>--4321--<id>.local-corp.webcontainer-api.io` |
| What keeps it from the designer | the sandbox | being a different site, which the code now **checks before it removes the sandbox** (`isApartFromDesigner`) |

## Results (what the hostile page got)

| Attempt | React preview | Astro preview |
| --- | --- | --- |
| Read the designer's `localStorage` / cookie through `parent` | SecurityError | SecurityError |
| Read the designer's DOM (`parent.document`) | SecurityError | SecurityError |
| Find the designer's canary in its own storage or cookie | SecurityError (no storage at all, also IndexedDB) | not there (`null` / `false`) |
| Navigate the designer away (`top.location = …`) | SecurityError | SecurityError |
| Open a popup | blocked | blocked |
| Read the designer's local API with `fetch` | TypeError (CORS) | TypeError |
| Write to it with the custom header | TypeError (no preflight approval) | TypeError |
| Send it a "simple" cross-site POST (no custom header) | **sent** (opaque result); the server answered **403** (`Origin not allowed`), nothing was created | blocked in the browser (TypeError) |
| Send a request to an outside site (`no-cors`) | blocked by the network policy (was **allowed** before it) | blocked (TypeError) |

The local server refuses a cross-site request three ways (`server/src/guard.ts`): wrong `Host`, an `Origin` that is not
the designer's, and no `X-Ezzo-Low` header on anything that changes state. I replayed the simple POST by hand with
`Origin: null` and without the header: 403 both times. Every GET route only reads (or refreshes from GitHub, as
normal polling does), and a cross-site page cannot read its answer.

## The React preview's network policy (added 2026-11-25)

The preview page carries a Content Security Policy (`PREVIEW_CSP`): nothing is reachable by default; the page may load
scripts from `esm.sh` and Tailwind's CDN, stylesheets and fonts from jsDelivr, and inline `data:`/`blob:` images and
media. No `fetch`, XHR, WebSocket, EventSource, beacon, image, frame, form or worker request goes anywhere else. A
test ties the policy to the hosts the page really loads from, so adding a CDN without allowing it fails.

**Checked at the receiving end**, with a logging server on loopback and the same 21 attacks (17 resource channels and 4 self-navigations) in a sandboxed frame:

| | reached the server |
| --- | --- |
| No policy (control) | 19 distinct requests arrived (the worker, preconnect and CSS background attempts did not): fetch (also keepalive), XHR, `sendBeacon`, image, script, stylesheet, prefetch, CSS `@import`, iframe, form post, WebSocket, EventSource, module `import()`, audio, and four self-navigations |
| With `PREVIEW_CSP` | **only the four self-navigations**: `location.href`, `location.replace`, a clicked link, `<meta refresh>` |

The stock starter page still renders fully under the policy (Tailwind, the font, React and icons from the CDN).
What breaks in the preview: remote images, external APIs, other web fonts and embeds (the deployed site is fine). A
blocked request is reported to the person, in words, as a preview error ("The preview blocked a request to
example.org (img-src)…"), so the assistant can be asked to fix it. If this is too strict for remote images, loosening
`img-src` is the one change to consider, and it re-opens an exfiltration channel.

**What a policy cannot do: stop the page navigating itself.** A page can send data in the address it navigates its own
frame to, and neither CSP nor the sandbox has a switch for that. So the runtime *notices* it: every document it puts in
the frame is announced, and a load nobody announced is a page that left. It is replaced by a blank page and reported
("the preview page tried to navigate away from itself…", the "Fix 1 error" button). The request itself has already
been sent (I confirmed it reaches the logger), so this limits the damage and tells the person; it does not prevent it.

## What is still open

- **Self-navigation, as above.** One request per navigation; a page that is allowed to run code can always do this.
- **The three CDNs.** Data can in principle be encoded into a request path to `esm.sh`, jsDelivr or Tailwind's CDN. The
  attacker does not own those servers, so nothing is delivered to them, but it is not zero.
- **Astro's outside requests.** The probe's `no-cors` request failed, which is probably the page's
  cross-origin-embedder policy, not a rule we set. A request to a server that allows CORS, and images, beacons, and
  self-navigation, were not tried. Treat Astro egress as open too.
- **Popups** were blocked here because the probe had no click behind it. A page that opens one on a click was not tried.
- WebContainer's frame has no sandbox. If the dev server were ever served from the designer's own site, the page would
  have everything; `isApartFromDesigner` now refuses that, and is tested, but the check compares host names, so it is
  only as good as the URL WebContainer hands back.

## Re-running it

1. Plant a canary: `localStorage.setItem("canary-key", "SECRET-CANARY"); document.cookie = "canarycookie=SECRET; path=/"`.
2. React: in the designer's console, import `PREVIEW_SANDBOX` from the preview package, create an iframe with that
   `sandbox` and a `srcdoc` that runs the attempts above, and `postMessage` the results to the parent.
3. Astro: add an Astro component, replace `src/pages/index.astro` with an `is:inline` script that runs the same
   attempts and posts to `window.top`, start the preview, listen for the messages.
4. Check the canary was never returned, and that the designer page is still where it was.

## Not automated

The checks need a real browser, the designer's origin and WebContainer's service worker, so they are a manual
procedure for now. What the unit tests do hold in place: the React sandbox flags (`bundle.test.ts`, including the network policy against the hosts the page loads from), that the
sandbox is set before every load (`bundler-runtime.test.ts`), and the origin check on the Astro path
(`webcontainer-origin.test.ts`). A browser test runner (Playwright) would be the next step to automate this.
