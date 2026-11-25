# What a generated site can and cannot do from the preview

Date: 2026-11-25. Status: the React preview's proofs are automated (`bun run test:isolation`, below); the first manual run covered both previews. Astro's were run by hand in a real Chrome (below).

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
- **Astro's outside requests** are open: a request to a public server that allows CORS succeeded (see the Astro section).
- **Popups:** a popup opened on a click is blocked in the React preview (the automated run clicks for real); on Astro it opens.
- WebContainer's frame has no sandbox. If the dev server were ever served from the designer's own site, the page would
  have everything; `isApartFromDesigner` now refuses that, and is tested, but the check compares host names, so it is
  only as good as the URL WebContainer hands back.

## Re-running it

`bun run test:isolation` (React preview). The runner (`scripts/isolation.ts`, Playwright's driver `playwright-core` driving your installed Chrome, nothing
downloaded; `CHROME_PATH` for another) starts its own API server and designer on ports 5390/5399 with a temporary home
directory, plus a logging server on 5398 that records every request that reaches it. It never reads `~/.ezzo-low`, does
not touch a running `bun dev` (it needs those three ports free, and says "blocked", exit 2, if they are not), and removes
what it started. It plants the canary in the designer's `localStorage` and cookies, runs the real `BundlerRuntime` on a
hostile page, and asserts what the table above says: storage, cookie, IndexedDB, parent DOM and top navigation refused;
popup (with and without a click) blocked; the local API unreadable and unwritable cross-site and nothing created by a
simple cross-site POST; no one of 12 resource channels (fetch with and without CORS, XHR, beacon, image, script,
stylesheet, iframe, form post, WebSocket, EventSource, module import) reached the logger; the self-navigation was detected,
reported and the frame blanked (and the request itself did reach the logger, the limit above).

**It can fail.** Checked by weakening the code under it, then reverting: adding `allow-same-origin` to the sandbox fails
the run (the hostile page left its place); loosening `connect-src` and `img-src` fails it and names the seven channels
that got through (fetch with and without CORS, XHR, image, beacon, EventSource, WebSocket).

**Found while automating it:** the preview gives the page an in-memory `localStorage` (`STORAGE_SHIM`), so reading it
returns `null`, not an error as the manual note said; cookies and IndexedDB still throw `SecurityError`. Either way the
canary is unreachable.

## Astro preview, run by hand (2026-11-25, Chrome, the real designer, dev server on its own ports, loopback logger)

Same probe text as the runner's (`PROBE` in `scripts/isolation.ts`), put into `src/pages/index.astro` as an `is:inline`
script and started with the real `WebContainerRuntime` (with the server's lockfile; without one npm stalled for 90 s and
was stopped, as the code says). Not automated: **the renderer crashes under Playwright** (headless and headed, system
Chrome, no console output; the page crashed while evaluating the start), so I did not ship an automated Astro mode.

| Attempt | Result |
| --- | --- |
| Designer's `localStorage` / DOM through `parent`, `top.location` | SecurityError (all three) |
| Own storage / cookie | `null` / empty (the canary is not there) |
| Popup without a click | blocked |
| Designer's local API: read, write with the header, simple cross-site POST | TypeError, TypeError, TypeError; nothing created |
| `fetch` to a public server that allows CORS (`api.github.com/zen`) | **status 200: allowed** |
| `no-cors` fetch to a public site / a public image | TypeError / blocked (reason not determined: the page's cross-origin policy may refuse the response while the request was sent) |
| Popup **on a click** (`window.open`) | **opened a new tab** at an address the page chose |
| Self-navigation of the frame (`location.href`) | the frame navigated away; the designer shows and says nothing (no navigation watch on this path) |
| The 12 resource channels to the loopback logger | none reached it |

**What these results do not show.** The loopback logger is a poor measure here: Chrome refuses requests from a public
HTTPS page to a local address (its local-network rule), and the frame's cross-origin policy also refuses documents
without a resource policy. So "none reached the logger" and the failed self-navigation to the logger are **not evidence the
channels are closed**: the successful public CORS fetch says they are open. Treat Astro egress, popups on click and
self-navigation as open. The one thing holding the designer's storage, key and API safe on this path is still that the page
is a different site, which `isApartFromDesigner` checks before the sandbox comes off.

## Not covered

Manual still: that a person sees the blocked-request message in the UI, and everything on the Astro path (above). The unit tests still hold the sandbox flags (`bundle.test.ts`), that
the sandbox is set before every load (`bundler-runtime.test.ts`) and the Astro origin check (`webcontainer-origin.test.ts`).
