import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import type { ControlPlaneWorkerEnv } from "../worker";
import * as authSchema from "./authSchema";
import type { DrizzlePgDb } from "./drizzleStore";
import * as schema from "./schema";

/**
 * Connects Drizzle ORM to Neon PostgreSQL (via Cloudflare Hyperdrive or direct Neon connection string).
 */
export function connectNeonDb(env: ControlPlaneWorkerEnv): DrizzlePgDb {
  const url = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!url) {
    throw new Error("Missing HYPERDRIVE binding or DATABASE_URL for Neon PostgreSQL");
  }
  const sql = neon(url);
  return drizzle(sql, { schema: { ...schema, ...authSchema } }) as unknown as DrizzlePgDb;
}
