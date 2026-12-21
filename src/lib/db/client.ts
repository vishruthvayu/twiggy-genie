import { drizzle as drizzlePg, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import postgres from "postgres";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema> | PgliteDatabase<typeof schema>;

const globalForDb = globalThis as unknown as { __twiggyDb?: Db };

export function createDb(url: string): Db {
  if (url.startsWith("pglite://") || url.startsWith("memory://")) {
    const dataDir = url.startsWith("pglite://") ? url.slice("pglite://".length) || undefined : undefined;
    const client = dataDir ? new PGlite(dataDir) : new PGlite();
    return drizzlePglite(client, { schema });
  }
  const client = postgres(url, { max: 3, prepare: false, idle_timeout: 20 });
  return drizzlePg(client, { schema });
}

export function getDb(): Db {
  if (globalForDb.__twiggyDb) return globalForDb.__twiggyDb;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const db = createDb(url);
  globalForDb.__twiggyDb = db;
  return db;
}
