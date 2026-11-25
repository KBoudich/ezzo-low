# Preview runtime for the SaaS: decision after a spike

Date: 2026-11-25. Follows `docs/preview-runtime-research.md` (desk research). This is what happened when the two MIT
candidates were actually run. One run each, on one Intel Mac, Chrome 158, one home network, public WISP relays. Treat
every number as one sample, not a benchmark. The throwaway harness is in `docs/spikes/preview-runtime/` (not a package,
nothing shipped, no dependency added to the product).

The test: the Astro starter (`@ezzo-low/templates` `astro`: Astro 5.18.2, `astro-sst`, one font package, a 196 KB
`package-lock.json` with 380 resolved entries), installed with its lockfile and started with `astro dev`.

## Recommendation

1. **Do not move the SaaS to either candidate now.** Neither is ready to carry Astro previews for paying users.
2. **React-Vite stays the default for new sites**: it previews in the browser with esbuild-wasm (MIT), free, in about a
   second, and its isolation is now tested (`bun run test:isolation`).
3. **For Astro (and any site that needs a real dev server) in the SaaS, use a remote sandbox per preview** (paid per use,
   no WebContainer licence), or the existing cloud preview in the person's own AWS account. WebContainer stays for local use
   (allowed: not a production commercial deployment) and is a contract to buy if it is used in the SaaS.
4. **Keep unkernel as the one open candidate to revisit.** It is the only one that ran an Astro dev server. Revisit when its
   blockers below are solved: our own WISP relay, a way to show the guest's page in a frame, and the GPL question.
5. **Rule Wasmer out for Astro today**: Astro's bundler does not run on its platform.

This rests on the measurements below. It is not a claim that unkernel cannot work, only that nothing here shows it can
carry a paid product yet.

## What was run

| | unkernel `0.2.0-261125-cec0a49` | Wasmer SDK `0.19.1` + `wasmer/edgejs@0.2.0` | WebContainer (reference, same machine, this session) |
| --- | --- | --- | --- |
| Boot | **517 ms** to a base shell (cold, includes compiling the kernel); **169 ms** to Alpine 3.24 (aarch64) on the second load | SDK import 0.75–1.0 s; sandbox with the Edge.js package **1.7 s** (package cached by an earlier attempt; the first download was not timed) | not re-timed |
| Node | v26.13.1, installed on first use by the shell from Alpine's repositories | v24.13.2-pre, in about 1 s | built in |
| Package manager | npm 11.20.0 (installed on first use, 8 s) | `npm` **is pnpm** 10.34.5 (npm's flags such as `--no-audit` are refused); 12.6 s on first run | npm |
| Install of the Astro starter, with the lockfile | attempt 1, **no lockfile**: no completion and almost no network progress after 2 minutes (stopped); attempt 2, lockfile, default settings: **failed with `ETIMEDOUT` after 156 s**, 0 packages; attempt 3, lockfile with `--maxsockets=3 --fetch-timeout=300000 --fetch-retries=6`: **done in 131 s**, 247 top-level packages | `pnpm install` finished in **175.7 s**, exit 0 (the npm lockfile was converted by pnpm, so this was not an npm-lockfile install) | about 8 s with the server's lockfile (283 packages, earlier note) |
| `astro dev` | **ran**: "astro v5.18.2 ready in 9480 ms"; the page fetched from inside the guest returned **HTTP 200, 10,564 bytes**; 124 s from the start command to the first successful fetch (cold Node start included) | **did not run** (below) | about 35 s from start to a rendering page (this session's isolation run) |
| Page shown in the designer's frame | **not done**: the page was fetched inside the guest only; no way to expose a guest port to the browser was found in the README (the stats show a vsock; not investigated) | **not reached**: `ports.expose()` defaults to a third-party host (`default.local.wasmer.site`); no listener ever came up | yes |
| Network | needs a WISP relay for any outside traffic; the default public relays were used | needs a WISP URL too; a public relay was used. Also downloads its packages from Wasmer's registry at run time | WebContainer's own |
| Needs | cross-origin isolation (met); a browser with JSPI (Chrome 158 here) | cross-origin isolation (met) | cross-origin isolation |

**Why Wasmer did not run Astro.** `node astro.js dev` exits with code 0 and prints nothing. Importing Astro's dev module
shows why: "Your current platform "wasi" and architecture "wasm32" combination is not yet supported by the native Rollup
build. Please use the WASM build "@rollup/wasm-node" instead." Astro's bundler (Vite and Rollup, and esbuild as well) ships
native binaries. A package override to the WASM builds is the documented workaround; it was **not tried** (a reinstall is
three minutes and esbuild would need the same).

**What the unkernel result does and does not show.** A real Linux guest runs Astro's native binaries as they are, which is
why it worked where Wasmer did not. But the whole path is slow (install 131 s plus start about 2 minutes, cold), and the
install depended on settings found by trial: the same lockfile failed with `ETIMEDOUT` on defaults and succeeded with fewer
sockets and long timeouts, over a public relay we do not control. The Astro page was proved by fetching it from inside the
guest, not by seeing it render.

## Not tested

- **Nodepod, Nodebox/Sandpack, BrowserPod, OpenWebContainer** (the other rows in the research note): NOT TESTED. The task was
  the two MIT candidates, time-boxed. Their licence rows are desk research from their own pages, not run.
- **Memory and CPU use**, a second boot in one tab, several previews at once, a phone: not measured for either candidate.
- **Wasmer with the WASM overrides**, and **Wasmer's own relay**: not tried.
- **A relay of our own** for either (the public ones are third parties that see connection metadata, and were slow or
  unreliable here): not built, so install times above are an upper-ish bound only for these relays.

## Licence position (read from the packages; not legal advice)

- **unkernel**: `package.json` says `MIT AND GPL-2.0-only`. The SDK is MIT; the kernel it ships (`unkernel.wasm`) is GPL-2.0.
  A SaaS that serves that file to browsers is distributing a GPL-2.0 component, so the source-offer obligations for the kernel
  need a lawyer's reading before this is used commercially. The Alpine image has its own packages' licences. The distro image
  is not in the npm package: it is a separate 4 MB download from the project's GitHub release (checked by SHA-256 by the
  SDK's helper, which only runs in Node); in a browser we would host it ourselves.
- **Wasmer SDK**: the research note said MIT; the file is a **modified MIT**: if the product has more than 1 million monthly
  active users or more than 1 million US dollars in monthly revenue, the UI must display "Wasmer" prominently. Not a barrier
  now; a condition to remember. The licence of the `wasmer/edgejs` package itself was **not checked**.
- **WebContainer**: unchanged from the research note. Fine for local use; a paid licence for production commercial use.

## What remains unknown

1. Whether a guest's dev server can be shown in a frame under unkernel (a host-to-guest HTTP bridge: vsock, or a service
   worker as WebContainer and Wasmer do). This decides whether unkernel is usable at all, so it is the first thing to check.
2. Whether a relay of our own makes unkernel's install fast and reliable, and what it costs to run (it carries every
   preview's npm traffic).
3. Whether Wasmer with the WASM overrides can run Astro, and how it does with a plain Vite or React project.
4. Warm-start time (installed packages cached in the browser) for either candidate. The cold numbers above would not do for
   a "preview as you type" experience.
5. The GPL question for the kernel, and the `wasmer/edgejs` licence.

## Reproducing

`docs/spikes/preview-runtime/README.md`. The measurements were taken by driving the pages from Chrome's console; the
numbers come from `date` inside the guest and `performance.now()` in the page.
