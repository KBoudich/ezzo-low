# `@ezzo-low/ee-control-plane`

Cloudflare Workers Control Plane for Ezzo Cloud collaborative workspaces:
- **Real-Time Rooms (`/projects/:id/*`)**: SQLite-backed `ProjectRoom` Durable Objects (Yjs CRDT + Awareness + `0x02` Governance broadcasts + R2 compaction).
- **Auth (`/api/auth/*`)**: Self-hosted MIT `better-auth` on Drizzle + Neon PostgreSQL (zero Better Auth managed cloud).
- **Governance & Billing (`/rpc/*`, `/webhooks/stripe`)**: Hono RPC for Room JWTs, Anchored Comments, Change Proposals, Challenges, Quorum Voting, Auto-ADRs, and Stripe entitlements.

## Deploy Checklist

1. **Create a Neon PostgreSQL database and apply migrations:**
   ```bash
   export DATABASE_URL="postgres://user:pass@ep-xxx.neon.tech/ezzo_low?sslmode=require"
   bun run --filter=@ezzo-low/ee-control-plane db:migrate
   ```
   *(To regenerate migrations after editing `src/db/schema.ts`, run `db:generate`.)*

2. **Generate an Ed25519 Room JWT keypair and set Worker secrets:**
   ```bash
   cd ee/control-plane
   wrangler secret put DATABASE_URL
   wrangler secret put BETTER_AUTH_SECRET
   wrangler secret put BETTER_AUTH_URL
   wrangler secret put ROOM_JWT_PRIVATE_KEY
   wrangler secret put ROOM_JWT_PUBLIC_KEY
   wrangler secret put INTERNAL_API_SECRET
   wrangler secret put STRIPE_WEBHOOK_SECRET
   ```

3. **Create the R2 snapshot bucket and deploy:**
   ```bash
   wrangler r2 bucket create ezzo-low-room-snapshots
   wrangler deploy
   ```
