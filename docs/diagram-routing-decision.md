# Connector routing: a spike, and a decision

Date: 2026-11-26. Status: measured, **not shipped**. Harness: `docs/spikes/routing/` (throwaway; its imports use absolute paths
into this repo, so adjust them to re-run).

The canvas draws every connection as a right-angle line from the source's right side to the target's left side. Two things
go wrong on a real diagram: a line can run **through a component that is not one of its ends**, and connections that leave
or reach the same component **share a line**, so their labels stack ("link" three times in a column). Is routing worth it?

## What was measured

Our own Tidy layout (dagre) of two graphs, each connection routed three ways, counting node crossings (a line through a
component that is neither of its ends), bends, and shared-trunk overlaps (two connections lying on the same line for more
than a pixel).

| | Orders sample (8 components, 8 connections) | Generated (40 components, 51 connections) |
| --- | --- | --- |
| **Current** right-angle connector | 2 crossings, 16 bends, 7 overlaps | 22 crossings, 102 bends, 160 overlaps |
| **Staggered** (same connector, trunks spread by rank) | 2 crossings, 16 bends, 8 overlaps | 22 crossings, 102 bends, 72 overlaps |
| **libavoid**, orthogonal (`libavoid-js` 0.5.0, WebAssembly) | **0** crossings, 10 bends, 5 overlaps, **7 ms** | **0** crossings, 106 bends, 55 overlaps, **about 570 ms** |

- libavoid removes every node crossing, and halves the bends on the real sample. On the big graph it leaves bends the same and
  cuts overlaps by about two thirds.
- Staggering the trunks (the cheap idea) does **not** help the real sample and never touches crossings: not worth building.
- The 40-component time is for routing everything at once on the main thread (it blocks the page for over half a second).
  libavoid can re-route incrementally when one shape moves (`moveShape`), which would be much cheaper; **I did not measure
  that**.

**A trap found on the way:** libavoid pins are *exclusive* by default (one connector per pin), so a component with several
outgoing connections silently loses all but one ("can't connect to shape N since it has no pins with class id 1"). Pins need
`setExclusive(false)`. My first run, without it, showed libavoid *worse* than the baseline (94 crossings); it was wrong, not
the library. Any integration must handle this.

## Decision

**Do not ship it yet. Keep the right-angle connector plus Tidy.** Build libavoid routing only when these are settled:

1. **Licence.** `libavoid-js` is **LGPL-2.1-or-later** (libavoid is from Adaptagrams). A SaaS that serves the WebAssembly to
   browsers is distributing it; the obligations (notices, letting a recipient replace the library, source for the library
   itself) need a lawyer's reading. Serving it as a separate, replaceable `.wasm` file is the
   usual way to keep the app itself out of LGPL's reach, but that is a legal question, not mine to answer. The `.wasm` is 476 KB on disk.
2. **Performance.** Route in a Web Worker and incrementally, and measure it on a 40 to 100 component graph in a real browser.
3. **Integration cost.** A custom React Flow edge that draws the returned polyline, places its label, and keeps the arrowhead;
   pins on every handle; re-routing on drag, on Tidy and when a group or VPC area moves. None of this exists.
4. **Maintenance.** One maintainer, version 0.5.0, last published 2026-11-26 (today, so active); check its release rhythm over time before depending on it.

Until then the stacked labels remain a known blemish; Tidy (which lays components out so lines rarely have to cross them) is
the mitigation we have.

## What was not verified

- Rendering libavoid's routes in the browser (only the numbers were computed, in Bun).
- Incremental re-routing speed, Worker behaviour, and the WebAssembly's size on the wire (476 KB on disk, before compression).
- Dense graphs beyond 40 components, and graphs with groups and areas (they are not obstacles in this harness).
- Anything about the licence beyond reading the package's declared one.
