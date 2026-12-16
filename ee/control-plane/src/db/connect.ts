import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { ControlPlaneWorkerEnv } from "../worker";
import * as authSchema from "./authSchema";
import type { DrizzlePgDb } from "./drizzleStore";
import * as schema from "./schema";

/**
 * Connects Drizzle ORM to standard PostgreSQL (StackGres PG16, Cloudflare Hyperdrive,
 * or any TLS Postgres endpoint).
 *
 * Uses `prepare: false` for PgBouncer / Hyperdrive transaction-pooling compatibility
 * and `max: 1` per Cloudflare Worker isolate.
 */
export function connectPostgresDb(env: ControlPlaneWorkerEnv): DrizzlePgDb {
  const url = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!url) {
    throw new Error("Missing HYPERDRIVE binding or DATABASE_URL for PostgreSQL");
  }
  const client = postgres(url, {
    prepare: false,
    max: 1,
    idle_timeout: 20,
  });
  return drizzle(client, { schema: { ...schema, ...authSchema } }) as unknown as DrizzlePgDb;
}
