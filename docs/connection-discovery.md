# Connection discovery in the canvas

Date: 2026-11-24. Status: brief; steps 1 to 6 built (see below). Written with the impeccable `shape` flow, reviewed by three seats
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

Step 4 (2026-11-25, Ralph story S3): **the inspector says what a selected component can connect to, with a keyboard path.**
`connectionView(graph, id)` in `packages/web/src/connecting.ts` is built on `markTargets` (so on `assessConnection`), not on
a copy of the rules: it lists the other components a drag from this one would accept (a connection, "maybe" for custom code,
or "via a Function"), what could connect to it, and flags a pair that is already connected. The section ("Connections") in the
inspector, `ConnectSection.tsx`, shows those in the edges' words ("Files (Bucket, link)") and has a **Connect to…** button
that opens a listbox: arrow keys, Home/End, Enter to choose, Escape to close, focus back on the button. Choosing calls the same
`onConnect` a drag ends in (it now returns what happened), and a live region announces the outcome ("Connected Cleanup to
Fulfilment: link."; for a detour, "Receipts is reached through a Function. The message offers to add one.", and the canvas's
own message with its button appears as after a drop). Refused targets (`cannot`, `reverse`) never appear in the list.
Checked in Chrome with the keyboard only after landing focus in the name field: the list opened, Down and End moved, Enter
connected Cleanup to Fulfilment (connections 8 to 9, the code gained `link: [receipts, fulfilment]`, the announcement was
exact, focus returned to the button), a choice with a detour gave the same message and button as a drop, Escape closed the
list. The test stack was deleted. 660 tests pass.
- **A deviation from the brief, on purpose.** The brief said "what it still needs". The connection rules say what *can*
  connect, not what is *required*, and there is no data in the catalog that says a component needs a connection (a function
  does not need a VPC). Listing every unmet rule as a "need" would say false things, so the section says **"Could also
  connect, if added"**: kinds of connection the component supports that nothing on the canvas would take ("ref: Vpc. None on
  the canvas yet."). The type is still called `needs`.
- **Not verified:** a real screen reader (the roles, `aria-activedescendant` and the live region follow the listbox pattern,
  and the live text was read from the DOM, not heard); that the section is the right length on a component with many
  possible targets (it is a plain list and grows with the canvas); keyboard selection of the node itself (a click selected it).

Step 5 (2026-11-25, Ralph story S4): **a palette filter, "Compatible with selection".** A checkbox above the palette, enabled
while a component is selected ("Select a component first" otherwise, and then the full list shows). When on, the palette lists
only the kinds that could be connected to the selection either way round, by the same `assessConnection` a drag uses
(`compatibleKinds` in `connecting.ts`, with tests against the real catalog and a check that every kept kind gives a direct
connection in the drag's own marks), and says how many ("21 can connect to Api"). The Pulumi search results obey it too, so
with a function selected the AWS resources appear and Cloudflare, random and the like do not (with a message), by the new
Linkable rule. Checked in Chrome on a throwaway stack (deleted): with the API selected the palette went from 64 to 21
(Function for a route, the sites for a URL, Vpc and Service; no Bucket or Dynamo); with a function selected, 56, "s3 bucket"
showed the `aws.s3` resources and "cloudflare dns record" showed none until the filter was turned off; clearing the filter and
the search restored all 64.
- **Not counted:** a kind that is only reachable through a new Function (an API and a bucket) is not direct, so it is not listed
  as compatible; the drag still offers the detour. Custom code on the canvas counts as "maybe", as in a drag.
- **Not verified:** the filter with a selected edge or custom code (nothing selected-node specific beyond the unit tests), and
  the wording of the count with a screen reader.

Step 6 (2026-11-25, Ralph story S5): **letting go of a connection drag on empty canvas opens a short picker.** The list is
`connectChoices` (in `connecting.ts`, unit-tested, and checked against the drag's marks): the component kinds whose connection
to or from the dragged handle the rules accept, directly (with the edge's word, "route", "link", "ref") or through a new Function
("via a Function"), direct ones first. Choosing adds the component at the drop point (on a free spot) and connects it **as one
change**: one restore point is saved first, so the assistant panel's Undo takes the whole thing back. A detour adds the component
and the Function between and both connections. `DropPicker.tsx`: arrow keys, Home/End, Enter, Escape, or a click elsewhere
closes it with no change. `addNode`, `onConnect` and the detour now share three small helpers (`newNode`, `withEdge`,
`throughFunction`), so a picked connection follows the same rules as a drop, including the replacement of a single-valued one.
Checked in Chrome on a throwaway stack (deleted): from the API's handle the picker showed Function (route), Vpc (ref) and 36
"via a Function" kinds; Escape and a click elsewhere changed nothing (8 components, 8 connections); Enter on Function added it
with `api.route("GET /function", ...)` (9 and 9); the keyboard choice of Bucket added the Bucket, `BucketFunction` (linking
it) and `api.route("GET /bucket", ...)` (11 and 11); one Undo took that back (9 and 9, the earlier Function kept). 669 tests pass.
- **Known limits:** the list is long from a handle that can reach everything through a Function (an API has 38); there is no
  type-ahead. Pulumi resources are not in this picker (there are 1,600+; use the palette search and drag them). Placement is the
  free spot nearest the drop, so a crowded canvas can end up with crossing lines (seen in the check).
- **Not verified:** touch (the code reads `changedTouches`, not tried), a drag from a target handle in the browser (covered by the
  unit tests only), a screen reader.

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
