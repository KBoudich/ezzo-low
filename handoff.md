# Handoff: "Import a diagram" and the SST redesign step (2026-11-30)

Repo `/Users/kboudich/repos/ezzo-low` (bun monorepo, SST v4 designer). Branch `main`, clean tree, **6 local commits ahead of
`origin/main` (8c662d7), not pushed**. Push only when the owner says "push it".

## Update 2026-12-01: what was built since this handoff was written

Done and committed locally (not pushed): Kinesis subscribe, Router routes, ALB to Service rules and `missingPrerequisites` /
`addPrerequisites` (Codex seat); the designer stage `packages/ai/src/design.ts` + `playbook.ts` (SST first, Pulumi search
fallback, dry-run repair loop); reader intent; `proposalFromDesign` in `packages/web/src/importDiagram.ts`; the design panel
with Pulumi link approval (Agy seat + lead wiring in App.tsx); `bun run design-eval`. 848 tests pass, typecheck and lint clean.
Verified in a browser against a stub model (separate origin :5198, own data dir). Details: docs/diagram-design-analysis.md.

Still open: a live model run on the Uber image (needs the owner's key: run `bun run design-eval "<image>"` in packages/ai);
open questions are not interactive (answering should re-run only the designer; the reading is kept in the proposal flow
only as text, store it to allow this); no serverless/container variant switch; Pulumi nodes are added with empty args;
Dynamo stream subscribe and Router waf routing; the second-pass critic was deliberately not built; the evaluation set is
one fixture plus the script, not 15 diagrams. Steps 1 to 5 below are historical.

## Update 2026-12-02: the architect

Added: an opinionated SST knowledge pack (`packages/ai/src/playbook.ts`), cost awareness (`estimate_cost` tool, guards, a Cost
section from the catalog), decisions, and a conversation to challenge the import (`askToDesign` with `previous`,
`challenge`, `history`; panel input and chips; session kept in `App.tsx` while the proposal is pending). Two external models
failed to challenge it (Codex quota until 7:34 PM, Agy no answer): rerun the crew challenge task in
`.claude/jobs/.../tmp/debate/seat-challenge.txt` (also summarised in docs/diagram-design-analysis.md). Next: a live
`design-eval` on the Uber image to see whether it now picks aws.Auth and a cheap shape; persist the design conversation;
let challenges continue after Accept; read bolt.diy's source for its context-selection pre-pass; a golden challenge set.

## Where we are

Diagram-design steps 1 to 5 are pushed. Step 6, **import a diagram**, is built and committed locally:

- Drop or pick an image or a `.drawio` file (`Import...` button, canvas drop). Both become one `Reading`, then
  `planReading` -> `applyOps` -> a proposal behind Accept/Discard, plus a "What was understood" report.
- Images are sent to the model only after a consent step. Settings (key, model, base URL) are in `localStorage` key `ezzo-low.ai`.
- Code: `packages/ai/src/vision.ts` (`askToReadImage`, `visionSystemPrompt`, `planReading`), `packages/web/src/importDiagram.ts`,
  `ImportPanel.tsx`, `packages/web/src/import/{drawio,files}.ts`. Tests: `packages/ai/test/vision.test.ts`,
  `packages/web/test/import-*.test.ts`.

Commits not pushed: 126341a, 39021e9, 9887d02, c17233c, 9d5612a, 5846d1e. Last run: 827 tests pass, typecheck and lint clean.

## The open problem (the important part)

The owner tested a real image, an Uber/Lyft AWS system design (`~/Downloads/Design Uber - AWS.drawio.png`), and the result was
"completely irrelevant". It mapped boxes one to one (EC2 group became a Lambda, 17 flat notes, captions as names). Polishing
names and notes (9d5612a) did **not** fix the real issue and the owner said so.

**The challenge is not to copy the diagram.** It is to propose an *equivalent architecture the SST way*: built-in SST
components first, then a **Pulumi** resource as fallback where SST has none, then an honest note only if neither exists.
The picture is evidence of intent; success is capability coverage, not box matching.

## What the research said (Claude + Codex gpt-6.1-terra + Agy gemini-4-neon-xhigh, via an OMC team; findings in this chat only)

All three agreed:
- Split the single read-and-translate call. A vision call only *perceives* (no SST words); a strong text model *designs*.
  Agy: merge intent extraction into the perceive call (two model stages, not four); send the image only there; variant switches
  and answers to questions re-run only the text stage.
- No vector RAG. A hand-written AWS-to-SST playbook (~25-40 entries keyed by intent, ~2-5K tokens, cacheable), short kind cards,
  5-8 worked examples, and a deterministic lookup into the local Pulumi AWS index (`packages/catalog/src/providers.ts`
  `searchProviders`) so escape-hatch class names are real.
- Give the designer tools (list_kinds, describe_kind, check_connection = `assessConnection`, dry_run = `applyOps`) and loop
  at most ~3 times. The deterministic checker, not an LLM critic, is the judge (Agy; Claude/Codex wanted a coverage critic).
- Output is a design proposal: what each capability became and why, losses, Pulumi links to approve, open questions with
  defaults, a serverless and a container variant. Not just a graph.
- Evaluation: about 15 diagrams, Uber as a permanent regression; score capability coverage, forbidden mappings
  (EC2 -> Function), fabricated parts. Judge model only after calibrating against the owner.

Agy's concrete findings (checked against the code by the seat, not re-verified by me):
- `aws.Router` has a `waf` option, so WAF is **not** unsupported.
- Missing rules in `packages/catalog/src/index.ts`: Dynamo stream `subscribe`, Router `route/routeBucket/routeSite`,
  nested `Service.loadBalancer` (so ALB -> Service), `ApiGatewayWebSocket`/`Realtime`. (Kinesis `subscribe` is now done.)
- Service needs Cluster, Cluster needs Vpc, Alb needs Vpc + listeners: no auto-prerequisites exist yet.

Intended Uber design (shape, not verified): clients as actors; Router(waf) in front; ECS `Service` in `Cluster` in `Vpc` for the
EC2/ALB/ASG fleet (the 4 S2-cell groups collapse to one, with a note); KinesisStream -> Function subscriber -> Dynamo; stream to
S3 via a batching Function (loses Firehose's managed delivery) or Pulumi `FirehoseDeliveryStream`; DAX not silently replaced by
Redis (Pulumi `dax.Cluster` or a question); Kinesis Analytics/Athena as notes or Pulumi resources.

## Decision made by the owner

Pulumi fallback links: **propose them, the owner approves.** The proposal includes the Pulumi resource and its link as a
separate "needs your approval" item showing the exact permissions. Today `applyOps` refuses any AI connect involving a Pulumi
resource (`packages/ai/src/ops.ts` ~line 212: "The person links it themselves on the canvas"). That gate must be kept, with the
approval path added. Linking a Pulumi resource writes an `sst.Linkable` and decides what a function may read.

## Next steps, in order

1. Catalog rules: Dynamo subscribe (needs `stream` prop; verify), Router WAF/routes, ALB -> Service. Verify each against
   `packages/catalog/src/catalog.json` (sst 4.17.2) and SST docs, add a `packages/sync` round-trip test for each.
2. Prerequisite function: Service -> Cluster -> Vpc, Alb -> Vpc, Redis -> Vpc, inserted with a stated reason.
3. Designer stage: new module in `packages/ai` (text-only), playbook + kind cards + Pulumi search tool, dry-run loop,
   structured output (reasoning first, then ops, traceability, open questions). Perceive stage: replace the per-box compatibility
   verdicts in `vision.ts` with a scene graph + intent. Keep the single-pass reader as a fallback for weak BYOK models.
4. Proposal panel (`ImportPanel.tsx`): mapping table, Pulumi-links-to-approve, open questions with defaults, variant chip.
5. Evaluation set under `packages/ai/scripts/` (there is an `eval.ts` to mirror) with the Uber image first.

## Not verified (say so in any report)

- No live vision/design model call has been made on the Uber image. Needs the owner's key; do not go looking for it.
- Image-reading accuracy, cost, latency: all unmeasured; the figures in the research are estimates.
- SST property shapes for `Service.loadBalancer`, Router WAF and Dynamo stream subscribe were not tested.
- draw.io `mxgraph.aws4` shape names come from memory, not from a real draw.io file. PDFs are refused (toast not seen in a browser).
- The import UI was last checked in a browser before the naming/notes change (9d5612a); only unit tests since.

## Working rules and environment

- Never push without "push it". Never touch AWS/Cloudflare/GitHub deploys. Verify UI in a real browser on a throwaway stack
  and delete it. Commit locally with the Claude trailers. Report what was and was not verified.
- Dev: `bun run dev` (web 5199, server 5190). Checks: `bun test packages`, `bun run typecheck`, `bun run lint`.
- The owner's browser `localStorage` for `localhost:5199` once held my test stub endpoint (`127.0.0.1:8124`) and a fake key;
  I reset the base URL to `https://openrouter.ai/api/v1` and cleared the key. The owner re-entered their key. Do not repeat that:
  never leave test settings in their profile.
- OMC team: one team per leader session, seats run one after another. Needs PATH
  `/usr/local/Caskroom/miniforge/base/bin`, a persistent `tmux new-session -d`, `OMC_TEAM_WORKTREE_MODE=detached`, a clean tree.
  Pass the owner's chosen models explicitly: Codex `gpt-6.1-terra`, Agy `gemini-4-neon-xhigh` (Agy ids must come from
  `agy models`; `gemini-3.1-pro-high` does not exist and silently failed). Results are in
  `.omc/state/team/<slug>/tasks/task-N.json`. Shut down with `omc team shutdown <slug> --force`. Never `tmux kill-server`.
  Codex's sandbox is read-only, so ask it to return text, not files.
- The owner reacts badly to being addressed as the agent, to long explanations and to "next steps for you". Own the work,
  keep replies short, answer what was asked.

## Remaining known gaps (older)

Tidy does not move notes/text; new shapes can overlap; nested groups; the `collab` package does not carry `diagram`; custom
saved views; official AWS icons (licence unread); libavoid routing not shipped (spike only); the deploy-trust decision for AWS
stacks and the owner's empty DynamoDB table are the owner's.
