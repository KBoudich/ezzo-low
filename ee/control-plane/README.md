# `@ezzo-low/ee-control-plane`

Cloudflare Workers Control Plane for Ezzo Cloud collaborative workspaces:
- **Real-Time Rooms (`/projects/:id/*`)**: SQLite-backed `ProjectRoom` Durable Objects (Yjs CRDT + Awareness + `0x02` Governance broadcasts + R2 compaction).
- **Auth (`/api/auth/*`)**: Self-hosted MIT `better-auth` on Drizzle + Neon PostgreSQL (zero Better Auth managed cloud).
- **Governance, Deploy Safety & Billing (`/rpc/*`, `/webhooks/stripe`)**: Hono RPC for Room JWTs, Anchored Comments, Change Proposals, Challenges, Quorum Voting, Auto-ADRs, Stage Deploy Leases, Cloud Account Pinning, GitHub App PR Mirroring, and Stripe Checkout/Portal/Webhooks.

## Production Deploy Checklist

1. **Create a Neon PostgreSQL database and apply migrations (`0000`–`0003`, 21 tables):**
   ```bash
   export DATABASE_URL="postgres://user:pass@ep-xxx.neon.tech/ezzo_low?sslmode=require"
   bun run --filter=@ezzo-low/ee-control-plane db:migrate
   ```

2. **Generate Ed25519 Room JWT keys & random secrets:**
   ```bash
   bun scripts/keygen-room-jwt.ts
   ```

3. **Set Cloudflare Worker secrets & deploy `ee/control-plane`:**
   ```bash
   cd ee/control-plane
   wrangler r2 bucket create ezzo-low-room-snapshots
   wrangler secret put DATABASE_URL
   wrangler secret put BETTER_AUTH_SECRET
   wrangler secret put BETTER_AUTH_URL        # e.g. https://api.ezzo.dev
   wrangler secret put ALLOWED_ORIGINS        # e.g. https://app.ezzo.dev
   wrangler secret put ROOM_JWT_PRIVATE_KEY
   wrangler secret put ROOM_JWT_PUBLIC_KEY
   wrangler secret put INTERNAL_API_SECRET
   # Signed Enterprise / SaaS license key (generate with `bun scripts/keygen-enterprise-license.ts`):
   wrangler secret put EZZO_LICENSE_PUBLIC_KEY
   wrangler secret put EZZO_ENTERPRISE_LICENSE
   # Optional billing & GitHub PR mirroring:
   wrangler secret put STRIPE_SECRET_KEY
   wrangler secret put STRIPE_TEAM_PRICE_ID
   wrangler secret put STRIPE_WEBHOOK_SECRET
   wrangler secret put GITHUB_APP_ID
   wrangler secret put GITHUB_APP_PRIVATE_KEY
   wrangler deploy
   ```

4. **Build & deploy the `ee/cloud-app` frontend (Cloudflare Workers Static Assets):**
   ```bash
   cd ee/cloud-app
   VITE_CONTROL_PLANE_URL="https://api.ezzo.dev" bun run build
   wrangler deploy
   ```

## GitHub Actions Automated Deploy (`deploy-cloud.yml`)

Create GitHub Environments **`staging`** and **`production`** (Settings → Environments; add required reviewers on `production`) with:

| Kind | Name | Value |
|---|---|---|
| Secret | `DATABASE_URL` | Neon PostgreSQL connection string (`sslmode=require`) |
| Secret | `CLOUDFLARE_API_TOKEN` | Cloudflare API token with Workers + R2 + Durable Objects edit |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Target Cloudflare Account ID |
| Variable | `CONTROL_PLANE_URL` | Deployed control-plane URL (e.g. `https://api.ezzo.dev`) |
| Variable | `CLOUD_APP_URL` | Deployed frontend URL (e.g. `https://app.ezzo.dev`) |

To enable automatic `staging` deploys on every push to `main`, set repository variable `ENABLE_AUTO_STAGING_DEPLOY=true`. Otherwise trigger deploys manually via **Actions → Deploy Ezzo Cloud → Run workflow**.
