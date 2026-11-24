# Connection discovery in the canvas

Date: 2026-11-24. Status: brief, not built. Written with the impeccable `shape` flow, reviewed by three seats
(Claude, Codex `gpt-6-luna`, Agy `Gemini 3.8 Flash (Medium)`) through OMC's team skill, read-only.

## The problem

A person added a Bucket and could not link it to the API. In SST an API's routes go to functions, so
`Api -> Bucket` is not valid; the way is `Api -> Function` (a route) and `Function -> Bucket` (a link). Nothing
in the canvas said so. The canvas has the rules (`connectionRule`, `connectionHint`) but shows none of them
until after a wrong drop, and then only as a toast.

## Brief

- **Job and audience:** someone building a system on the canvas, in the middle of a task (mode: Operate).
  They know what they want ("the API should save files"), not SST's wiring vocabulary.
- **Outcome:** they can see what is connectable before they commit, understand what a connection means, and
  never reach a dead end: a refused connection turns into a next step.
- **Direction:** the canvas answers three questions at three moments, with no tour, legend or colour code.
  *While dragging*: which targets work, and what kind of connection each would make. *After a refused drop*:
  one click to do the sensible thing. *Without a mouse or before dragging*: the inspector says what this
  component can connect to and what it still needs.
- **Boundaries:** plain CSS, the designer's existing look; no new modal; the code sync and `connectionRule`
  stay the single source of truth (no second copy of the rules in the UI).

## What the three seats agreed on

1. **Highlight during a drag** (all three). On drag start, mark each node that the rules allow as a target and
   dim the rest; show the kind that would be made ("route", "link", "subscribe") at the target. One pure
   assessment per drag start, not per pointer move.
2. **Turn the dead end into an action** (all three). When the refusal has a detour through a Function, the
   message gets a button "Connect through a new Function": one change that adds the Function and both edges
   (route and link), undoable as one step.
3. **Say it in the inspector** (all three). A selected component lists what it can connect to ("Link to: tables,
   buckets, queues. Route to: Function.") and what it needs, in the same words the edges use. This also gives
   keyboard and screen-reader users a path: a "Connect to…" list on the selected node.
4. **Custom code is "unknown"** (Claude, Codex). `isLinkable` assumes custom code can be linked; highlight it
   softly, not as a sure thing.
5. **Cut** (all three): a first-run tour, a legend panel, a colour per resource type, animated lines, tooltips
   everywhere.

Single-seat ideas worth keeping for later: drop a drag on empty canvas to open a short list of only the valid
components (Agy; the Unreal Blueprints move); a "compatible with the selection" filter above the palette
(Claude, Agy); warn before a new connection replaces an existing single-valued one (Codex).

## One disagreement, and the call

Agy would use React Flow's `isValidConnection`; Claude warns that when it returns false React Flow never calls
`onConnect`, so the explaining hint would stop appearing. **Decision:** do not use `isValidConnection` to
block. Style from our own assessment and keep the drop handler, so a wrong drop still explains itself. (Seen
in the typings: `isValidConnection`, `onConnectStart/End`, `connectionLineComponent` with a valid/invalid
status and handle state classes exist in the installed React Flow 13.0.1; the "never calls onConnect" behaviour
is from the Claude seat's reading, not yet tried here.)

## Built so far (steps 1 to 3, 2026-11-24)

Checked in Chrome on a throwaway stack, with the real mouse events: dragging from an API marks the Function
`route` and the Bucket and a table `via a Function`, nothing is marked on the dragged node itself, and the
selection ring is hidden while dragging so it is not mistaken for a valid target. Dropping on the Bucket shows
the explanation with a button, "Connect through a new Function"; one click adds `BucketFunction`, the route
`GET /bucket` and the link, updates the code, and saves a restore point, so "Undo" in the assistant panel
takes the whole change back (5 components to 4, 0 connections). 494 tests pass. Known limit: placement is
the free spot nearest the midpoint, so in a crowded column a line can cross another component.

## Build order (small steps, each shippable)

1. **A pure assessment**: `assessConnection(graph, from, to)` returns `{ rule, hint, unknown, replaces }`, built on
   `connectionRule`/`connectionHint`; tests for every kind of rule (link, route, subscribe, schedule, url, ref,
   custom code, replacement).
2. **Drag highlighting**: `onConnectStart` stores the source; nodes get `can` / `cannot` / `unknown`; handle ring
   and dim in CSS; the kind shown on the hovered target.
3. **Refusal with an action**: the detour button; one `applyCanvas` so undo is one step; place the new Function
   between the two nodes, never on top of another; the message stays until dismissed or the next action; give
   it `role="status"`.
4. **Inspector section** "Can connect to / Needs", plus the keyboard "Connect to…" list with live announcements.
5. **Palette filter** "Compatible with selection".
6. **Drag to empty canvas** quick picker.

## Not verified

React Flow's exact callbacks and keyboard behaviour in 13.0.1; the cost on 100 nodes (one rule lookup per node per
drag start, not measured); whether the catalog's rules match SST for every component; screen-reader output.
