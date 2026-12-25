# 60-Second Offline Walkthrough

Experience **`ezzo-low`** end to end on your laptop with **no sign-in, no AWS or Cloudflare credentials, and no LLM API key**. Every step below runs real functionality from the MIT-licensed core (`packages/*`).

## Prerequisites

- [Bun](https://bun.sh) `1.4+`
- Any modern browser

## 1. Start the local workspace (~10 seconds)

```bash
git clone https://github.com/KBoudich/ezzo-low.git
cd ezzo-low
bun install
bun run dev
```

Open **`http://localhost:5199`**. Both the local loopback API (`127.0.0.1:5190`) and the Vite web app (`localhost:5199`) start in one terminal.

## 2. Open the Orders API sample in 1 click (~5 seconds)

On the **Stacks** screen, click **Orders API (AWS)** under *Try a sample stack in 1 click*.

`ezzo-low` creates a real **SST v4** project on disk under `~/.ezzo-low/stacks/<id>/project` containing:

- `infra/app.ts` — real SST v4 TypeScript (`ApiGatewayV2`, `Function`, `Dynamo`, `Bucket`, `Queue`, `Cron`)
- `lowcode/app.graph.json` — the visual graph model
- `sst.config.ts` and stub handler files

## 3. Edit the graph and watch `infra/app.ts` sync (~15 seconds)

1. Click **Code** / **Show** in the bottom-right corner to open `infra/app.ts` next to the canvas.
2. Drag a component from the left palette (for example **Dynamo** or **Bucket** under AWS) onto the canvas, or double-click it to add it.
3. Watch `infra/app.ts` update immediately with the new `export const ... = new sst.aws.<Component>(...)` declaration.
4. Edit a property directly in `infra/app.ts` (for example, change `memory: "512 MB"` on `CreateOrder` to `"1024 MB"`) and notice the canvas stays in sync without overwriting hand-written code.

## 4. Inspect security findings and apply a 1-click fix (~15 seconds)

1. In the **Properties** tab on the right, look at the **Security** panel:
   - `Orders API` intentionally starts with a blocking static finding: `Api route "POST /orders" has no authorizer, so anyone on the internet can call it, even on an AWS domain.`
2. Click **Add sign-in**.
3. `ezzo-low` adds an `aws.Auth` node to the canvas, wires a `jwt auth` edge to `Api`, updates `infra/app.ts` with `api.addAuthorizer(...)`, and clears the blocking finding.

> **Note:** Security checks are static architecture checks (unauthenticated routes, open function URLs, public buckets, plaintext secret patterns, wildcard IAM links) that run before deploy. They do not replace runtime testing, penetration testing, or IAM audits inside your AWS/Cloudflare account.

## 5. Inspect FinOps cost estimates and scaling (~15 seconds)

1. Click the **Cost** tab in the right sidebar (for example `Cost · $19`).
2. Switch between **Idle**, **MVP**, **Startup**, **10x**, **100x**, and **Custom** traffic presets to see how estimated monthly spend and the scaling curve respond.
3. Click any component row (such as `CreateOrder` or `Orders`) to inspect its line-item breakdown and assumptions, or toggle **Include Free Tier**.
4. Add a fixed-cost resource (such as **Postgres** or **Redis**) from the left palette and watch the fixed vs. usage bar and monthly total update immediately.

> **Note:** FinOps figures are **modeled monthly estimates** based on regional AWS/Cloudflare rate tables (live AWS Pricing API when online, or bundled rate snapshots when offline) and traffic assumptions — not actual cloud bills.

## Optional: Try the AI Assistant completely offline (no API key)

To test the AI proposal workflow without connecting a real LLM provider, start the local simulated endpoint in a second terminal:

```bash
bun run dev:fake-ai
```

Then in `ezzo-low`:

1. Open the **Assistant** tab → **Connect AI** (or **Key & endpoint**).
2. Choose **Custom OpenAI-Compatible**, set the endpoint URL to `http://localhost:5197`, and save.
3. Ask the assistant anything (e.g., *"Add a web frontend and a GET /orders/{id} handler"*).

The simulated endpoint returns deterministic, **clearly labeled** responses (`[Simulated offline AI — no LLM API key used]`) that exercise the real streaming tool loop, zero-trust auth repair, canvas diff preview, and FinOps cost delta calculation. When you want live generation, switch to any of the [18 BYOK providers or local Ollama / LM Studio](./providers.md).
