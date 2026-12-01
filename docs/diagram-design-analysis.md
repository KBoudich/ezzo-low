# Diagram design: from a node graph to an architecture diagram

Date: 2026-11-26. Status: analysis and proposals; steps 1 ("Look"), 2 ("Tidy"), 3 (containers) and 4 (annotation, views, export) built, see below. Inputs: web research (Tavily and web search, sources at
the end), the installed React Flow (13.x) as used in `packages/web/src/App.tsx`, and what the canvas does today.

## The target

The owner wants the canvas to read like an **architecture diagram** and to tend toward **draw.io**: icons, grouping
boundaries (cloud, region, VPC, subnet), tidy right-angle connectors, labels, alignment, a diagram one would put in a
design review. We have a *graph editor*. That is a different thing, and the gap is mostly visual language and layout, not
data.

## What the canvas is today (read from the code)

| Aspect | Today |
| --- | --- |
| Node | A text card: a small coloured square, `PROVIDER · Kind` in 10 px caps, the name (`LowNode`, `App.tsx:98`) |
| Icons | None |
| Grouping | None. The graph schema has `position` only: no size, no parent, no group |
| Edges | React Flow's default curved lines, a closed arrow, a small text label (`route`, `link`, ...); one style for every kind |
| Routing | None: lines cross nodes and each other (seen in the throwaway stacks with 8 to 11 components) |
| Layout | Manual only; a new node goes to the nearest free spot. No tidy, no align, no distribute |
| Aids | A dotted background. No snap to grid, no alignment guides, no minimap, no copy and paste, no multi-select tools |
| Annotation | None: no free text, no notes, no legend, no title |
| Output | Code and a deploy. No image, no SVG, no draw.io file |

## What the field does (evidence)

- **draw.io** gives the AWS icon libraries (several years of them, plus 3D), AWS group shapes for cloud, region, VPC and
  subnets, shapes stacked with a z-order, resize handles, drawn-then-styled connectors, and export to documents. It is
  free and generic: nothing keeps the picture true to the infrastructure ([draw.io AWS docs](https://www.diagrams.net/docs/diagram-types/aws-diagrams)).
- **An AWS diagram's grouping is meaning, not decoration.** A service inside a subnet inside an AZ inside a VPC says where
  it runs and how traffic reaches it; one floating outside any boundary says nothing about isolation. Official icons, labelled
  boundaries, one view per diagram ([diagrams.so](https://diagrams.so/blog/aws-architecture-diagram-best-practices)).
- **The draw.io AWS look is a documented set of styles**: an AWS Cloud boundary (dark stroke), a dashed Region, a VPC with a
  purple stroke, public subnets green and private subnets teal, children nested by `parent` ([AWS draw.io skill, with the style
  strings](https://mcpmarket.com/ko/tools/skills/aws-architecture-diagrammer)). So the look can be reproduced by rules.
- **Design-to-code tools**: Brainboard (diagram to Terraform, free plan with code generation, paid for deploy), Cloudcraft (live
  scan of an AWS account, 3D, no code), AWS Infrastructure Composer (CloudFormation/SAM, AWS only), Lucidscale (imports, a picture
  afterwards), IcePanel (the diagram as a view of one model). Brainboard's own comparison says the diagram is only a view: review
  the plan, not the picture ([comparison](https://www.orchesterra.in/compare/brainboard-alternatives), [draw.io alternatives](https://www.brainboard.co/blog/top-21-draw-io-alternatives), [IcePanel](https://icepanel.io/blog/top-tools-for-creating-architecture-diagrams)).
- **AI plus draw.io** is already common: tools draw `.drawio` files from text or from Terraform/CDK with the `aws4` library
  ([Next AI Draw.io](https://next-ai-drawio.jiang.jp/en/docs/aws-architecture)).

**Where we can win.** Nobody in this list has a *two-way SST code* canvas with a site and an assistant. draw.io is a better
free-form drawing tool and always will be; we should not try to out-draw it. We should make the *generated* diagram look like
the one an architect would have drawn, with the guarantee draw.io cannot give: it is true to the code.

## The constraint that shapes every proposal

The diagram is a **view of code**. Anything on it that the code cannot express must be clearly **annotation** (kept in the
graph file, never in `infra/app.ts`, never emitted), or **derived** from real relations in the code. Two consequences:

1. **Containment can be real.** In SST a VPC is a component (`sst.aws.Vpc`) that other components reference (`vpc:` on a
   Service, a Task, a Function, a database). Those references already exist as `ref` connections. So "inside the VPC"
   can be *drawn from them* rather than authored: put a component inside its VPC box because it references it. Moving it out
   would change code; that is honest. An AWS Cloud or Region box around everything can be derived from the stack's home and
   region.
2. **Free-form boxes and notes are annotations.** A "Public tier" rectangle or a title is fine on the canvas, but it is not a
   deployable thing and must look different (dashed, labelled "note") so nobody thinks it provisions something.

## Proposals

Ordered by value for the target. Each step is small and shippable. "Effort" is a rough size for one engineer who knows this
code.

### P1. Visual language: icons and category colour (effort: medium)

- Node becomes an **icon tile**: an icon, the name under it, the kind small. Keep the current card as a compact mode.
- A **provider-neutral icon set we are free to ship** for the 64 components and the Pulumi fallback by category (compute,
  storage, database, network, messaging, security). Open icon sets are on [Iconify](https://iconify.design) under their own
  licences (MIT, Apache 2.0 and others; check each set), so a clean, consistent set is possible today.
- **Official AWS Architecture Icons** are what draw.io users expect. AWS says customers and partners may use its toolkits and
  assets to create architecture diagrams, and releases packages quarterly (end of January, April, July) ([AWS icons](https://aws.amazon.com/architecture/icons)).
  The page does not say whether a SaaS may *bundle and serve* them, and I could not retrieve the terms. **Do not ship them
  before the terms are read** (see Unknowns). Design the node so the icon source is swappable.
- Colour by **category**, not by provider (today's provider square tells a person little).
- Edge style by kind: route solid with an arrow and its method and path, link dashed, subscribe dotted, schedule with a clock
  glyph, url thin. Today one style means all of them look the same until read.

### P2. Containers (effort: medium to large; the biggest step toward "looks like an architecture diagram")

- **Derived groups**: a VPC box around the components that reference it, an AWS Cloud / Region wrapper, with the draw.io-style
  look (dark cloud stroke, dashed region, purple VPC stroke) from the documented styles above.
- **Free groups**: draw a labelled box and drag components in; stored as annotations (graph file only).
- React Flow supports this: sub flows (parent and child nodes, free), `NodeResizer` and `NodeToolbar` (free). Its *dynamic
  attach and detach by drag* example is a **Pro** example ([React Flow examples](https://reactflow.dev/examples)), so the
  drag-in behaviour is ours to write (a hit test on drop; it is not large).
- Schema: `Node` gains optional `parent`, `size`, and a `kind: "group" | "note"` family that `emit` ignores. `parse` keeps them
  from the graph file; code-only edits cannot lose them.
- Risk: parent-relative coordinates change every position calculation (`freeSpot`, the drop picker, `throughFunction`). Do this
  with a test that moves a group and checks the children.

### P3. Connectors that route (effort: small to medium, depending on the engine)

- Step one is free: React Flow's `smoothstep` (right angles) edges with a label and a marker, per-kind style.
- Step two, **avoid crossing nodes**: orthogonal obstacle-avoiding routing exists as an add-on (libavoid compiled to WASM in a
  Web Worker) but the React Flow packages for it say one of them is not actively maintained and point to another
  ([avoid-nodes-edge](https://github.com/awaisshah228/react-flow-avoid-nodes-routing/tree/turbo-package/packages/avoid-nodes-edge),
  [elkjs-libavoid](https://libraries.io/npm/@mr_mint%2Felkjs-libavoid)). Treat as a spike, not a dependency, until one is
  proven on our graphs. It needs a `.wasm` file served as a static asset, which our dev setup already does for esbuild.
- Waypoints a person can drag (draw.io does this) come after, as saved edge geometry.

### P4. Auto layout: a "Tidy" button (effort: medium)

- **Dagre** is the pragmatic start: small, synchronous, no containers. **ELK layered** is what an architecture diagram wants:
  compound nodes (groups laid out recursively), ports, orthogonal edges, edge-label placement, and better crossing minimisation;
  the cost is a bundle of about 1.5 MB, which should run in a Web Worker ([comparison](https://www.querystack.tech/post/auto-layout-algorithms-for-node-graphs-dagre-elk-and-beyond-in-react-flow-9b6a40)).
- A known risk: elkjs rejected a hierarchical graph with nested compounds and `postCompaction` in a reported case, avoided by
  dropping that option ([elkjs issue](https://github.com/kieler/elkjs/issues/396)). Keep our options minimal and cover it with
  a test over the sample stacks.
- Behaviour: **Tidy** only changes positions (the `layoutOnly` path already exists, `App.tsx:285`), is one undoable step, and
  keeps hand-placed groups when asked. Left to right by default, since architecture diagrams read request-flow left to right.
- Measure sizes before layout: React Flow only knows a node's size after it renders, the usual pitfall.

### P5. Editing feel (effort: small each)

Snap to grid; alignment guides while dragging (React Flow's *Helper Lines* example is Pro, so we write the small version);
align and distribute for a selection; copy and paste; minimap; a node toolbar (rename, delete, connect); z-order; multi-select
move. Undo and redo for the *canvas gestures* (our snapshots cover assistant changes and restores; React Flow's undo example is
Pro).

### P6. Annotation (effort: small)

Text labels, notes, a title block, a legend (edge styles and colours), and numbered flow steps (1, 2, 3 along a request path),
a convention in architecture diagrams. All annotations, never emitted.

### P7. Export and interchange (effort: medium)

- **SVG and PNG** export of the canvas: cheap, and what people paste into documents. Do first.
- **draw.io export** (`.drawio`, mxGraph XML with `aws4` styles): the documented shapes, groups and `parent` nesting map from
  our groups; it lets a person hand-polish in draw.io for a presentation. One way, labelled: edits there do not come back.
  *Import* from draw.io is a different, much larger problem; do not promise it.
- **Views**: a saved filter over the same model ("network view": VPC and what is in it; "data flow": functions, tables,
  queues), because one diagram for everything is hard to read ([diagrams.so](https://diagrams.so/blog/aws-architecture-diagram-best-practices)).

## Built: step 1, "Look" (2026-11-26)

- **Icon tiles** replace the text cards by default: an icon, the name, the kind in small text. A switch in the canvas corner
  ("Icons" / "Cards", remembered in this browser, storage failures tolerated) brings back the compact cards.
- **Category colour and icon**: `categoryOf` and `glyphOf` (`packages/web/src/diagramStyle.ts`, tested) map every one of the
  64 catalog components to a category (compute, storage, database, network, API, messaging, security, website; custom code and
  anything unknown get their own), and a Pulumi resource by its provider module (`aws.rds` is a database). A test fails if a catalog
  component ever falls into the "other" fallback. Colours are tokens with a dark-mode set; the tile is a tint of the category
  colour with the icon in the full colour, so no text sits on a coloured fill.
- **The icons are our own line drawings** (`Glyph.tsx`), so there is no third-party artwork and no licence question; the
  official AWS icons stay off until their terms are read.
- **Connections** are right-angled (`smoothstep`) with an arrowhead and the same words, and one line style per kind: route solid
  and heavier, link dashed, subscribe dotted, schedule dash-dot, url thin, ref fine dots. Each edge carries an accessible
  description of what its kind means.
- Checked in Chrome on a throwaway stack (deleted): the orders sample in both views, the choice surviving a reload, a Pulumi RDS
  instance drawn as a database, the selection ring, and the connection picker on tiles. 689 tests pass.
- **Seen, not fixed (it belongs to the routing step):** edges from one source share a trunk line, so their labels stack
  ("link" three times in a column) and two lines can run on top of each other.
- **Not verified:** the dark colour set (the browser was in light mode and could not be switched), the "can / via" badges
  during a live drag (the classes are unchanged but I did not see them on a tile mid-drag), a screen reader on the new labels,
  and crowded canvases (more than 11 components).

## Built: step 2, "Tidy" (2026-11-26)

- **A Tidy button** beside the Icons/Cards switch lays the components out **left to right** (a request reads from the API through
  a function to the table it uses) with nothing on top of anything. `tidyPositions` (`packages/web/src/tidy.ts`, 9 tests) uses
  [dagre](https://www.npmjs.com/package/@dagrejs/dagre) 3.1.4 (MIT, the one new dependency), the components' measured sizes
  (so tall tiles and wide cards both fit), and keeps the diagram's top-left corner where it was so the canvas does not jump.
  The same graph always gives the same layout, whatever order its components are listed in, so Tidy twice changes nothing and
  says "Already tidy"; cycles are broken, not refused; edges to missing or the same component are ignored.
- **Positions only**: it goes through the existing `layoutOnly` path, so `infra/app.ts` is not touched. **One restore point is
  saved first**, so the assistant panel's Undo takes it back in one step.
- Tests would fail if it laid out top to bottom (checked by flipping the direction, then restoring it).
- Checked in Chrome on a throwaway stack (deleted): three components dragged on top of others, Tidy separated them
  left to right with the code byte-identical, Undo restored every position exactly, Tidy again re-fitted the view.
  **A bug found there and fixed:** my first re-fit passed `padding: 0.15` to React Flow's `fitView`, which in this version gave a
  fit with no margin (the diagram's edges were clipped); the default options match the built-in Fit control.
- **Chosen deliberately**: dagre now, ELK when containers arrive (step 3), because dagre has no nested groups; the two share the
  same "positions in, positions out" shape, so the swap is local.
- **Not verified:** a graph with hundreds of components (40 tested for overlap, no timing taken), the two cards sizes in the
  browser (tiles were), and what Tidy does to a group once groups exist (they do not yet).
- **Still rough, as before:** edges from one source share a trunk, so their labels stack and lines overlap; that is the
  routing step.

## Built: step 3, containers (2026-11-26)

- **A canvas-only `diagram` on the graph** (`packages/graph`): free groups, notes and text (with size and position), which
  component sits in which group, a title and numbered steps. Code never carries it: `parse` hands it through (pruned of what
  the code no longer has), `emit` and `patch` never write it (tested: the code is byte-identical with or without it), and the
  server schema keeps it. A stack that never used it is unchanged.
- **Derived areas** (`groups.ts`, `deriveAreas`): a **VPC box** around the VPC and everything that references it (from the real
  `vpc:` references), and an optional **AWS Cloud · region box** around every AWS component (a "Cloud box" switch, remembered).
  They are computed from the components as drawn *now*, so they follow a component while it is dragged, and are not stored.
- **Free groups, notes and text**: palette group "annotation" (click or drag onto the canvas), draggable, resizable (handles),
  double-click to edit the text, an inspector (text, a group's look: plain, public subnet, private subnet, VPC, Cloud, delete).
  A component let go inside a group becomes its member; dragging the group carries its members live; deleting the group keeps
  the components.
- **Tidy is group-aware**: members of a free group, and a VPC with what references it, are laid out as blocks (dagre's compound
  layout; the group's box is resized to the block), still one undoable step.
- Tests: 705 to 724 pass (groups: 14, tidy clusters: 5, diagram schema and sync: 7). Checked in Chrome on a throwaway stack
  (deleted), **in both light and dark mode** (the browser switched to dark during the session, which also confirmed the dark
  colour set): VPC area appears when a function references a VPC, the Cloud box, adding a group and a note, membership by
  dragging, group drag carrying its member (the same delta, nothing else moving), reload keeping everything (same positions,
  cloud choice remembered, no mention in the code), a hand edit of the code keeping the diagram, deleting a group keeping its
  members, Tidy with a group and a VPC, and Undo restoring the group's size and position.
- **Found and fixed on the way:** React Flow hides a node until it has measured it, and the derived areas are rebuilt on every
  move, so they stayed `visibility: hidden` until given an explicit width and height.
- **Not verified / limits:** a component in two clusters (a VPC member that is also in a free group) stays with its free group
  only, so its VPC box may then wrap it from afar; **Tidy does not move notes or text**, so one can end up over a component; a
  new shape opens at the viewport centre and can land on top of components (it should look for free space); nested free groups
  (a group inside a group) are not laid out as nested; the `collab` package rebuilds graphs from its own document and does not
  carry the diagram yet.

## Built: step 4, annotation and views (2026-11-26)

- **Export** (written by the **Codex seat**, `gpt-6.2-sol`, reviewed and wired by the lead): an **Export** menu on the canvas gives a
  standalone **SVG**, a **PNG** (2x) and a **draw.io file** (`.drawio`, labelled one-way). They draw the diagram as it is shown (icons
  or cards, light or dark by the browser's scheme, the VPC and Cloud areas, free groups, notes, title, step numbers). Reviewed
  by running them: both files parse with `xmllint`, a real SVG was rendered in Chrome, and in the running app all three downloads
  were produced (6.9 KB SVG, 5.1 KB draw.io, 137 KB PNG, named after the stack). **Not verified:** that draw.io opens the file as
  intended (the `aws4` icon and group style strings come from memory and third-party sources and are marked "unverified against
  draw.io" in the code), and the PNG's pixels beyond its size and type.
- **A title** (inspector, nothing selected; shown top-left of the canvas and in exports), **a legend** (a switch; it lists only the
  categories and connection styles that are on this canvas) and **numbered steps** on connections (inspector field "step"; shown as
  ①②③ in the connection's label and in exports; a route rename keeps its step). All are part of the picture only (`graph.diagram`),
  never code.
- **Views** ("Show: everything / request flow / network / data / security"): the same diagram showing only some of it; the
  rest, and the connections to it, are hidden and the areas follow; nothing is changed. Custom code always shows.
  **They are built in, not custom saved views** (a person cannot yet define and keep their own).
- Tests: 746 pass (annotation 11). Checked in Chrome on a throwaway stack (deleted): title shown and persisted, legend content,
  the views hiding the right components and connections, a step on a connection, the step following a route rename, everything
  surviving a reload with the code showing the new route. **A layout bug found and fixed:** with the new controls the toolbar
  overflowed and clipped the Icons/Cards switch; it now wraps.
- **Not verified:** the legend over a very small canvas, custom saved views (not built), steps numbered automatically along a
  path (they are typed by hand), and one unreproduced failure in the full test run while the Agy seat was running its own tests
  on the same machine (three clean runs followed).

## Built: step 5, editing feel (2026-11-26)

- **Written by the Agy seat** (`Gemini 4 Neon (XHigh)`) as pure functions with 33 tests, **reviewed and wired by the lead**:
  `packages/web/src/editing/` has align/distribute, snap and alignment guides, copy/paste and keyboard shortcuts.
- **Arrange menu** (two or more selected; shift-drag a box, or ctrl/cmd-click): align left, centre, right, top, middle, bottom;
  distribute horizontally or vertically (three or more). One checkpoint, so it can be undone from the assistant panel.
- **Snap** switch (remembered in the browser): dashed guides appear while dragging when an edge or centre lines up with a
  neighbour within 6 px, and on release the component lands on that line, otherwise on a 20 px grid.
- **Shortcuts**, ignored while typing in a field: copy, paste, duplicate, select all, Tidy, fit view, Escape to clear. Paste
  keeps the links between the copied components, gives copies new names and ids, **drops route connections** (a route string must
  stay unique; the toast says so), leaves custom code out (locked), and gives a copied website its own project folder
  (`packages/web2`); the lead added that last rule after finding two sites would otherwise share one folder.
- Tests: 780 pass. Checked in Chrome on a throwaway stack (deleted): selecting three components, Align left moved the two that
  were not already on the line, copy then paste made `Orders2`, `Fulfil2`, `Nightly2` (in the code, 11 components), select all,
  Escape, and the guides with a landing exactly on a neighbour's x and y.
- **Not verified in a browser:** the 20 px grid fallback (every drag test ended aligned to a neighbour), distribute, duplicate
  and fit-view shortcuts, pasting groups and notes, and Windows or Linux key mapping. The cmd-click multi-select needed the
  Meta key held by script in the test harness; a real keyboard was not tried.

## Spiked: connector routing (2026-11-26)

Measured, not shipped: see `docs/diagram-routing-decision.md`. libavoid (WebAssembly, orthogonal) removes every node crossing on
our sample (2 to 0) and cuts shared-trunk overlaps, but it is LGPL-2.1-or-later, takes about 570 ms to route 40 components on the
main thread, and needs a custom edge and a Worker. The cheap alternative (staggering the trunks) did not help the real sample.
Decision: keep the right-angle connector plus Tidy until the licence is read and the Worker and incremental cost are measured.

## What not to do

- Do not try to be draw.io. Free-form drawing of arbitrary shapes is a 15-year product; our edge is that the picture is the code.
- Do not let a drawn box imply a deployed thing. Annotation looks like annotation.
- Do not ship official icons in the SaaS before the licence is read.
- Do not add a layout or routing dependency without a test over the sample stacks and a note of its bundle size.

## Suggested order

1. **Look**: P1 (icon tiles, category colour, edge styles) plus P3 step one (`smoothstep`, labels). One visible leap for little risk.
2. **Tidy**: P4 with dagre first, then ELK when containers arrive.
3. **Containers**: P2, derived VPC first, then free groups and notes.
4. **Feel and export**: P5, P6, then SVG/PNG, then draw.io export.
5. **Routing around nodes**: P3 step two, after a spike.

Each step gets the same bar as the rest of this repo: unit tests on the pure parts, a real-browser check on a throwaway stack
with screenshots, and a statement of what was not verified.

## Built: step 6, import a diagram (2026-11-27)

Drop or pick an image or a draw.io file (`Import...` button or drag onto the canvas). Both inputs become the same
"reading" (what was seen, connections, unreadable parts, advice, compatibility: mapped / caveat / unsupported), which becomes
canvas operations and a proposal behind the normal Accept/Discard gate. Unsupported items (Azure, datacenter) stay as canvas
notes and are listed in a "What was understood" report. An image is sent to the configured model only after a consent step.

Verified in a real browser on a throwaway stack (deleted): dropping a `.drawio` file shows the proposal and report, Accept adds
the components, the Azure shape is reported and kept as a note, a dropped image opens the consent panel, Cancel closes it.
826 tests pass; typecheck and lint clean.

Not verified:
- **Image reading accuracy.** No live vision-model call was made; the module is tested only against a stubbed provider.
- The `mxgraph.aws4` shape names come from memory and a generator skill, not from a real draw.io file.
- PDF is refused; the toast was not seen in the browser run.
- Containers/groups in a draw.io file are not imported.
- On a populated canvas, name collisions are reported as "refused by the canvas rules" (accurate, but noisy).
- Edits made in draw.io do not come back: export and import are one-way each.

### Step 6 follow-up: the Uber diagram came out irrelevant (2026-11-29)

A real image (an AWS ride-sharing design) produced six components with raw captions as names, 17 flat notes and an
EC2 group turned into a Lambda. Codex (gpt-6.1-terra) and Agy (gemini-4-neon-xhigh) were asked to diagnose it; Agy's first
two runs failed on model ids that do not exist, then it ran. They agreed on the causes: every box was forced into a
compatibility verdict, names came from whole captions, the model saw only bare kind names, flow captions cut paths,
and names were not checked against the existing canvas. They disagreed on the cure. Codex proposed a second model pass and a
new non-code flow connector; Agy argued both were premature. Built: Agy's smaller plan.

- Each box has a role (component, actor, external, group, annotation, flow label); only components can map.
- The prompt describes each common kind by purpose and says EC2 / Auto Scaling means a Service, not a Function.
- Names come from a short model-given name or the first words of the caption, with step numbers and vendor words dropped,
  and are checked against the names already on the canvas.
- A flow label between two components is folded into the connection instead of cutting the path.
- Notes are grouped into two (services with no kind; clients and outside services) and name the component they sit beside;
  lanes and captions are no longer notes.

Not done: persisted flow connectors, a second model pass, automatic Vpc/Cluster/Service prerequisites (the panel still
reports them as incomplete). Not verified: any live model call on the Uber image (needs the user's key), and the browser
UI after this change (unit tests only: 827 pass).

### Step 6, second follow-up: design the SST equivalent, do not copy the picture (2026-12-01)

The owner's point: the Uber diagram is a test of system design and paradigm switch, not of box mapping. The goal is the
equivalent system in SST's own components, with a Pulumi resource where SST has none. Research by three seats (Claude,
Codex gpt-6.1-terra, Agy gemini-4-neon-xhigh) agreed on the shape; this is what was built:

- The reader (vision call) states roles and an **intent** (what the system is for, capabilities, assumptions, unknowns).
- A **designer** (`packages/ai/src/design.ts`, text only, the image is not sent again) works from a playbook
  (`playbook.ts`, by intent not by service name), kind cards, and tools: `describe_kind`, `search_pulumi` (the bundled
  Pulumi index, so class names are real), `check_connection`. Its output is dry-run through `applyOps`; refusals go back for
  up to two repairs; whatever is still refused is shown, not hidden. A made-up Pulumi class is rejected.
- Catalog: Kinesis subscribe, Router routes, ALB to Service (Codex seat, integrated by the lead), and automatic Vpc/Cluster
  prerequisites with a stated reason.
- Pulumi resources are added without links. A link to or from one is held in the panel under "Needs your approval" and made
  only when the person clicks "Link them" after accepting, through the same canvas rules as drawing it by hand.
- The panel (Agy seat) shows the design: what it became (SST or Pulumi), caveats, approvals, what was not built, questions with
  defaults, trade-offs, and anything still incomplete.
- `bun run design-eval <image>` (needs OPENROUTER_API_KEY) runs the whole import on a real picture and checks it.

Verified in a real browser against a stub model on a separate origin and data folder: drop, read, design, panel, accept, the
Pulumi link approval; the generated file had Router with waf, Service with its Cluster and Vpc, the stream subscription, the
Pulumi Firehose and its Linkable. Not verified: any real model's design quality on the Uber image (needs a key);
Pulumi resources are added with empty arguments, so a Firehose is not deployable until its required arguments are filled in;
Dynamo stream subscribe and Router WAF routing were not added or tested beyond the `waf` prop; the open questions are not yet
interactive (they show a default, but answering does not re-run the designer); no variant switch yet.

### Step 6, third follow-up: an architect, not a scratch pad (2026-12-02)

The owner ran the Uber diagram in the app and found the design inaccurate about SST (Cognito where SST's own OpenAuth is the
default) and expensive (a Vpc, a Cluster and two always-on Services), and asked for a system-design expert in the spirit of
bolt.diy, with a conversation to challenge the import instead of one shot. Codex (out of ChatGPT quota until 7:34 PM) and
Agy (145 steps, no answer) both failed to deliver a challenge, so this was built by the lead from the catalog and the AWS
services' billing model, with web checks of the OpenAuth docs and secondary write-ups of bolt.diy (its source was not read).

- `playbook.ts` is now an opinionated architect's knowledge: cost first (pay-per-use parts vs parts that bill while idle),
  Function before Service with stated reasons, Vpc only when something needs one (NAT off by default, hourly when on),
  aws.Auth (OpenAuth on Lambda and DynamoDB) as the default sign-in, Cognito only with a stated reason, Aurora Serverless v2
  before an always-on database, Kinesis only for ordered high-volume streams, SQS otherwise, secrets as sst.Secret, cost-heavy
  parts for production stages, and a fixed Pulumi fallback order. Facts come from the catalog (SST 4.17.2); there are no prices.
- The designer has an `estimate_cost` tool (what bills while idle, from the catalog), records `decisions` and a `cost` line, and
  guards in `checkDesign` refuse a Cognito pool with no stated reason and a Vpc nothing uses.
- The report shows a Cost section computed from the catalog (not from the model), the key decisions, and, while the proposal
  is pending, a conversation: suggested challenges, free text, and clickable answers to the open questions. Each message sends
  the previous design, the history and the challenge to the designer (the image is not sent again); the architect answers and
  the pending proposal is replaced by the revised one. After Accept the box says how to continue.

Verified in a browser against a stub model (isolated origin and data folder): cost and decisions show; "Make it cheaper"
replaced the proposal and removed the Service; the reply appears in the thread; after Accept the input is replaced by a note.
Not verified: whether a real model now picks aws.Auth and a cheaper shape on the Uber diagram (run
`bun run design-eval`); the quality of real challenge answers; bolt.diy techniques beyond secondary descriptions
(artifact/action protocol, a context-selection pre-pass); no price estimates; the conversation lives in the import panel only
and is lost on reload; challenging works only while the proposal is pending. The crew challenge should be rerun after Codex's
quota resets.

## Unknowns, and what I could not verify

- **Whether the AWS icons may be bundled and served by a SaaS.** The page says customers and partners may use them to create
  diagrams; the full terms were not retrieved. Needs a read of AWS's own terms (and a lawyer if it matters).
- Which React Flow examples are Pro came from its examples page; whether our build touches any of them is not checked. We use
  only the MIT parts today.
- The size, speed and stability of ELK and of the libavoid routers on *our* graphs: not measured. The numbers above are from
  third-party articles.
- That the draw.io style strings in the sources produce a correct file: not tried. They come from a skill that generates
  `.drawio` files, not from draw.io's own reference.
- How many of the 1,600+ Pulumi AWS resources can get a meaningful icon: unknown; a category fallback is the plan.
- Nothing here was prototyped. The proposals are ordered by judgement, not by measurement.

## Sources

- [draw.io: AWS architecture diagrams](https://www.diagrams.net/docs/diagram-types/aws-diagrams)
- [draw.io: the format panel](https://www.drawio.com/docs/manual/editor/panels/format-panel)
- [AWS architecture icons](https://aws.amazon.com/architecture/icons)
- [AWS architecture diagram best practices (diagrams.so)](https://diagrams.so/blog/aws-architecture-diagram-best-practices)
- [AWS draw.io diagram skill with style strings (mcpmarket)](https://mcpmarket.com/ko/tools/skills/aws-architecture-diagrammer)
- [Next AI Draw.io: AWS diagrams from text](https://next-ai-drawio.jiang.jp/en/docs/aws-architecture)
- [React Flow examples (sub flows, resizer, toolbar, Pro examples)](https://reactflow.dev/examples)
- [React Flow components reference](https://reactflow.dev/api-reference/components)
- [Auto-layout in React Flow: Dagre, ELK](https://www.querystack.tech/post/auto-layout-algorithms-for-node-graphs-dagre-elk-and-beyond-in-react-flow-9b6a40)
- [elkjs examples](https://deepwiki.com/kieler/elkjs/7-examples-and-diagrams) and [elkjs issue 396](https://github.com/kieler/elkjs/issues/396)
- [avoid-nodes-edge (libavoid routing for React Flow)](https://github.com/awaisshah228/react-flow-avoid-nodes-routing/tree/turbo-package/packages/avoid-nodes-edge) and [elkjs-libavoid](https://libraries.io/npm/@mr_mint%2Felkjs-libavoid)
- [Brainboard alternatives compared](https://www.orchesterra.in/compare/brainboard-alternatives), [Top 21 draw.io alternatives](https://www.brainboard.co/blog/top-21-draw-io-alternatives), [IcePanel: deployment diagram tools](https://icepanel.io/blog/top-tools-for-creating-architecture-diagrams), [Best AWS diagram tools](https://dev.to/oliverbennettresearch/best-aws-architecture-diagram-tools-of-2025-full-comparison-20h7)
- [Iconify: open source icon sets](https://iconify.design)
