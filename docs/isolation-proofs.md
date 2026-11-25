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
| Send a request to an outside site (`no-cors`) | **allowed** (opaque) | blocked (TypeError) |

The local server refuses a cross-site request three ways (`server/src/guard.ts`): wrong `Host`, an `Origin` that is not
the designer's, and no `X-Ezzo-Low` header on anything that changes state. I replayed the simple POST by hand with
`Origin: null` and without the header: 403 both times. Every GET route only reads (or refreshes from GitHub, as
normal polling does), and a cross-site page cannot read its answer.

## What is still open

- **Outbound network from the React preview.** A page can send requests to any site. It holds no secret, so the cost is
  that a generated page can phone home with whatever the person typed into it, or load anything. A Content Security
  Policy on the `srcdoc` (`connect-src` limited to the site's own API) would close it, but the CDN packages the
  bundler loads need allowing too. Not done.
- **Astro's outside requests.** The probe's `no-cors` request failed, which is probably the page's
  cross-origin-embedder policy, not a rule we set. A request to a server that allows CORS, and images or beacons,
  were not tried. Treat Astro egress as open too.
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
procedure for now. What the unit tests do hold in place: the React sandbox flags (`bundle.test.ts`), that the
sandbox is set before every load (`bundler-runtime.test.ts`), and the origin check on the Astro path
(`webcontainer-origin.test.ts`). A browser test runner (Playwright) would be the next step to automate this.
