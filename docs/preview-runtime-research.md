# In-browser preview runtime: WebContainer and free alternatives

Date: 2026-11-20. Status: research done, nothing switched yet. **Superseded for the decision by `docs/preview-runtime-decision.md` (2026-11-25), which records what happened when the two MIT candidates were run.**

ezzo-low previews a React-Vite site with its own bundler (esbuild-wasm, MIT): no Node, no install, instant.
An Astro site needs a real dev server, which today runs in StackBlitz's WebContainer. This note asks whether
that can stay once ezzo-low is sold as a SaaS, and what free alternatives exist.

## WebContainer's licence

StackBlitz's commercial-use page: "Licensing is required for production usage of the API in a commercial,
for-profit setting. (Prototypes or POCs do not require a commercial license.)"
(https://webcontainers.io/enterprise). bolt.diy's README says the same: the code is MIT, the WebContainer API
it uses has its own commercial terms. So WebContainer is fine for local use and development, and is a paid
contract for the SaaS.

## Alternatives found (GitHub and web, via Tavily)

| Runtime | Licence | How it runs Node | Network for npm | Fit for the SaaS |
| --- | --- | --- | --- | --- |
| **Wasmer SDK** (`@wasmer/sdk`, wasmerio/wasmer-sdk) | "MIT" per the Wasmer blog (2026-09-01); the package file is a **modified MIT** with an attribution condition above 1M monthly users or $1M monthly revenue (checked 2026-11-25) | Node-compatible runtime (Edge.js) on WASIX in WebAssembly | Outbound sockets over a WISP relay (Wasmer runs one; we would host our own) | Spiked: **Astro did not run** (native Rollup unsupported on wasi). See the decision doc. |
| **unkernel** (pithings/unkernel) | MIT SDK, "no closed engine or license key" | A real Linux kernel compiled to WebAssembly, running distribution Node and npm | WISP proxy in the browser | Spiked: **Astro dev server ran**, slowly (install 131 s, cold start about 2 min), GPL-2.0 kernel component. See the decision doc. |
| Nodepod (R1ck404/Nodepod, `@r1ck404/nodepod`) | **MIT + Commons Clause** (source-available) | Node APIs re-implemented on the browser's engine | Through its own layer | Not usable as-is: Commons Clause forbids selling a product whose value comes substantially from it. |
| Nodebox / Sandpack (CodeSandbox) | Free for commercial use **except** the Next.js, Vite, Astro and Node templates | Node APIs re-implemented | CodeSandbox CDN | Not usable for Astro commercially. |
| BrowserPod (Leaning Technologies) | Commercial, about $0.01 per compute hour | Node v22 compiled to WebAssembly | Built in | Paid, like WebContainer. |
| OpenWebContainer (thecodacus) | MIT | QuickJS engine | Not yet (npm on its roadmap) | Too early. |

Not in the browser: a remote sandbox per preview (E2B, Daytona, Cloudflare/Vercel sandboxes) is the usual
SaaS answer, paid per use; on a person's own machine, the local ezzo-low server could run the dev server.

## What we already learned about WebContainer (2026-11-20)

- npm in WebContainer must download each package's registry metadata first; Astro's is 4.6 MB and that request
  stalled. A lockfile made by the local server removes it: 283 packages in 8 s.
- A second boot after teardown hangs; booting once per tab works.

The lockfile approach carries over to any runtime that runs npm.

## Recommendation

1. Keep WebContainer for local use now (allowed: not a production commercial deployment).
2. Spike the two MIT candidates, time-boxed: in a page served by the designer, install the url-shortening site
   with its lockfile and run `astro dev`; record boot time, install time, whether the page renders, and what
   relay the network needs. Wasmer SDK first (most active, documented Node support), then unkernel.
3. If neither runs Astro well: for the SaaS, previews of server-rendered sites move to a remote sandbox (paid
   per use, but no licence), and React-Vite stays the default for new sites because it previews free and
   instantly in the browser.
